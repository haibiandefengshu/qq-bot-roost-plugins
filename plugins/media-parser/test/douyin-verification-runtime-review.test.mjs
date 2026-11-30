import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createDouyinRuntime } from '../douyin-runtime.js';

const UUID = '00000000-0000-4000-8000-000000000001';
const ACCOUNT = '1234567890';
const IM_ACCOUNT = '987654321';
const BASE = 1_700_000_000_000;

function settingsFake() {
  return {
    ready: Promise.resolve(),
    current: () => ({
      douyinDmEnabled: false,
      douyinDmRecoveryIntervalSeconds: 300,
      douyinDmNodePath: '',
    }),
    get: () => undefined,
    async flush() {},
  };
}

function ctxFake() {
  return {
    isOwner: async (id) => id === 'owner-1',
    getGroup: async (id) => ({ groupId: id, groupOpenid: id, name: '群', enabled: true }),
    gate: { check: async () => ({ allowed: true }) },
    push: async () => ({ id: 'sent-1' }),
    delivery: { get: () => null },
  };
}

function workerFake() {
  const state = { calls: [], responses: {}, client: null, closed: 0 };
  const factory = async (options) => {
    const client = {
      async preflight() {
        return { code: 'DY_OK', nodeVersion: '22.0.0', sqliteAvailable: true };
      },
      async request(action, payload = {}) {
        state.calls.push({ action, payload });
        const responder = state.responses[action];
        return responder ? responder(payload) : { ok: true };
      },
      async close() { state.closed += 1; },
      async emit(event) { return options.onEvent(event); },
    };
    state.client = client;
    return client;
  };
  return { factory, state };
}

function timerFake() {
  let nextId = 0;
  const pending = new Map();
  return {
    pending,
    setTimeoutImpl(fn, ms) {
      const id = ++nextId;
      pending.set(id, { fn, ms });
      return { id, unref() {} };
    },
    clearTimeoutImpl(handle) {
      if (handle && handle.id !== undefined) pending.delete(handle.id);
    },
  };
}

async function harness() {
  const clock = { now: BASE };
  const timers = timerFake();
  const worker = workerFake();
  const dataDir = await fs.mkdtemp(path.join(process.cwd(), '.tmp-dy-review-'));
  const runtime = createDouyinRuntime({
    ctx: ctxFake(),
    settings: settingsFake(),
    dataDir,
    robotKey: 'bot-1',
    ownerBinding: () => 'owner-1',
    reserveSend: async () => ({ ok: true }),
    rateInfo: () => ({ used: 0, remaining: 2, nextAt: null }),
    workerFactory: worker.factory,
    autoSchedule: false,
    now: () => clock.now,
    createAcceptance: false,
    setTimeout: timers.setTimeoutImpl,
    clearTimeout: timers.clearTimeoutImpl,
  });
  await runtime.ready;
  return {
    runtime,
    worker,
    clock,
    timers,
    async cleanup() {
      await runtime.flush().catch(() => {});
      await runtime.deactivate().catch(() => {});
      await fs.rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function waitFor(predicate) {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('condition not reached');
}

async function beginVerification(h, expiresAt = BASE + 120_000, available = true) {
  await h.runtime.loginStart();
  await h.worker.state.client.emit({
    type: 'login',
    login: {
      state: 'challenge',
      verificationKind: 'qr-mfa',
      verificationAvailable: available,
      expiresAt,
    },
  });
}

function assertStale(error) {
  assert.equal(error?.code, 'DY_STALE');
  return true;
}

test('runtime verificationOpen accepts only the literal loopback token URL', async () => {
  const h = await harness();
  try {
    await beginVerification(h);
    const good = `http://127.0.0.1:54321/?token=${UUID}`;
    const bad = [
      `http://localhost:54321/?token=${UUID}`,
      `http://127.0.0.1:54321/?token=${UUID}#`,
      `http://127.0.0.1:54321/?token=${UUID}&extra=1`,
      `http://user:pass@127.0.0.1:54321/?token=${UUID}`,
      `http://127.0.0.1:054321/?token=${UUID}`,
      `http://127.0.0.1:80/?token=${UUID}`,
      ` http://127.0.0.1:54321/?token=${UUID}`,
      `http://127.0.0.1:54321/?%74oken=${UUID}`,
      `http://127.0.0.1:54321/?token=${UUID.slice(0, -1)}`,
    ];
    for (const value of bad) {
      h.worker.state.responses.verificationOpen = async () => ({
        verificationKind: 'qr-mfa', verificationAvailable: true, url: value,
      });
      await assert.rejects(h.runtime.verificationOpen(), (error) => {
        assert.equal(error?.code, 'DY_CHALLENGE');
        return true;
      });
    }
    h.worker.state.responses.verificationOpen = async () => ({
      verificationKind: 'qr-mfa', verificationAvailable: true, url: good,
    });
    const result = await h.runtime.verificationOpen();
    assert.equal(result.url, good);
  } finally {
    await h.cleanup();
  }
});

test('runtime verificationOpen reply after cancel is stale and never revives the URL', async () => {
  const h = await harness();
  try {
    await beginVerification(h);
    let resolveOpen;
    h.worker.state.responses.verificationOpen = () => new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const pending = h.runtime.verificationOpen();
    await waitFor(() => h.worker.state.calls.some((call) => call.action === 'verificationOpen'));
    h.worker.state.responses.loginCancel = async () => ({ login: { state: 'cancelled' } });
    await h.runtime.loginCancel();
    resolveOpen({
      verificationKind: 'qr-mfa',
      verificationAvailable: true,
      url: `http://127.0.0.1:54321/?token=${UUID}`,
    });
    await assert.rejects(pending, assertStale);
    const login = await h.runtime.loginStatus(false);
    assert.equal(login.state, 'cancelled');
    assert.equal(Object.prototype.hasOwnProperty.call(login, 'verificationKind'), false);
  } finally {
    await h.cleanup();
  }
});

test('runtime completion holds recovery, drops the URL and surfaces a real continuation error', async () => {
  const h = await harness();
  try {
    await beginVerification(h);
    let resolveOpen;
    h.worker.state.responses.verificationOpen = () => new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const pending = h.runtime.verificationOpen();
    await waitFor(() => h.worker.state.calls.some((call) => call.action === 'verificationOpen'));
    await h.worker.state.client.emit({
      type: 'login',
      login: {
        state: 'challenge',
        verificationKind: 'qr-mfa',
        verificationAvailable: false,
        expiresAt: BASE + 30_000,
      },
    });
    resolveOpen({
      verificationKind: 'qr-mfa',
      verificationAvailable: true,
      url: `http://127.0.0.1:54321/?token=${UUID}`,
    });
    await assert.rejects(pending, assertStale);
    let login = await h.runtime.loginStatus(false);
    assert.equal(login.verificationKind, 'qr-mfa');
    assert.equal(login.verificationAvailable, false);
    assert.equal(h.runtime.getStatus().state, 'waiting_verification');

    await h.worker.state.client.emit({
      type: 'login',
      login: { state: 'error', errorCode: 'DY_LOGIN_ERROR' },
    });
    login = await h.runtime.loginStatus(false);
    assert.equal(login.state, 'error');
    assert.equal(login.errorCode, 'DY_LOGIN_ERROR');
    assert.equal(Object.prototype.hasOwnProperty.call(login, 'verificationKind'), false);
    assert.equal(h.runtime.getStatus().state, 'waiting_login');
  } finally {
    await h.cleanup();
  }
});

test('runtime repeated challenge events never extend the bounded verification deadline', async () => {
  const h = await harness();
  try {
    await beginVerification(h, BASE + 5_000);
    await h.worker.state.client.emit({
      type: 'login',
      login: {
        state: 'challenge',
        verificationKind: 'qr-mfa',
        verificationAvailable: true,
        expiresAt: BASE + 300_000,
      },
    });
    h.clock.now = BASE + 6_000;
    h.worker.state.responses.verificationOpen = async () => ({
      verificationKind: 'qr-mfa',
      verificationAvailable: true,
      url: `http://127.0.0.1:54321/?token=${UUID}`,
    });
    await assert.rejects(h.runtime.verificationOpen(), (error) => {
      assert.equal(error?.code, 'DY_CHALLENGE');
      return true;
    });
  } finally {
    await h.cleanup();
  }
});

test('runtime terminal expiry clears verification fields and scheduling state', async () => {
  const h = await harness();
  try {
    await beginVerification(h);
    await h.worker.state.client.emit({
      type: 'login',
      login: { state: 'expired', errorCode: 'DY_QR' },
    });
    const login = await h.runtime.loginStatus(false);
    assert.equal(login.state, 'expired');
    assert.equal(Object.prototype.hasOwnProperty.call(login, 'verificationKind'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(login, 'verificationAvailable'), false);
    assert.notEqual(h.runtime.getStatus().state, 'waiting_verification');
  } finally {
    await h.cleanup();
  }
});

test('local verification expiry clears stale status even without a worker expiry event', async () => {
  const h = await harness();
  try {
    await beginVerification(h, BASE + 5000);
    h.clock.now = BASE + 5001;
    const login = await h.runtime.loginStatus(false);
    assert.equal(login.state, 'expired');
    assert.equal(login.verificationKind, undefined);
    assert.equal(login.verificationAvailable, undefined);
    assert.notEqual(h.runtime.getStatus().state, 'waiting_verification');
  } finally {
    await h.cleanup();
  }
});
