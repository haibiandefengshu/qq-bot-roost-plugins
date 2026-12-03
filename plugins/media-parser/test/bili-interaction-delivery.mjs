import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createBiliInteractionDelivery, BiliInteractionDeliveryError,
  BI_DELIVERY_TEXT_LIMIT, readLedger,
} from '../bili-interaction-delivery.js';
import {
  createBiliInteractionStore, createCategoryState, createInteractionAccount,
} from '../bili-interaction-store.js';

const T = 1_700_000_000_000;
const UID = '9007199254740993';
const ROBOT = 'robot-1';
const EPOCH = 'epoch-1';

function sampleEvent(category = 'like', index = 1) {
  const shortId = String(index).padStart(12, 'A');
  return {
    category,
    identity: `${category}-${index}`,
    sourceRevision: `${category}-${index}-r1`,
    sourceAt: 1_699_999_990,
    observedAt: T + index,
    count: 1,
    aggregate: false,
    unavailable: false,
    actorNames: [`用户${index}`],
    actorUids: [String(500 + index)],
    objectId: String(700 + index),
    type: category,
    business: '',
    title: `来源 ${index}`,
    body: category === 'reply' ? `正文 ${index}` : '',
    targetContent: `被回复内容 ${index}`,
    rootContent: '',
    link: `https://space.bilibili.com/${5000 + index}`,
    key: `${category}:${index}`,
    shortId: `BI-${shortId}`,
    state: 'queued',
    createdAt: T + index,
    updatedAt: T + index,
    batchKey: '',
  };
}

function createFakeStore({ unbound = false } = {}) {
  let state;
  const cloneValue = (value) => value === undefined
    ? undefined : JSON.parse(JSON.stringify(value));
  const ready = Promise.resolve();
  const listeners = new Set();
  const store = {
    ready,
    current() { return cloneValue(state); },
    read(fn) { return fn(state); },
    async flush() {},
    bindOwner(owner) {
      if (!state.target) state.target = { kind: 'c2c', groupId: '', version: 0 };
      state.owner = owner;
      listeners.forEach((listener) => listener(state));
    },
    settings: { owner: '' },
    transaction(mutator) {
      const draft = cloneValue(state);
      const result = mutator(draft);
      state = draft;
      return Promise.resolve(cloneValue(result));
    },
    snapshot() { return cloneValue(state); },
  };
  state = {
    schemaVersion: 1,
    robotKey: ROBOT,
    currentUid: unbound ? '' : UID,
    target: { kind: 'c2c', groupId: '', version: 0 },
    accounts: unbound ? {} : {
      [UID]: {
        accountEpoch: EPOCH,
        categories: {
          like: { enabled: true, observations: { 'like-1': { sourceRevision: 'like-1-r1' } } },
          reply: { enabled: false, observations: {} },
          follow: { enabled: true, observations: {} },
        },
        events: {},
        batches: {},
      },
    },
  };
  return store;
}

function createSharedStore(owner = 'owner-1') {
  const cloneBinding = (value) => JSON.parse(JSON.stringify(value));
  let binding = owner ? { target: owner, version: 1 } : { target: '', version: 0 };
  const calls = [];
  let current = T;
  return {
    calls,
    binding() { return cloneBinding(binding); },
    setOwner(value) { binding = { target: value, version: binding.version + 1 }; },
    setClock(value) { current = value; },
    async reserveSendCall() {
      const recent = calls.filter((value) => current - value < 60_000);
      if (recent.length >= 2) {
        throw new BiliInteractionDeliveryError('DM_RATE_LIMIT', 'rate limited', {
          retryAfterMs: 60_000 - (current - recent[0]),
        });
      }
      calls.push(current);
      return { used: recent.length + 1, remaining: 1 - recent.length };
    },
    rateInfo() {
      const recent = calls.filter((value) => current - value < 60_000);
      return { used: recent.length, remaining: 2 - recent.length };
    },
  };
}

function createHost({ owner = 'owner-1', reach = true, quota = 10, responder = null } = {}) {
  const pushes = [];
  const replies = [];
  let ledger = new Map();
  const ctx = {
    isOwner: async (target) => target === owner,
    reach: {
      canC2C: async () => reach,
      canGroupPush: async () => reach,
    },
    quotaLeft: async () => quota,
    getGroup: async (id) => ({ groupId: id, groupOpenid: id, name: '测试群', enabled: true }),
    gate: { check: async () => ({ allowed: true }) },
    ledger: {
      get: (requestId) => ledger.get(requestId) || null,
      set: (requestId, value) => ledger.set(requestId, value),
    },
    api: { seqMap: new Map() },
    async push(target, text, options) {
      pushes.push({ target, text, options });
      if (responder) return responder({ target, text, options }, pushes);
      ledger.set(options.requestId, { state: 'sent' });
      return { id: `push-${pushes.length}` };
    },
  };
  const makeMsg = (from = owner, id = 'incoming-1') => {
    const msg = {
      id,
      kind: 'c2c',
      chatId: from,
      userId: from,
      receivedAt: T,
      async replyNow(text, options) {
        replies.push({ target: from, text, options });
        ctx.api.seqMap.set(id, (ctx.api.seqMap.get(id) || 0) + 1);
        ledger.set(options.requestId, { state: 'sent' });
        return { id: `reply-${replies.length}` };
      },
    };
    return msg;
  };
  return {
    ctx, pushes, replies, makeMsg,
    setLedger(value) { ledger = value; },
    getLedger: () => ledger,
  };
}

function addEvent(store, event) {
  return store.transaction((draft) => {
    draft.accounts[UID].events[event.key] = event;
  });
}

function memoryIo() {
  const files = new Map();
  return {
    async readFile(file) {
      if (!files.has(file)) {
        const error = new Error('ENOENT');
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(file);
    },
    async writeFile(file, data) {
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
}

function setup(options = {}) {
  const store = createFakeStore({ unbound: options.unbound });
  const sharedStore = createSharedStore(options.owner === undefined ? 'owner-1' : options.owner);
  const host = createHost({
    owner: options.owner === undefined ? 'owner-1' : options.owner,
    reach: options.reach ?? true,
    quota: options.quota ?? 10,
    responder: options.responder,
  });
  const groups = {
    resolve: async (id) => ({ id, name: '测试群', enabled: true }),
  };
  const delivery = createBiliInteractionDelivery({
    store,
    sharedStore,
    ctx: host.ctx,
    groups,
    now: () => options.clock?.() ?? T,
  });
  return { store, sharedStore, host, delivery };
}

test('pump sends at most one immutable batch and marks observation notified', async () => {
  const f = setup();
  for (let index = 1; index <= 12; index += 1) {
    await addEvent(f.store, sampleEvent('like', index));
  }
  const first = await f.delivery.pump({
    accountUid: UID,
    enabledCategories: ['like'],
    guard: () => true,
  });
  assert.equal(first.sent, 1);
  assert.equal(f.host.pushes.length, 1);
  assert.equal(f.host.pushes[0].options.kind, 'c2c');
  assert.ok(f.host.pushes[0].text.length <= BI_DELIVERY_TEXT_LIMIT);

  const state = f.store.snapshot();
  const account = state.accounts[UID];
  const sent = Object.values(account.events).filter((event) => event.state === 'sent');
  assert.equal(sent.length <= 10, true);
  assert.equal(sent.length >= 1, true);
  assert.equal(
    account.categories.like.observations['like-1'].notifiedRevision,
    'like-1-r1',
  );

  await f.delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
  assert.equal(f.host.pushes.length, 2);
});

test('shared budget failure keeps an unsent batch planned with no host call', async () => {
  const f = setup();
  await f.sharedStore.reserveSendCall({ at: T });
  await f.sharedStore.reserveSendCall({ at: T });
  await addEvent(f.store, sampleEvent('like', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
  assert.equal(f.host.pushes.length, 0);
  const batch = Object.values(f.store.snapshot().accounts[UID].batches)[0];
  assert.equal(batch.state, 'planned');
});

test('target version freezes an existing batch and never reroutes it', async () => {
  const f = setup({ reach: false });
  await addEvent(f.store, sampleEvent('follow', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['follow'] });
  const old = Object.values(f.store.snapshot().accounts[UID].batches)[0];
  await f.delivery.configureTarget({ kind: 'group', groupId: 'group-2' });
  assert.equal(f.store.snapshot().target.version, 1);

  await f.delivery.pump({ accountUid: UID, enabledCategories: ['follow'] });
  assert.equal(f.host.pushes.length, 0);
  const after = Object.values(f.store.snapshot().accounts[UID].batches)
    .find((batch) => batch.key === old.key);
  assert.equal(after.targetKind, 'c2c');
  assert.equal(after.targetVersion, 0);
  assert.equal(after.state, 'planned');
});

test('group target is independent, validated and frozen into the batch', async () => {
  const f = setup();
  await f.delivery.configureTarget({ kind: 'group', groupId: 'group-4' });
  await addEvent(f.store, sampleEvent('follow', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['follow'] });
  assert.equal(f.host.pushes.length, 1);
  assert.equal(f.host.pushes[0].target, 'group-4');
  assert.equal(f.host.pushes[0].options.kind, 'group');
  const batch = Object.values(f.store.snapshot().accounts[UID].batches)[0];
  assert.equal(batch.targetKind, 'group');
  assert.equal(batch.target, 'group-4');
  assert.equal(f.store.snapshot().target.groupId, 'group-4');
});

test('ledger pending and unknown are never blindly resent', async () => {
  for (const state of ['pending', 'unknown']) {
    const f = setup({
      responder: (call) => {
        f.host.setLedger(new Map([[call.options.requestId, { state }]]));
        return {};
      },
    });
    await addEvent(f.store, sampleEvent('like', 1));
    await f.delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
    assert.equal(f.host.pushes.length, 1);
    await f.delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
    assert.equal(f.host.pushes.length, 1);
    const batch = Object.values(f.store.snapshot().accounts[UID].batches)[0];
    assert.equal(batch.state, state);
  }
});

test('a blocked category does not stall another enabled category', async () => {
  const f = setup({
    responder: (call) => {
      if (call.text.includes('收到的赞')) {
        throw Object.assign(new Error('pending review'), { code: 'pending' });
      }
      return { id: 'reply-ok' };
    },
  });
  await addEvent(f.store, sampleEvent('like', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['like', 'reply'] });
  assert.equal(f.host.pushes.length, 1);
  await addEvent(f.store, sampleEvent('reply', 2));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['like', 'reply'] });
  assert.equal(f.host.pushes.length, 2);
  assert.match(f.host.pushes[1].text, /评论与回复/);
});

test('owner claim can deliver disabled queued categories without changing auto target', async () => {
  const f = setup();
  await addEvent(f.store, sampleEvent('reply', 1));
  await f.delivery.configureTarget({ kind: 'group', groupId: 'group-3' });
  const result = await f.delivery.claim(f.host.makeMsg('owner-1', 'claim-1'), {
    category: 'reply',
  });
  assert.equal(result.sent, 1);
  assert.equal(f.host.replies.length, 1);
  assert.equal(f.host.replies[0].target, 'owner-1');
  assert.equal(f.store.snapshot().target.kind, 'group');
  const event = Object.values(f.store.snapshot().accounts[UID].events)
    .find((value) => value.category === 'reply');
  assert.equal(event.state, 'sent');
});

test('claim and view reject non-owner C2C access', async () => {
  const f = setup();
  await addEvent(f.store, sampleEvent('like', 1));
  const stranger = f.host.makeMsg('stranger', 'stranger-1');
  await assert.rejects(f.delivery.claim(stranger), { code: 'BI_OWNER_REQUIRED' });
  await assert.rejects(
    f.delivery.view(stranger, { shortId: 'BI-AAAAAAAAAAA1' }),
    { code: 'BI_OWNER_REQUIRED' },
  );
});

test('view uses a fixed request id and does not mutate sent event state', async () => {
  const f = setup();
  const event = sampleEvent('reply', 1);
  await addEvent(f.store, event);
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['reply'] });
  assert.deepEqual(f.sharedStore.rateInfo(), { used: 1, remaining: 1 });
  const before = f.store.snapshot().accounts[UID].events[event.key];
  const first = await f.delivery.view(
    f.host.makeMsg('owner-1', 'view-1'),
    { shortId: 'BI-AAAAAAAAAAA1', page: 1 },
  );
  assert.equal(first.ok, true);
  assert.equal(first.sent, 1);
  const second = await f.delivery.view(
    f.host.makeMsg('owner-1', 'view-1'),
    { shortId: 'BI-AAAAAAAAAAA1', page: 1 },
  );
  assert.equal(second.sent, 0);
  assert.equal(f.host.replies.length, 1);
  f.sharedStore.setClock(T + 60_000);
  const again = await f.delivery.view(
    f.host.makeMsg('owner-1', 'view-2'),
    { shortId: 'BI-AAAAAAAAAAA1', page: 1 },
  );
  assert.equal(again.sent, 1);
  assert.notEqual(f.host.replies[0].options.requestId, f.host.replies[1].options.requestId);
  const after = f.store.snapshot().accounts[UID].events[event.key];
  assert.equal(after.state, before.state);
  assert.equal(after.updatedAt, before.updatedAt);
});

test('native delivery lookup takes precedence over a conflicting legacy ledger row', async () => {
  const value = await readLedger({
    delivery: { get: async () => ({ state: 'pending' }) },
    ledger: { get: async () => ({ state: 'sent' }) },
  }, 'synthetic-request');
  assert.equal(value.state, 'pending');
});

test('synthetic tests get new request ids after confirmed sends and retain unknown ids across restart', async () => {
  const f = setup();
  assert.equal((await f.delivery.sendTest()).sent, 1);
  assert.equal((await f.delivery.sendTest()).sent, 1);
  assert.notEqual(f.host.pushes[0].options.requestId, f.host.pushes[1].options.requestId);
  const uncertain = setup({ responder: () => undefined });
  assert.equal((await uncertain.delivery.sendTest()).state, 'unknown');
  const replacement = createBiliInteractionDelivery({
    store: uncertain.store, sharedStore: uncertain.sharedStore, ctx: uncertain.host.ctx, now: () => T,
  });
  assert.equal((await replacement.sendTest()).state, 'unknown');
  assert.equal(uncertain.host.pushes.length, 1);
});

test('test dispatch rechecks target identity after awaiting shared reservation', async () => {
  const f = setup();
  f.sharedStore.reserveSendCall = async () => {
    await f.store.transaction((draft) => { draft.target.version += 1; });
    return { remaining: 1 };
  };
  await assert.rejects(f.delivery.sendTest(), { code: 'BI_STALE' });
  assert.equal(f.host.pushes.length, 0);
});

test('view rejects an account switch during the ledger await and never dispatches old content', async () => {
  const f = setup();
  const event = sampleEvent('reply', 1);
  await addEvent(f.store, event);
  f.host.ctx.delivery = { get: async () => {
    await f.store.transaction((draft) => {
      draft.currentUid = '123';
      draft.accounts['123'] = createInteractionAccount('epoch-2');
    });
    return null;
  } };
  await assert.rejects(f.delivery.view(f.host.makeMsg(), { shortId: event.shortId }), { code: 'BI_STALE' });
  assert.equal(f.host.replies.length, 0);
});

test('claim and view consume the same content budget as automatic pushes', async () => {
  const f = setup();
  await addEvent(f.store, sampleEvent('reply', 1));
  await f.delivery.pump({ enabledCategories: ['reply'], accountUid: UID });
  await f.delivery.view(f.host.makeMsg('owner-1', 'page-1'), { shortId: 'BI-AAAAAAAAAAA1' });
  await assert.rejects(
    f.delivery.view(f.host.makeMsg('owner-1', 'page-2'), { shortId: 'BI-AAAAAAAAAAA1' }),
    { code: 'BI_RATE_LIMIT' },
  );
  await addEvent(f.store, sampleEvent('reply', 2));
  assert.equal((await f.delivery.claim(f.host.makeMsg('owner-1', 'claim-1'))).sent, 0);
  assert.equal(f.host.replies.length, 1);
  f.sharedStore.setClock(T + 60_000);
  assert.equal((await f.delivery.claim(f.host.makeMsg('owner-1', 'claim-2'))).sent, 1);
});

test('categories rotate under continuous like backlog', async () => {
  const f = setup();
  for (const category of ['like', 'reply', 'follow']) await addEvent(f.store, sampleEvent(category, 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: CATEGORIES_FOR_TEST });
  await addEvent(f.store, sampleEvent('like', 2));
  await f.delivery.pump({ accountUid: UID, enabledCategories: CATEGORIES_FOR_TEST });
  f.sharedStore.setClock(T + 60_000);
  await addEvent(f.store, sampleEvent('like', 3));
  await f.delivery.pump({ accountUid: UID, enabledCategories: CATEGORIES_FOR_TEST });
  assert.match(f.host.pushes[0].text, /收到的赞/);
  assert.match(f.host.pushes[1].text, /评论与回复/);
  assert.match(f.host.pushes[2].text, /新增粉丝/);
});
const CATEGORIES_FOR_TEST = ['like', 'reply', 'follow'];

test('full view exposes the retained tail beyond 8000 characters and summary retains its short id', async () => {
  const f = setup();
  const event = sampleEvent('reply', 1);
  event.body = '正'.repeat(6000);
  event.targetContent = '对'.repeat(3000);
  event.rootContent = '根'.repeat(2900) + '最后的保留片段';
  await addEvent(f.store, event);
  const first = await f.delivery.view(f.host.makeMsg('owner-1', 'long-1'), { shortId: event.shortId });
  assert.ok(first.totalPages > 6);
  await f.delivery.view(f.host.makeMsg('owner-1', 'long-last'), { shortId: event.shortId, page: first.totalPages });
  assert.match(f.host.replies.at(-1).text, /最后的保留片段/);
  f.sharedStore.setClock(T + 60_000);
  event.link = 'https://www.bilibili.com/' + 'a'.repeat(1800);
  await f.store.transaction((draft) => { draft.accounts[UID].events[event.key] = event; });
  await f.delivery.pump({ enabledCategories: ['reply'], accountUid: UID });
  assert.ok(f.host.pushes[0].text.length <= BI_DELIVERY_TEXT_LIMIT);
  assert.match(f.host.pushes[0].text, /编号：BI-AAAAAAAAAAA1/);
});

test('a confirmed failed automatic batch can be claimed after backoff using the same fixed request', async () => {
  let clock = T;
  const f = setup({ clock: () => clock });
  f.host.ctx.push = async (target, text, options) => {
    f.host.getLedger().set(options.requestId, { state: 'failed' });
    return { state: 'failed' };
  };
  await addEvent(f.store, sampleEvent('reply', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['reply'] });
  const batch = Object.values(f.store.snapshot().accounts[UID].batches)[0];
  clock += 60_001;
  f.sharedStore.setClock(clock);
  assert.equal((await f.delivery.claim(f.host.makeMsg())).sent, 1);
  assert.equal(f.host.replies[0].options.requestId, batch.requestId);
});

test('status is bounded and does not expose body, names, UID or owner target', async () => {
  const f = setup();
  await addEvent(f.store, sampleEvent('like', 1));
  await f.delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
  const status = f.delivery.status();
  const text = JSON.stringify(status);
  assert.equal(text.includes('用户1'), false);
  assert.equal(text.includes(UID), false);
  assert.equal(text.includes('owner-1'), false);
  assert.equal(text.includes('被回复内容'), false);
  assert.equal(status.available, true);
});

test('synthetic test can verify delivery before a Bili account baseline exists', async () => {
  const f = setup({ unbound: true });
  const result = await f.delivery.sendTest();
  assert.equal(result.ok, true);
  assert.equal(result.sent, 1);
  assert.equal(f.host.pushes.length, 1);
  assert.match(f.host.pushes[0].text, /互动通知测试/);
  assert.equal(f.store.snapshot().currentUid, '');
});

test('real interaction store persists the fixed batch and notified revision', async () => {
  const store = createBiliInteractionStore({
    dataDir: '/interaction-data',
    robotKey: ROBOT,
    io: memoryIo(),
    now: () => T,
  });
  await store.ready;
  const event = sampleEvent('like', 1);
  await store.transaction((draft) => {
    const account = createInteractionAccount(EPOCH);
    account.categories.like = {
      ...createCategoryState(),
      enabled: true,
      observations: {
        'like-1': { sourceRevision: 'like-1-r1', queuedRevision: 'like-1-r1' },
      },
    };
    account.events = { [event.key]: event };
    account.batches = {};
    draft.currentUid = UID;
    draft.accounts[UID] = account;
  });
  const sharedStore = createSharedStore('owner-1');
  const host = createHost({ owner: 'owner-1' });
  const delivery = createBiliInteractionDelivery({
    store,
    sharedStore,
    ctx: host.ctx,
    groups: { resolve: async (id) => ({ id, enabled: true }) },
    now: () => T,
  });
  const result = await delivery.pump({ accountUid: UID, enabledCategories: ['like'] });
  assert.equal(result.sent, 1);
  assert.equal(host.pushes.length, 1);
  const saved = store.current().accounts[UID];
  assert.equal(saved.events[event.key].state, 'sent');
  assert.equal(saved.categories.like.observations['like-1'].notifiedRevision, 'like-1-r1');
  assert.equal(Object.values(saved.batches)[0].state, 'sent');
});
