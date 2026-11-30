import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createDouyinWorkerRuntime } from '../douyin-worker.js';
import { createDouyinWorkerClient } from '../douyin-worker-client.js';
import { createDouyinNetworkGate } from '../douyin-network-gate.js';
import { createDouyinRuntime } from '../douyin-runtime.js';

const LOCAL_URL = 'http://127.0.0.1:54321/?token=00000000-0000-4000-8000-000000000001'; // placeholder
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
function verification(overrides = {}) {
  const lifetime = new AbortController();
  return {
    id: Math.random().toString(36), source: 'qr-connect', operation: 'qr-connect',
    decision: { verify_from: 'qr_connect_mfa' }, methods: ['mobile-sms'],
    signal: lifetime.signal, settled: false,
    async openUrl() { return LOCAL_URL; },
    cancel() { this.settled = true; lifetime.abort(new Error('cancelled')); },
    complete() { this.settled = true; lifetime.abort(null); },
    ...overrides,
  };
}
async function workerHarness(options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dy-review-worker-'));
  let client;
  const runtime = createDouyinWorkerRuntime({
    dataDir: directory, autoRecover: false,
    sdkLoader: async () => ({
      createClient() {
        client = new EventEmitter();
        client.createAccount = () => ({
          async login() {}, async continueLogin() {}, cancelLogin() {}, async logout() {},
        });
        return client;
      },
    }),
    networkLoader: async () => ({}),
    vendorLoader: async () => ({}),
    cacheReader: async () => ({ status: 'ok', messages: [] }),
    ...options,
  });
  await runtime.handleRequest('loginStart');
  return {
    runtime, get client() { return client; },
    async close() {
      await runtime.close();
      await fs.rm(directory, { recursive: true, force: true });
    },
  };
}

test('cancelled login rejects captured old SDK callbacks', async () => {
  const h = await workerHarness();
  try {
    const callback = h.client.listeners('system.login.verification')[0];
    await h.runtime.handleRequest('loginCancel');
    callback({ verification: verification() });
    assert.equal(h.runtime.status().login.state, 'cancelled');
    await assert.rejects(h.runtime.handleRequest('verificationOpen'));
  } finally { await h.close(); }
});

test('expired verification closes its object and cannot be revived by late callbacks', async () => {
  let clock = Date.now();
  const h = await workerHarness({ now: () => clock });
  try {
    const pending = verification();
    const callback = h.client.listeners('system.login.verification')[0];
    h.client.emit('system.login.verification', { verification: pending });
    clock += 300_001;
    await assert.rejects(h.runtime.handleRequest('verificationOpen'));
    assert.equal(pending.settled, true);
    assert.equal(h.runtime.status().login.state, 'expired');
    callback({ verification: verification() });
    assert.equal(h.runtime.status().login.state, 'expired');
    assert.equal(h.runtime.status().login.verificationKind, undefined);
  } finally { await h.close(); }
});

test('late verification page reply cannot cancel a replacement verification', async () => {
  const h = await workerHarness();
  const ready = deferred();
  try {
    const old = verification({ openUrl: () => ready.promise });
    h.client.emit('system.login.verification', { verification: old });
    const pending = h.runtime.handleRequest('verificationOpen');
    const rejected = assert.rejects(pending);
    await tick();
    await h.runtime.handleRequest('loginStart');
    const current = verification();
    h.client.emit('system.login.verification', { verification: current });
    ready.resolve(LOCAL_URL);
    await rejected;
    assert.equal(current.settled, false);
    assert.equal(h.runtime.status().login.verificationAvailable, true);
  } finally { ready.resolve(LOCAL_URL); await h.close(); }
});

test('verification completion permits a real continuation failure to surface', async () => {
  const h = await workerHarness();
  try {
    const pending = verification();
    h.client.emit('system.login.verification', { verification: pending });
    pending.complete();
    h.client.emit('system.login.error', { error: new Error('continuation failed') });
    assert.equal(h.runtime.status().login.state, 'error');
    assert.equal(h.runtime.status().reasonCode, 'DY_LOGIN_ERROR');
    assert.equal(h.runtime.status().login.verificationKind, undefined);
  } finally { await h.close(); }
});

test('verification completion cannot produce success without both verified identities', async () => {
  const h = await workerHarness();
  try {
    const pending = verification();
    h.client.emit('system.login.verification', { verification: pending });
    pending.complete();
    h.client.emit('system.online', { platformUid: '1001' });
    await tick();
    assert.equal(h.runtime.status().login.state, 'error');
    assert.equal(h.runtime.status().reasonCode, 'DY_IDENTITY_MISSING');
    assert.equal(h.runtime.status().login.verificationKind, undefined);
  } finally { await h.close(); }
});

test('worker rechecks verification permission after waiting for the network slot', async () => {
  let allowed = true;
  let dispatched = 0;
  const ready = deferred();
  const gate = createDouyinNetworkGate({
    getVerificationAllowed: () => allowed,
    coordinate: {
      async run(_descriptor, task) {
        await ready.promise;
        return (await task(new AbortController().signal)).value;
      },
    },
    fetchImpl: async () => { dispatched += 1; return new Response('ok'); },
  });
  const request = gate.fetch(
    'https://imdesktop.douyin.com/passport/web/send_code/', { method: 'POST' },
  );
  const rejected = assert.rejects(request, (error) => error.code === 'DY_CANCELLED');
  await tick();
  allowed = false;
  ready.resolve();
  await rejected;
  assert.equal(dispatched, 0);
});

class FakeChild extends EventEmitter {
  messages = [];
  stdout = { resume() {} };
  stderr = { resume() {} };
  send(message) { this.messages.push(message); return true; }
  kill() { this.emit('exit', 0); }
}
async function parentHarness({ now = Date.now, policy = null } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dy-review-parent-'));
  const child = new FakeChild();
  const client = createDouyinWorkerClient({
    dataDir: directory, nodePath: process.execPath, now,
    workerPath: path.join(directory, 'worker.js'), existsSync: () => true,
    preflightRunner: async () => ({ code: 'DY_OK', sqliteAvailable: true }),
    requestPolicy: {
      run: (_input, task) => task(new AbortController().signal),
      async recordFailure() {}, async status() { return { paused: false }; },
      ...policy,
    },
    spawnImpl: () => child, closeTimeoutMs: 10,
  });
  const inspecting = client.request('loginInspect');
  await tick();
  child.emit('message', { type: 'ready' });
  await tick();
  function reply(action, value) {
    const message = child.messages.filter((item) => item.type === 'request' && item.action === action).at(-1);
    assert.ok(message, `Expected ${action} request`);
    child.emit('message', { type: 'reply', id: message.id, ok: true, value });
  }
  reply('loginInspect', { login: { state: 'idle' } });
  await inspecting;
  function available(expiresAt = now() + 300_000) {
    child.emit('message', {
      type: 'event',
      event: { type: 'login', login: {
        state: 'challenge', verificationKind: 'qr-mfa',
        verificationAvailable: true, expiresAt,
      } },
    });
  }
  async function open(url = LOCAL_URL) {
    const pending = client.request('verificationOpen');
    const outcome = pending.then((value) => ({ value }), (error) => ({ error }));
    await tick();
    reply('verificationOpen', { verificationKind: 'qr-mfa', verificationAvailable: true, url });
    const result = await outcome;
    if (result.error) throw result.error;
    return result.value;
  }
  function gate(runId = 'review-gate') {
    child.emit('message', {
      type: 'gate:run', runId,
      request: {
        transport: 'http', protocol: 'https:', host: 'imdesktop.douyin.com',
        pathname: '/passport/web/send_code/', port: '', method: 'POST',
        verification: true, requestKey: `dy-${runId}`, expiresAt: now() + 20_000,
      },
    });
  }
  return {
    client, child, reply, available, open, gate,
    async close() {
      const closing = client.close();
      await tick();
      child.emit('exit', 0);
      await closing;
      await fs.rm(directory, { recursive: true, force: true });
    },
  };
}

test('parent cannot authorize an old page reply after cancel and another login', async () => {
  const h = await parentHarness();
  try {
    h.available();
    const old = h.client.request('verificationOpen');
    const rejected = assert.rejects(old);
    await tick();
    const oldRequest = h.child.messages.filter((item) => item.action === 'verificationOpen').at(-1);
    const cancel = h.client.request('loginCancel');
    await tick();
    h.reply('loginCancel', { state: 'cancelled' });
    await cancel;
    const restart = h.client.request('loginStart');
    await tick();
    h.reply('loginStart', { state: 'starting' });
    await restart;
    h.available();
    h.child.emit('message', {
      type: 'reply', id: oldRequest.id, ok: true,
      value: { verificationKind: 'qr-mfa', verificationAvailable: true, url: LOCAL_URL },
    });
    await rejected;
    h.gate();
    await tick();
    assert.equal(h.child.messages.some((item) => item.type === 'gate:permit'), false);
    assert.ok(h.child.messages.some((item) =>
      item.type === 'gate:deny' && item.errorCode === 'DY_PATH_REJECTED'));
  } finally { await h.close(); }
});

test('parent rechecks the observed verification deadline before dispatch', async () => {
  let clock = Date.now();
  const ready = deferred();
  let entered = false;
  const h = await parentHarness({
    now: () => clock,
    policy: { async run(_input, task) {
      entered = true;
      await ready.promise;
      return task(new AbortController().signal);
    } },
  });
  try {
    h.available(clock + 1000);
    await h.open();
    h.gate();
    await tick();
    assert.equal(entered, true);
    clock += 1001;
    ready.resolve();
    await tick();
    await tick();
    assert.equal(h.child.messages.some((item) => item.type === 'gate:permit'), false);
    assert.ok(h.child.messages.some((item) => item.type === 'gate:deny'));
  } finally { ready.resolve(); await h.close(); }
});

test('parent rejects URL spellings outside the literal SDK loopback address', async () => {
  const h = await parentHarness();
  try {
    for (const address of [
      LOCAL_URL.replace('127.0.0.1', '2130706433'),
      LOCAL_URL.replace('127.0.0.1', '127.1'),
      LOCAL_URL.replace('?token=', '?%74oken='),
      `${LOCAL_URL}#`,
      `${LOCAL_URL}&extra=1`,
      LOCAL_URL.replace('http:', 'https:'),
    ]) {
      h.available();
      await assert.rejects(h.open(address), (error) => error.code === 'DY_CHALLENGE');
    }
  } finally { await h.close(); }
});

test('temporary login stays alive for the bounded pending verification', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dy-review-runtime-'));
  let onEvent;
  let scheduledDelay = 0;
  const clock = Date.now();
  const runtime = createDouyinRuntime({
    dataDir: directory, autoSchedule: false, createAcceptance: false,
    settings: { ready: Promise.resolve(), current: () => ({
      douyinDmEnabled: false, douyinDmRecoveryIntervalSeconds: 300,
    }) },
    ctx: { async push() {}, async isOwner() { return true; } },
    robotKey: 'review', ownerBinding: () => '',
    reserveSend: async () => ({ ok: true }), rateInfo: () => ({}),
    now: () => clock,
    setTimeout(_callback, delay) {
      scheduledDelay = delay;
      return { unref() {} };
    },
    clearTimeout() {},
    workerFactory: async (options) => {
      onEvent = options.onEvent;
      return { async preflight() { return { code: 'DY_OK' }; },
        async request() { return {}; }, async close() {} };
    },
  });
  try {
    await runtime.ready;
    await runtime.loginStart();
    await onEvent({ type: 'login', login: {
      state: 'challenge', verificationKind: 'qr-mfa',
      verificationAvailable: true, expiresAt: clock + 5000,
    } });
    assert.ok(scheduledDelay >= 5000 && scheduledDelay <= 300_000);
  } finally {
    await runtime.deactivate();
    await runtime.flush();
    await fs.rm(directory, { recursive: true, force: true });
  }
});
