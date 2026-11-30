import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createDouyinWorkerRuntime, isNetworkWorkflowAction } from '../douyin-worker.js';
import {
  DouyinRequestError,
  createDouyinNetworkGate,
  validateDouyinGateRequest,
} from '../douyin-network-gate.js';
import { createDouyinWorkerClient, sanitizeWorkerEvent } from '../douyin-worker-client.js';
import { createDouyinRuntime } from '../douyin-runtime.js';

const TOKEN = '123e4567-e89b-12d3-a456-426614174000'; // placeholder
const URL = `http://127.0.0.1:54321/?token=${TOKEN}`;
const BAD_URL = 'https://evil.example.com/?token=' + TOKEN;

function temporaryDir(prefix = 'dy-verification-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('timed out waiting for condition');
}

function fakeVerification(overrides = {}) {
  const controller = new AbortController();
  return {
    id: 'verification-1',
    source: 'qr-connect',
    operation: 'qr-connect',
    decision: { verify_from: 'qr_connect_mfa' },
    methods: ['mobile-sms'],
    settled: false,
    signal: controller.signal,
    opens: [],
    async openUrl(options) {
      this.opens.push(options);
      return URL;
    },
    cancel(reason) {
      this.settled = true;
      controller.abort(new Error(reason || 'cancelled'));
    },
    complete() {
      this.settled = true;
      controller.abort(null);
    },
    ...overrides,
  };
}

function fakeSdk() {
  const created = {
    client: null,
    account: null,
    logins: 0,
    cancels: 0,
  };
  const sdk = {
    LogLevel: { SILENT: 'silent' },
    configureLogger() {},
    createClient() {
      const client = new EventEmitter();
      client.createAccount = () => {
        const account = new EventEmitter();
        account.state = 'idle';
        account.login = async () => { created.logins += 1; };
        account.continueLogin = async () => {};
        account.cancelLogin = () => { created.cancels += 1; };
        account.logout = async () => { account.state = 'offline'; };
        created.account = account;
        return account;
      };
      created.client = client;
      return client;
    },
  };
  return { sdk, created };
}

function workerRuntime({ dataDir, fake, coordinate, onGate, now }) {
  return createDouyinWorkerRuntime({
    dataDir,
    emit: () => {},
    coordinate,
    now,
    sdkLoader: async () => fake.sdk,
    networkLoader: async () => ({
      installRoostNetworkGate: (gate) => {
        if (onGate) onGate(gate);
        return () => {};
      },
    }),
    vendorLoader: async () => ({}),
    networkInstaller: (gate) => {
      if (onGate) onGate(gate);
      return () => {};
    },
    cacheReader: async () => ({ status: 'ok', messages: [] }),
    fetchImpl: async () => new Response('ok', { status: 200 }),
    autoRecover: false,
  });
}

test('QR challenge stays pending, protects status and opens only on explicit action', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    let installedGate = null;
    const coordinate = {
      async run(descriptor, task) {
        const result = await task(new AbortController().signal);
        return result.value;
      },
    };
    const runtime = workerRuntime({
      dataDir: directory, fake, coordinate, onGate: (gate) => { installedGate = gate; },
    });
    await runtime.handleRequest('loginStart');
    const verification = fakeVerification();
    fake.created.client.emit('system.login.verification', { verification });
    await tick();

    let status = runtime.status();
    assert.equal(status.login.state, 'challenge');
    assert.equal(status.login.verificationKind, 'qr-mfa');
    assert.equal(status.login.verificationAvailable, true);
    assert.equal(fake.created.cancels, 0);
    assert.equal(verification.opens.length, 0);

    fake.created.client.emit('system.login.error', { error: new Error('generic') });
    fake.created.client.emit('system.login.qrcode.status', { status: 'scanned' });
    await tick();
    status = runtime.status();
    assert.equal(status.login.state, 'challenge');
    assert.equal(status.login.verificationKind, 'qr-mfa');
    assert.equal(status.login.verificationAvailable, true);
    assert.equal(fake.created.cancels, 0);

    await assert.rejects(() => installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/send_code/',
      { method: 'POST' },
      {},
    ), (error) => error.code === 'DY_PATH_REJECTED');

    const opened = await runtime.handleRequest('verificationOpen');
    assert.equal(opened.verificationKind, 'qr-mfa');
    assert.equal(opened.verificationAvailable, true);
    assert.equal(opened.url, URL);
    assert.equal(verification.opens.length, 1);
    assert.equal(verification.opens[0].openBrowser, false);
    assert.ok(verification.opens[0].timeoutMs > 0);
    assert.ok(verification.opens[0].timeoutMs <= 5 * 60_000);

    const again = await runtime.handleRequest('verificationOpen');
    assert.equal(again.url, opened.url);
    assert.equal(verification.opens.length, 1);

    const allowed = await installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/send_code/',
      { method: 'POST' },
      {},
    );
    assert.equal(await allowed.text(), 'ok');
    await assert.rejects(() => installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/sms_login/',
      { method: 'POST' },
      {},
    ), (error) => error.code === 'DY_PATH_REJECTED');

    fake.created.client.emit('system.login.error', { error: new Error('late') });
    await tick();
    assert.equal(runtime.status().login.verificationKind, 'qr-mfa');

    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.account.state = 'online';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => runtime.status().login.state === 'online');
    const online = runtime.status();
    assert.equal(online.login.verificationKind, undefined);
    assert.equal(online.login.verificationAvailable, undefined);
    await assert.rejects(() => installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/send_code/',
      { method: 'POST' },
      {},
    ), (error) => error.code === 'DY_PATH_REJECTED');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('unsupported or expired verification never exposes an open action', async () => {
  const directory = await temporaryDir();
  try {
    let nowValue = 1_700_000_000_000;
    const fake = fakeSdk();
    const runtime = workerRuntime({ dataDir: directory, fake, now: () => nowValue });
    await runtime.handleRequest('loginStart');
    fake.created.client.emit('system.login.verification', {
      verification: fakeVerification({ source: 'passport', decision: {} }),
    });
    await tick();
    let status = runtime.status();
    assert.equal(status.login.verificationKind, 'other');
    assert.equal(status.login.verificationAvailable, false);
    await assert.rejects(() => runtime.handleRequest('verificationOpen'),
      (error) => error.code === 'DY_CHALLENGE');
    assert.equal(fake.created.cancels, 0);

    await runtime.handleRequest('loginCancel');
    fake.created.client.emit('system.login.verification', {
      verification: fakeVerification({ id: 'verification-2' }),
    });
    await tick();
    nowValue += 5 * 60_000 + 1;
    await assert.rejects(() => runtime.handleRequest('verificationOpen'),
      (error) => error.code === 'DY_CHALLENGE');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('network policy denies verification endpoints by default and only permits explicit bounded QR-MFA', async () => {
  const now = Date.now();
  const descriptor = {
    transport: 'http',
    protocol: 'https:',
    host: 'imdesktop.douyin.com',
    pathname: '/passport/web/send_code/',
    port: '',
    method: 'POST',
    verification: true,
    requestKey: 'dy-verification-send',
    expiresAt: now + 20_000,
  };
  assert.throws(() => validateDouyinGateRequest(descriptor, { now }),
    (error) => error.code === 'DY_PATH_REJECTED');
  const allowed = validateDouyinGateRequest(descriptor, { now, verificationAllowed: true });
  assert.equal(allowed.verification, true);
  assert.equal(allowed.method, 'POST');
  assert.throws(() => validateDouyinGateRequest(descriptor, {
    now, verificationAllowed: true, restoreOnly: true,
  }), (error) => error.code === 'DY_PATH_REJECTED');
  assert.throws(() => validateDouyinGateRequest({ ...descriptor, method: 'GET' }, {
    now, verificationAllowed: true,
  }), (error) => error.code === 'DY_METHOD_REJECTED');
  assert.throws(() => validateDouyinGateRequest({
    ...descriptor, pathname: '/passport/token/beat/web/', verification: true,
  }, { now, verificationAllowed: true }), (error) => error.code === 'DY_PATH_REJECTED');

  let allowedNow = false;
  const descriptors = [];
  const gate = createDouyinNetworkGate({
    coordinate: {
      async run(item, task) {
        descriptors.push(item);
        const result = await task(new AbortController().signal);
        return result.value;
      },
    },
    fetchImpl: async () => new Response('ok', { status: 200 }),
    getVerificationAllowed: () => allowedNow,
  });
  await assert.rejects(() => gate.fetch(
    'https://imdesktop.douyin.com/passport/web/validate_code/',
    { method: 'POST' },
    {},
  ), (error) => error instanceof DouyinRequestError && error.code === 'DY_PATH_REJECTED');
  assert.equal(descriptors.length, 0);
  allowedNow = true;
  const response = await gate.fetch(
    'https://imdesktop.douyin.com/passport/web/validate_code/',
    { method: 'POST' },
    {},
  );
  assert.equal(await response.text(), 'ok');
  assert.equal(descriptors[0].verification, true);
  assert.equal(isNetworkWorkflowAction('verificationOpen'), true);
});

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.stdout = { resume() {} };
    this.stderr = { resume() {} };
  }
  send(message) {
    this.messages.push(message);
    return true;
  }
  kill() {
    this.emit('exit', 0, null);
    return true;
  }
}

test('parent grants network permission only from a sanitized explicit action and clears it on success', async () => {
  const directory = await temporaryDir();
  const children = [];
  const policy = {
    runs: 0,
    run(input, task) {
      this.runs += 1;
      return task(new AbortController().signal);
    },
    async recordFailure() {},
    async status() { return { paused: false }; },
  };
  const client = createDouyinWorkerClient({
    dataDir: directory,
    nodePath: process.execPath,
    requestPolicy: policy,
    existsSync: () => true,
    preflightRunner: async () => ({ code: 'DY_OK', nodeVersion: '22.0.0', sqliteAvailable: true }),
    workerPath: path.join(directory, 'douyin-worker.js'),
    spawnImpl() {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    closeTimeoutMs: 20,
  });
  try {
    const pending = client.request('loginInspect');
    await tick();
    const child = children[0];
    child.emit('message', { type: 'ready' });
    await tick();
    const inspect = child.messages.find((message) => message.type === 'request');
    child.emit('message', {
      type: 'reply', id: inspect.id, ok: true, value: { login: { state: 'idle' } },
    });
    await pending;

    child.emit('message', {
      type: 'event',
      event: {
        type: 'login',
        login: {
          state: 'challenge',
          verificationKind: 'qr-mfa',
          verificationAvailable: true,
        },
      },
    });
    await tick();
    child.emit('message', {
      type: 'gate:run',
      runId: 'gate-before',
      request: {
        transport: 'http', protocol: 'https:', host: 'imdesktop.douyin.com',
        pathname: '/passport/web/send_code/', port: '', method: 'POST',
        verification: true, requestKey: 'dy-before', expiresAt: Date.now() + 20_000,
      },
    });
    await waitFor(() => child.messages.some((message) => (
      message.type === 'gate:deny' && message.runId === 'gate-before'
    )));
    assert.equal(policy.runs, 0);

    const open = client.request('verificationOpen');
    await waitFor(() => child.messages.some((message) => (
      message.type === 'request' && message.action === 'verificationOpen'
    )));
    const openRequest = child.messages.find((message) => (
      message.type === 'request' && message.action === 'verificationOpen'
    ));
    child.emit('message', {
      type: 'reply',
      id: openRequest.id,
      ok: true,
      value: { verificationKind: 'qr-mfa', verificationAvailable: true, url: URL },
    });
    const opened = await open;
    assert.equal(opened.url, URL);

    child.emit('message', {
      type: 'gate:run',
      runId: 'gate-after',
      request: {
        transport: 'http', protocol: 'https:', host: 'imdesktop.douyin.com',
        pathname: '/passport/web/send_code/', port: '', method: 'POST',
        verification: true, requestKey: 'dy-after', expiresAt: Date.now() + 20_000,
      },
    });
    await waitFor(() => child.messages.some((message) => (
      message.type === 'gate:permit' && message.runId === 'gate-after'
    )));
    assert.equal(policy.runs, 1);

    child.emit('message', {
      type: 'event',
      event: { type: 'login', login: { state: 'online' }, accountId: '1001', imAccountId: '2002' },
    });
    await tick();
    child.emit('message', {
      type: 'gate:run',
      runId: 'gate-cleared',
      request: {
        transport: 'http', protocol: 'https:', host: 'imdesktop.douyin.com',
        pathname: '/passport/web/send_code/', port: '', method: 'POST',
        verification: true, requestKey: 'dy-cleared', expiresAt: Date.now() + 20_000,
      },
    });
    await tick();
    assert.ok(child.messages.some((message) => (
      message.type === 'gate:deny' && message.runId === 'gate-cleared'
    )), JSON.stringify(child.messages.map((message) => `${message.type}:${message.runId || ''}`)));
    assert.equal(policy.runs, 1);

    child.emit('message', {
      type: 'event',
      event: { type: 'login', login: {
        state: 'challenge', verificationKind: 'qr-mfa', verificationAvailable: true,
      } },
    });
    const bad = client.request('verificationOpen');
    await waitFor(() => child.messages.filter((message) => (
      message.type === 'request' && message.action === 'verificationOpen'
    )).length === 2);
    const badRequest = child.messages.filter((message) => (
      message.type === 'request' && message.action === 'verificationOpen'
    ))[1];
    child.emit('message', {
      type: 'reply',
      id: badRequest.id,
      ok: true,
      value: { verificationKind: 'qr-mfa', verificationAvailable: true, url: BAD_URL },
    });
    await assert.rejects(bad, (error) => error.code === 'DY_CHALLENGE');
    assert.equal(sanitizeWorkerEvent({
      type: 'login',
      login: { state: 'challenge', verificationKind: 'qr-mfa', verificationAvailable: true },
    }).login.verificationAvailable, true);
  } finally {
    const closing = client.close();
    await tick();
    children[0]?.emit('exit', 0, null);
    await closing;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

function runtimeHarness({ dir, worker }) {
  const settings = {
    ready: Promise.resolve(),
    current: () => ({
      douyinDmEnabled: false,
      douyinDmRecoveryIntervalSeconds: 300,
      douyinDmNodePath: '',
    }),
    async saveConfig() {},
    async flush() {},
  };
  const ctx = {
    isOwner: async () => true,
    push: async () => ({}),
    reach: { canC2C: async () => 'yes', canGroupPush: async () => 'yes' },
    quotaLeft: async () => 10,
    getGroup: async (id) => ({ groupId: id, name: '群' }),
    gate: { check: async () => ({ allowed: true }) },
    delivery: { get: () => null },
  };
  return createDouyinRuntime({
    ctx,
    settings,
    dataDir: dir,
    robotKey: 'bot',
    ownerBinding: () => 'owner',
    reserveSend: async () => ({ ok: true }),
    rateInfo: () => ({ used: 0, remaining: 2, nextAt: null }),
    workerFactory: worker.factory,
    autoSchedule: false,
    createAcceptance: false,
  });
}

test('runtime surfaces finite verification fields and clears the local URL on success', async () => {
  const dir = await temporaryDir();
  const worker = { client: null };
  worker.factory = async (options) => {
    const client = {
      async preflight() {
        return { code: 'DY_OK', nodeVersion: '22.0.0', sqliteAvailable: true };
      },
      async request(action) {
        if (action === 'verificationOpen') {
          return { verificationKind: 'qr-mfa', verificationAvailable: true, url: URL };
        }
        return { ok: true };
      },
      async close() {},
      async emit(event) { return options.onEvent(event); },
    };
    worker.client = client;
    return client;
  };
  const runtime = runtimeHarness({ dir, worker });
  try {
    await runtime.ready;
    await runtime.loginStart();
    await worker.client.emit({
      type: 'login',
      login: { state: 'challenge', verificationKind: 'qr-mfa', verificationAvailable: true },
    });
    const status = runtime.getStatus();
    assert.equal(status.state, 'waiting_verification');
    assert.equal(status.login.verificationKind, 'qr-mfa');
    assert.equal(status.login.verificationAvailable, true);
    const opened = await runtime.verificationOpen();
    assert.equal(opened.url, URL);
    await worker.client.emit({
      type: 'login', login: { state: 'success' }, accountId: '1001', imAccountId: '2002',
    });
    await assert.rejects(() => runtime.verificationOpen(),
      (error) => error.code === 'DY_CHALLENGE');
    assert.equal(JSON.stringify(runtime.getStatus()).includes(URL), false);
  } finally {
    await runtime.flush().catch(() => {});
    await runtime.deactivate().catch(() => {});
    await fs.rm(dir, { recursive: true, force: true });
  }
});
