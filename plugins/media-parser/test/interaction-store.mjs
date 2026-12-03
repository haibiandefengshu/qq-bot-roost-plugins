import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  BiliInteractionStoreError,
  createBiliInteractionStore,
  createInteractionAccount,
} from '../bili-interaction-store.js';

const T = 1_700_000_000_000;
const FILE = path.join('/data', 'bili-interaction-state.json');

function memoryIo(initial = {}) {
  const files = new Map(Object.entries(initial));
  const writes = [];
  const reads = [];
  const io = {
    files,
    writes,
    reads,
    async readFile(file) {
      reads.push(file);
      if (!files.has(file)) {
        const error = new Error('missing');
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(file);
    },
    async _writeFile(file, data, options) {
      writes.push({ file, data: String(data), options });
      files.set(file, String(data));
    },
    async rename(from, to) {
      if (!files.has(from)) throw new Error('missing temporary file');
      files.set(to, files.get(from));
      files.delete(from);
    },
    async unlink(file) { files.delete(file); },
    async mkdir() {},
  };
  io.writeFile = (...args) => io._writeFile(...args);
  return io;
}

async function makeStore(options = {}) {
  const io = options.io || memoryIo();
  const store = createBiliInteractionStore({
    dataDir: '/data',
    robotKey: 'robot-1',
    now: () => T,
    io,
    ...options,
  });
  await store.ready;
  return { store, io };
}

function sampleEvent(category = 'like', identity = '1') {
  return {
    category,
    identity,
    sourceRevision: `revision-${category}-${identity}`,
    sourceAt: 1_699_999_990,
    observedAt: T,
    count: 1,
    aggregate: false,
    unavailable: false,
    actorNames: ['synthetic'],
    actorUids: ['2'],
    objectId: '3',
    type: category,
    business: '',
    title: '',
    body: '',
    targetContent: '',
    rootContent: '',
    link: '',
    key: `event-${category}-${identity}`,
    shortId: 'BI-ABCDEF123456',
    state: 'queued',
    createdAt: T,
    updatedAt: T,
    batchKey: '',
  };
}

test('interaction store persists account partitions and returns clones', async () => {
  const { store, io } = await makeStore();
  await store.transaction((draft) => {
    draft.currentUid = '9007199254740993';
    draft.accounts[draft.currentUid] = createInteractionAccount('epoch-1');
    const event = sampleEvent();
    draft.accounts[draft.currentUid].events[event.key] = event;
  });
  const value = store.current();
  value.accounts['9007199254740993'].events['event-like-1'].title = 'mutated';
  assert.equal(
    store.current().accounts['9007199254740993'].events['event-like-1'].title,
    '',
  );
  const loaded = createBiliInteractionStore({
    dataDir: '/data', robotKey: 'robot-1', io,
  });
  await loaded.ready;
  assert.equal(loaded.current().currentUid, '9007199254740993');
  assert.equal(Object.keys(loaded.current().accounts['9007199254740993'].events).length, 1);
});

test('guard failure after async write rejects without replacing state', async () => {
  const gate = {};
  const io = memoryIo();
  const { store } = await makeStore({ io });
  await store.transaction((draft) => {
    draft.currentUid = '1';
    draft.accounts['1'] = createInteractionAccount('epoch-1');
  });
  const original = io._writeFile;
  io._writeFile = async (...args) => {
    await new Promise((resolve) => { gate.release = resolve; });
    return original(...args);
  };
  let active = true;
  const pending = store.transaction((draft) => {
    const event = sampleEvent();
    draft.accounts['1'].events[event.key] = event;
  }, { guard: () => active });
  while (typeof gate.release !== 'function') {
    await new Promise((resolve) => setImmediate(resolve));
  }
  active = false;
  gate.release();
  await assert.rejects(pending, { code: 'BI_STALE' });
  assert.equal(store.current().accounts['1'].events['event-like-1'], undefined);
  assert.equal([...io.files.keys()].some((file) => file.endsWith('.tmp')), false);
});

test('failed disk write keeps memory and disk at the prior committed state', async () => {
  const io = memoryIo();
  const { store } = await makeStore({ io });
  await store.transaction((draft) => {
    draft.currentUid = '1';
    draft.accounts['1'] = createInteractionAccount('epoch-1');
  });
  const before = io.files.get(store.filePath);
  io._writeFile = async () => { throw new Error('disk full'); };
  await assert.rejects(store.transaction((draft) => {
    const event = sampleEvent();
    draft.accounts['1'].events[event.key] = event;
  }), { code: 'BI_WRITE_FAILED' });
  assert.equal(store.current().accounts['1'].events['event-like-1'], undefined);
  assert.equal(io.files.get(store.filePath), before);
});

test('capacity rejects the complete commit and preserves progress', async () => {
  const io = memoryIo();
  const { store } = await makeStore({ io, maxUnfinished: 1 });
  await store.transaction((draft) => {
    draft.currentUid = '1';
    draft.accounts['1'] = createInteractionAccount('epoch-1');
    const first = sampleEvent();
    draft.accounts['1'].events[first.key] = first;
  });
  await assert.rejects(store.transaction((draft) => {
    draft.accounts['1'].categories.like.coverage.pages = 9;
    const second = sampleEvent('like', '2');
    draft.accounts['1'].events[second.key] = second;
  }), { code: 'BI_CAPACITY' });
  assert.equal(store.current().accounts['1'].categories.like.coverage.pages, 0);
  assert.equal(Object.keys(store.current().accounts['1'].events).length, 1);
});

test('corrupt and unsupported state files remain untouched', async () => {
  for (const [text, code] of [
    ['{"schemaVersion":1,', 'BI_STATE_CORRUPT'],
    ['{"schemaVersion":99,"accounts":{}}', 'BI_STATE_UNSUPPORTED'],
  ]) {
    const io = memoryIo({ [FILE]: text });
    const store = createBiliInteractionStore({ dataDir: '/data', robotKey: 'robot-1', io });
    await assert.rejects(store.ready, { code });
    assert.equal(io.files.get(FILE), text);
    assert.equal(store.loadError().code, code);
  }
});

test('state mutators are synchronous and prototype keys fail closed', async () => {
  const { store } = await makeStore();
  await assert.rejects(
    store.transaction(async (draft) => { draft.currentUid = ''; }),
    { code: 'BI_STATE_INVALID' },
  );
  await assert.rejects(store.transaction((draft) => {
    Object.defineProperty(draft.accounts, '__proto__', {
      value: {}, enumerable: true, configurable: true,
    });
  }), { code: 'BI_STATE_CORRUPT' });
  assert.ok(BiliInteractionStoreError);
});

test('initialBarrier delays the first read and the first schema is account-partitioned', async () => {
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const io = memoryIo();
  const store = createBiliInteractionStore({
    dataDir: '/data', robotKey: 'robot-1', io, initialBarrier: barrier,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(io.reads, []);
  release();
  await store.ready;
  assert.deepEqual(io.reads, [store.filePath]);
  const state = store.current();
  assert.deepEqual(state.events, undefined);
  assert.deepEqual(state.batches, undefined);
});

test('zero timestamps are valid and nested event corruption rejects the whole commit', async () => {
  const { store } = await makeStore();
  await store.transaction((draft) => {
    draft.currentUid = '1';
    draft.accounts['1'] = createInteractionAccount('epoch-1');
    const event = sampleEvent();
    event.observedAt = 0;
    event.createdAt = 0;
    event.updatedAt = 0;
    draft.accounts['1'].events[event.key] = event;
  });
  assert.equal(
    store.current().accounts['1'].events['event-like-1'].observedAt,
    0,
  );
  await assert.rejects(store.transaction((draft) => {
    draft.accounts['1'].events['event-like-1'].actorNames = 'not-an-array';
  }), { code: 'BI_STATE_CORRUPT' });
  assert.deepEqual(
    store.current().accounts['1'].events['event-like-1'].actorNames,
    ['synthetic'],
  );
  await store.transaction((draft) => {
    draft.accounts['1'].batches['batch-zero'] = {
      key: 'batch-zero',
      category: 'like',
      eventKeys: ['event-like-1'],
      state: 'planned',
      body: 'synthetic',
      requestId: 'request-zero',
      ownerTarget: 'owner-1',
      target: 'owner-1',
      targetKind: 'c2c',
      targetVersion: 0,
      segments: [{
        index: 0,
        body: 'synthetic',
        requestId: 'request-zero:0',
        state: 'planned',
        attempts: 0,
        nextRetryAt: 0,
        sentAt: null,
      }],
      createdAt: 0,
      updatedAt: 0,
    };
  });
  await assert.rejects(store.transaction((draft) => {
    draft.accounts['1'].batches['batch-zero'].segments[0].attempts = -1;
  }), { code: 'BI_STATE_CORRUPT' });
});

test('prune removes completed account records while retaining dedupe observations', async () => {
  const { store } = await makeStore({ completedRetentionMs: 100 });
  await store.transaction((draft) => {
    draft.currentUid = '1';
    draft.accounts['1'] = createInteractionAccount('epoch-1');
    const account = draft.accounts['1'];
    const event = sampleEvent();
    event.state = 'sent';
    account.events[event.key] = event;
    account.categories.like.observations[event.identity] = {
      identity: event.identity,
      category: 'like',
      sourceRevision: event.sourceRevision,
      sourceAt: event.sourceAt,
      observedAt: T,
      count: 1,
      aggregate: false,
      unavailable: false,
      objectId: event.objectId,
      type: event.type,
      business: event.business,
      queuedRevision: event.sourceRevision,
      notifiedRevision: event.sourceRevision,
    };
    account.batches['batch-1'] = {
      key: 'batch-1',
      category: 'like',
      eventKeys: [event.key],
      state: 'sent',
      body: 'synthetic',
      requestId: 'request-1',
      ownerTarget: 'owner-1',
      target: 'owner-1',
      targetKind: 'c2c',
      targetVersion: 0,
      segments: [{
        index: 0,
        body: 'synthetic',
        requestId: 'request-1:0',
        state: 'sent',
        attempts: 1,
        nextRetryAt: 0,
        sentAt: T,
      }],
      createdAt: T,
      updatedAt: T,
    };
  });
  const removed = await store.prune(T + 101);
  assert.deepEqual(removed, { removedEvents: 1, removedBatches: 1 });
  const account = store.current().accounts['1'];
  assert.equal(account.events['event-like-1'], undefined);
  assert.equal(account.batches['batch-1'], undefined);
  assert.ok(account.categories.like.observations['1']);
});

test('legacy root queues fail closed on the first schema', async () => {
  const base = {
    schemaVersion: 1,
    robotKey: 'robot-1',
    updatedAt: T,
    currentUid: '',
    target: { kind: 'c2c', groupId: '', version: 0 },
    accounts: {},
    events: {},
    batches: {},
  };
  const io = memoryIo({ [FILE]: JSON.stringify(base) });
  const store = createBiliInteractionStore({ dataDir: '/data', robotKey: 'robot-1', io });
  await assert.rejects(store.ready, { code: 'BI_STATE_CORRUPT' });
  assert.equal(io.files.get(FILE), JSON.stringify(base));
});

test('auxiliary delivery records are bounded maps with safe fields and zero-safe times', async () => {
  const { store } = await makeStore();
  await store.transaction((draft) => {
    draft.testNotifications = { fixture: { requestId: 'request-1', state: 'unknown', createdAt: 0 } };
    draft.viewNotifications = { 'request-view': { requestId: 'request-view', state: 'sent', createdAt: T } };
  });
  for (const change of [
    (draft) => { draft.testNotifications = []; },
    (draft) => { draft.viewNotifications['request-view'].body = 'must not be stored here'; },
    (draft) => { draft.testNotifications.fixture.state = 'invalid'; },
    (draft) => { draft.testNotifications.fixture.createdAt = -1; },
    (draft) => {
      draft.testNotifications = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [
        `id-${i}`, { requestId: `request-${i}`, state: 'pending', createdAt: T },
      ]));
    },
  ]) {
    await assert.rejects(store.transaction(change), { code: 'BI_STATE_CORRUPT' });
    assert.equal(store.current().testNotifications.fixture.state, 'unknown');
  }
});

test('durable workflow metadata rejects credentials, invalid completion flags and unbounded maps', async () => {
  const { store } = await makeStore();
  const key = 'a'.repeat(64);
  await store.transaction((draft) => {
    draft.syncCycles = { [key]: { workflowId: 'fixture-workflow', createdAt: 0, completed: { like: true } } };
  });
  for (const change of [
    (draft) => { draft.syncCycles[key].cookie = 'synthetic'; },
    (draft) => { draft.syncCycles[key].completed.other = true; },
    (draft) => { draft.syncCycles[key].completed.like = 'true'; },
    (draft) => {
      draft.syncCycles = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [
        String(i).repeat(64), { workflowId: `fixture-${i}`, createdAt: T },
      ]));
    },
  ]) await assert.rejects(store.transaction(change), { code: 'BI_STATE_CORRUPT' });
});
