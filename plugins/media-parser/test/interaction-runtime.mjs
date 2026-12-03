import test from 'node:test';
import assert from 'node:assert/strict';
import { createBiliInteractionService } from '../bili-interaction.js';
import {
  createBiliInteractionStore,
  createInteractionAccount,
} from '../bili-interaction-store.js';

const T = 1_700_000_000_000;
const UID = '9007199254740993';

function memoryIo() {
  const files = new Map();
  return {
    async readFile(file) {
      if (!files.has(file)) {
        const error = new Error('missing');
        error.code = 'ENOENT';
        throw error;
      }
      return files.get(file);
    },
    async writeFile(file, data) { files.set(file, String(data)); },
    async rename(from, to) { files.set(to, files.get(from)); files.delete(from); },
    async unlink(file) { files.delete(file); },
    async mkdir() {},
  };
}

function settingsFake({
  cookie = 'SESSDATA=synthetic', like = true, reply = false, follow = false,
} = {}) {
  let value = cookie;
  let revision = 1;
  let config = {
    biliLikeNotifyEnabled: like,
    biliReplyNotifyEnabled: reply,
    biliFollowNotifyEnabled: follow,
    biliInteractionPollSeconds: 300,
    biliFollowerPollSeconds: 600,
  };
  const listeners = new Set();
  return {
    ready: Promise.resolve(),
    current: () => ({ ...config }),
    getBiliCookie: () => value,
    getBiliCookieRevision: () => revision,
    subscribeBiliCookie(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setCookie(next) {
      value = next;
      revision += 1;
      for (const listener of listeners) listener();
    },
    setConfig(next) {
      config = { ...config, ...next };
    },
  };
}

function likeRaw({ id = '9007199254740994', count = 2, time = Math.floor(T / 1000) } = {}) {
  return {
    id,
    users: [{ mid: '10001', nickname: 'synthetic user' }],
    item: {
      item_id: '80001',
      type: 'reply',
      business: '评论',
      title: 'synthetic video',
      desc: 'synthetic comment',
      uri: 'https://www.bilibili.com/video/BV1synthetic',
    },
    counts: count,
    like_time: time,
  };
}

function replyRaw({ id = '710000000000000001', time = Math.floor(T / 1000) } = {}) {
  return {
    id,
    user: { mid: '10002', nickname: 'synthetic reply user' },
    item: {
      subject_id: '60001',
      root_id: '50001',
      source_id: '50001',
      type: 'reply',
      business: '视频',
      title: 'synthetic video',
      source_content: 'synthetic reply body',
      target_reply_content: 'synthetic target',
      uri: 'https://www.bilibili.com/video/BV1synthetic',
    },
    counts: 1,
    is_multi: 0,
    reply_time: time,
  };
}

function followRaw({ mid = '9007199254740995', time = Math.floor(T / 1000) } = {}) {
  return {
    mid,
    uname: `synthetic ${mid}`,
    sign: '',
    mtime: time,
  };
}

function clientFake(handlers = {}) {
  const calls = [];
  return {
    calls,
    async nav(cookie, options) {
      calls.push({ kind: 'nav', cookie, options });
      return handlers.nav
        ? handlers.nav(cookie, options)
        : { mid: UID, uname: '', serverTime: T };
    },
    async interactionLikes(cookie, options) {
      calls.push({ kind: 'like', cookie, options });
      return handlers.like
        ? handlers.like(cookie, options)
        : { items: [], cursor: null, isEnd: true, serverTime: T };
    },
    async interactionReplies(cookie, options) {
      calls.push({ kind: 'reply', cookie, options });
      return handlers.reply
        ? handlers.reply(cookie, options)
        : { items: [], cursor: null, isEnd: true, serverTime: T };
    },
    async interactionFollowers(cookie, options) {
      calls.push({ kind: 'follow', cookie, options });
      return handlers.follow
        ? handlers.follow(cookie, options)
        : {
          items: [], cursor: null, isEnd: true, serverTime: T, total: 0, page: 1, size: 50,
        };
    },
  };
}

async function harness({
  settings = settingsFake(), client = clientFake(), now = () => T,
  delivery = null, requestPolicy = null, requestScope = null,
} = {}) {
  const store = createBiliInteractionStore({
    dataDir: '/data', robotKey: 'robot-1', io: memoryIo(), now,
  });
  await store.ready;
  const service = createBiliInteractionService({
    store, client, settings, now, delivery, requestPolicy, requestScope, autoSchedule: false,
  });
  await service.ready;
  return { store, service, settings, client, delivery };
}

function accountEvents(store) {
  const state = store.current();
  return Object.values(state.accounts[UID]?.events || {});
}

function sampleEvent() {
  return {
    category: 'like',
    identity: 'queued-old',
    sourceRevision: 'queued-old-revision',
    sourceAt: Math.floor(T / 1000),
    observedAt: T,
    count: 1,
    aggregate: false,
    unavailable: false,
    actorNames: ['synthetic'],
    actorUids: ['123'],
    objectId: '1',
    type: 'like',
    business: 'comment',
    title: '',
    body: '',
    targetContent: '',
    rootContent: '',
    link: '',
    key: 'event-old',
    shortId: 'BI-ABCDEF123456',
    state: 'queued',
    createdAt: T,
    updatedAt: T,
    batchKey: '',
  };
}

test('first interaction baseline suppresses history and a newer aggregate queues once', async () => {
  let clock = T;
  let response = {
    items: [likeRaw()], cursor: null, isEnd: true, serverTime: T,
  };
  const client = clientFake({ like: async () => response });
  const { store, service } = await harness({ client, now: () => clock });
  await service.check({ manual: true });
  assert.equal(accountEvents(store).length, 0);
  assert.equal(store.current().accounts[UID].categories.like.baseline.phase, 'complete');

  clock = T + 400_000;
  response = {
    items: [likeRaw({ count: 3, time: Math.floor(T / 1000) + 10 })],
    cursor: null,
    isEnd: true,
    serverTime: clock,
  };
  await service.check({ manual: true });
  assert.equal(
    accountEvents(store).length,
    1,
    JSON.stringify(store.current().accounts[UID].categories.like),
  );
  assert.equal(accountEvents(store)[0].count, 3);

  await service.check({ manual: true });
  assert.equal(accountEvents(store).length, 1);
  assert.equal(service.status().queue.unfinished, 1);
});

test('reply and follower categories establish independent baselines', async () => {
  let clock = T;
  let replyItems = [replyRaw()];
  let followItems = [followRaw()];
  const client = clientFake({
    reply: async () => ({
      items: replyItems,
      cursor: null,
      isEnd: true,
      serverTime: clock,
    }),
    follow: async () => ({
      items: followItems,
      cursor: null,
      isEnd: true,
      serverTime: clock,
      total: followItems.length,
      page: 1,
      size: 50,
    }),
  });
  const settings = settingsFake({ like: false, reply: true, follow: true });
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  assert.equal(accountEvents(store).length, 0);

  clock = T + 400_000;
  replyItems = [replyRaw({ id: '710000000000000002', time: Math.floor(T / 1000) + 20 })];
  followItems = [
    followRaw({ mid: '9007199254740996', time: Math.floor(T / 1000) + 30 }),
    followRaw(),
  ];
  await service.check({ manual: true });
  const events = accountEvents(store);
  assert.equal(events.filter((event) => event.category === 'reply').length, 1);
  assert.equal(events.filter((event) => event.category === 'follow').length, 1);
  assert.equal(
    store.current().accounts[UID].categories.reply.baseline.phase,
    'complete',
  );
  assert.equal(
    store.current().accounts[UID].categories.follow.baseline.phase,
    'complete',
  );
});

test('credential change during a request rejects the late event', async () => {
  let clock = T;
  let release;
  let phase = 0;
  const client = clientFake({
    like: async () => {
      phase += 1;
      if (phase === 1) return { items: [likeRaw()], cursor: null, isEnd: true, serverTime: T };
      await new Promise((resolve) => { release = resolve; });
      return {
        items: [likeRaw({ count: 4, time: Math.floor(T / 1000) + 10 })],
        cursor: null,
        isEnd: true,
        serverTime: clock,
      };
    },
  });
  const settings = settingsFake();
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  clock = T + 400_000;
  const pending = service.check({ manual: true });
  while (typeof release !== 'function') {
    await new Promise((resolve) => setImmediate(resolve));
  }
  settings.setCookie('SESSDATA=rotated');
  release();
  await pending;
  assert.equal(accountEvents(store).length, 0);
  assert.equal(service.status().account.loggedIn, true);
});

test('a repeated cursor is a visible gap and never advances the stored cursor', async () => {
  let clock = T;
  let phase = 0;
  const cursor = { id: '100', time: Math.floor(T / 1000) };
  const client = clientFake({
    like: async () => {
      phase += 1;
      if (phase === 1) return { items: [likeRaw()], cursor, isEnd: false, serverTime: T };
      return {
        items: [likeRaw({ count: 3, time: Math.floor(T / 1000) + 10 })],
        cursor,
        isEnd: false,
        serverTime: clock,
      };
    },
  });
  const { store, service } = await harness({ client, now: () => clock });
  await service.check({ manual: true });
  clock = T + 400_000;
  await service.check({ manual: false });
  const firstCursor = store.current().accounts[UID].categories.like.scanCursor;
  clock = T + 800_000;
  await service.check({ manual: false });
  const category = store.current().accounts[UID].categories.like;
  assert.deepEqual(category.scanCursor, firstCursor);
  assert.equal(category.coverage.gap, true);
  assert.equal(category.reasonCode, 'BI_CURSOR_STALL');
  assert.equal(service.status().state, 'watching_limited');
});

test('an ambiguous cursor response leaves baseline incomplete without advancing due time twice', async () => {
  const client = clientFake({
    like: async () => ({
      items: [likeRaw()], cursor: null, isEnd: false, serverTime: null,
    }),
  });
  const { store, service } = await harness({ client });
  await service.check({ manual: true });
  const category = store.current().accounts[UID].categories.like;
  assert.equal(category.baseline.phase, 'complete');
  assert.equal(category.baseline.limited, true);
  assert.equal(category.coverage.limited, true);
  assert.equal(service.status().categories.like.state, 'limited');
});

test('initialization uses the navigation boundary and catches events after it', async () => {
  const client = clientFake({
    like: async () => ({
      items: [likeRaw({ time: Math.floor(T / 1000) + 5 })],
      cursor: null,
      isEnd: true,
      serverTime: T + 30_000,
    }),
  });
  const { store, service } = await harness({ client });
  await service.check({ manual: true });
  const events = accountEvents(store);
  assert.equal(events.length, 1);
  assert.equal(events[0].sourceAt, Math.floor(T / 1000) + 5);
  assert.equal(store.current().accounts[UID].categories.like.baseline.boundary, Math.floor(T / 1000) * 1000);
});

test('a different item in the boundary second is found after baseline without regressing time', async () => {
  let first = true;
  const sameTime = Math.floor(T / 1000);
  const client = clientFake({
    like: async () => ({
      items: first
        ? [likeRaw({ id: '9007199254740001', time: sameTime })]
        : [
          likeRaw({ id: '9007199254740001', time: sameTime }),
          likeRaw({ id: '9007199254740002', time: sameTime }),
        ],
      cursor: null,
      isEnd: true,
      serverTime: T,
    }),
  });
  const { store, service } = await harness({ client });
  await service.check({ manual: true });
  first = false;
  await service.check({ manual: true });
  const category = store.current().accounts[UID].categories.like;
  assert.equal(
    category.committedBoundary,
    Math.floor(T / 1000) * 1000,
    JSON.stringify(category),
  );
  assert.equal(category.coverage.limited, true);
  assert.equal(category.coverage.reason, 'BI_AMBIGUOUS_TIME');
  assert.equal(accountEvents(store).length, 1);
  assert.equal(accountEvents(store)[0].identity, '9007199254740002');
});

test('multipage like scan keeps its fixed floor and only advances after the final page', async () => {
  let clock = T;
  let phase = 1;
  const firstCursor = { id: '100', time: Math.floor(T / 1000) + 10 };
  const client = clientFake({
    nav: async () => ({ mid: UID, uname: '', serverTime: clock }),
    like: async (_cookie, options) => {
      if (phase === 1) {
        phase += 1;
        return { items: [], cursor: null, isEnd: true, serverTime: clock };
      }
      if (phase === 2) {
        phase += 1;
        return {
          items: [likeRaw({ id: '9007199254740010', time: Math.floor(T / 1000) + 10 })],
          cursor: firstCursor,
          isEnd: false,
          serverTime: clock,
        };
      }
      assert.deepEqual(options.cursor, firstCursor);
      phase += 1;
      return {
        items: [likeRaw({ id: '9007199254740011', time: Math.floor(T / 1000) + 5 })],
        cursor: null,
        isEnd: true,
        serverTime: clock,
      };
    },
  });
  const { store, service } = await harness({ client, now: () => clock });
  await service.check({ manual: true });
  const initialBoundary = Math.floor(T / 1000) * 1000;
  clock = T + 400_000;
  await service.check({ manual: true });
  let category = store.current().accounts[UID].categories.like;
  assert.equal(category.committedBoundary, initialBoundary);
  assert.equal(category.scanInProgress, true);
  assert.equal(accountEvents(store).length, 1);
  await service.check({ manual: true });
  category = store.current().accounts[UID].categories.like;
  assert.equal(accountEvents(store).length, 2);
  assert.equal(category.scanInProgress, false);
  assert.ok(category.committedBoundary >= clock);
});

test('follow pagination cannot stop at an old UID or queue historical and unknown-time relations', async () => {
  let clock = T;
  let phase = 1;
  const followItems = [
    followRaw({ mid: '200', time: Math.floor(T / 1000) }),
    followRaw({ mid: '201', time: Math.floor(T / 1000) + 20 }),
  ];
  const client = clientFake({
    nav: async () => ({ mid: UID, uname: '', serverTime: clock }),
    follow: async (_cookie, options) => {
      if (phase === 1) {
        phase += 1;
        return {
          items: [followItems[0]], cursor: null, isEnd: true,
          serverTime: clock, total: 1, page: 1, size: 50,
        };
      }
      if (phase === 2) {
        phase += 1;
        assert.equal(options.page, 1);
        return {
          items: [
            followRaw({ mid: '9007199254740201', time: Math.floor(T / 1000) - 10 }),
            followRaw({ mid: '9007199254740202', time: null }),
            followItems[0],
            followItems[1],
          ],
          cursor: null, isEnd: false, serverTime: clock, total: 100, page: 1, size: 50,
        };
      }
      assert.equal(options.page, 2);
      phase += 1;
      return {
        items: [followRaw({ mid: '9007199254740203', time: Math.floor(T / 1000) + 30 })],
        cursor: null, isEnd: true, serverTime: clock, total: 100, page: 2, size: 50,
      };
    },
  });
  const settings = settingsFake({ like: false, reply: false, follow: true });
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  clock = T + 400_000;
  await service.check({ manual: true });
  let category = store.current().accounts[UID].categories.follow;
  assert.equal(category.scanInProgress, true);
  assert.equal(category.coverage.limited, true);
  assert.equal(category.coverage.reason, 'BI_AMBIGUOUS_TIME');
  assert.deepEqual(accountEvents(store).map((event) => event.identity), ['201']);
  await service.check({ manual: true });
  category = store.current().accounts[UID].categories.follow;
  assert.equal(category.scanInProgress, false);
  assert.equal(category.coverage.limited, true);
  assert.deepEqual(
    accountEvents(store).map((event) => event.identity).sort(),
    ['201', '9007199254740203'],
  );
});

test('an empty follower page with remaining relationships is a recoverable gap', async () => {
  let clock = T;
  let phase = 1;
  const pages = [];
  const client = clientFake({
    nav: async () => ({ mid: UID, uname: '', serverTime: clock }),
    follow: async (_cookie, options) => {
      pages.push(options.page);
      if (phase === 1) {
        phase += 1;
        return {
          items: [], cursor: null, isEnd: true,
          serverTime: clock, total: 0, page: 1, size: 50,
        };
      }
      return {
        items: [], cursor: null, isEnd: false,
        serverTime: clock, total: 10, page: 1, size: 50,
      };
    },
  });
  const settings = settingsFake({ like: false, reply: false, follow: true });
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  clock = T + 400_000;
  await service.check({ manual: true });
  const category = store.current().accounts[UID].categories.follow;
  assert.equal(category.scanInProgress, false);
  assert.equal(category.coverage.gap, true);
  assert.equal(category.coverage.reason, 'BI_CURSOR_STALL');
  assert.deepEqual(category.scanCursor, { page: 1, size: 50 });
  await service.check({ manual: true });
  assert.deepEqual(pages, [1, 1, 1]);
});

test('navigation verification is cached by credential and a global failure prevents a manual bypass', async () => {
  let navCalls = 0;
  let fail = false;
  const client = clientFake({
    nav: async () => {
      navCalls += 1;
      if (fail) throw Object.assign(new Error('limited'), {
        code: 'BILI_RATE_LIMIT', retryAfterMs: 120_000,
      });
      return { mid: UID, uname: '', serverTime: T };
    },
  });
  const { service } = await harness({ client });
  await service.check({ manual: true });
  await service.check({ manual: true });
  assert.equal(navCalls, 1);
  fail = true;
  const settings = service.status();
  assert.equal(settings.account.verified, true);

  let clock = T;
  const failing = clientFake({
    nav: async () => { throw Object.assign(new Error('limited'), {
      code: 'BILI_RATE_LIMIT', retryAfterMs: 120_000,
    }); },
  });
  const failingHarness = await harness({ client: failing, now: () => clock });
  await failingHarness.service.check({ manual: true });
  const nextRetryAt = failingHarness.service.status().nextRetryAt;
  assert.equal(nextRetryAt, T + 120_000);
  await failingHarness.service.check({ manual: true });
  assert.equal(failing.calls.filter((call) => call.kind === 'nav').length, 1);
});

test('category-local failure does not block delivery, while authentication failure does', async () => {
  const deliveries = [];
  const delivery = {
    async pump(options) { deliveries.push(options); return { attempted: 0, sent: 0 }; },
  };
  const replySettings = settingsFake({ like: true, reply: true, follow: false });
  const responseClient = clientFake({
    like: async () => { throw Object.assign(new Error('bad response'), { code: 'BILI_RESPONSE' }); },
  });
  const local = await harness({ settings: replySettings, client: responseClient, delivery });
  await local.service.check({ manual: true });
  assert.equal(deliveries.length, 1);
  assert.equal(local.service.status().account.verified, true);

  const authSettings = settingsFake({ like: true, reply: true, follow: false });
  const authClient = clientFake({
    like: async () => { throw Object.assign(new Error('auth'), { code: 'BILI_AUTH' }); },
  });
  const auth = await harness({ settings: authSettings, client: authClient, delivery });
  await auth.service.check({ manual: true });
  assert.equal(deliveries.length, 1);
  assert.equal(auth.service.status().account.verified, false);
});

test('shared request-policy cooldown blocks manual checks without sending navigation', async () => {
  let clock = T;
  const client = clientFake();
  const requestPolicy = {
    async status() {
      return {
        paused: true,
        pauseReason: 'rate_limit',
        cooldownReason: 'rate_limit',
        nextAllowedAt: T + 300_000,
      };
    },
  };
  const requestScope = async () => ({
    providerId: 'bilibili',
    accountKey: 'bilibili:uid:123',
    credentialVersion: 'synthetic',
  });
  const { service } = await harness({
    client,
    now: () => clock,
    requestPolicy,
    requestScope,
  });
  await service.check({ manual: true });
  assert.equal(client.calls.filter((call) => call.kind === 'nav').length, 0);
  assert.equal(service.status().nextRetryAt, T + 300_000);
  clock = T + 1_000;
  await service.check({ manual: true });
  assert.equal(client.calls.filter((call) => call.kind === 'nav').length, 0);
});

test('config changes persist disabled categories and reopening starts a fresh baseline', async () => {
  let clock = T;
  let calls = 0;
  const client = clientFake({
    nav: async () => ({ mid: UID, uname: '', serverTime: clock }),
    like: async () => {
      calls += 1;
      return {
        items: calls === 1 ? [] : [likeRaw({ id: '9007199254740301', time: Math.floor(T / 1000) + 1 })],
        cursor: null,
        isEnd: true,
        serverTime: clock,
      };
    },
  });
  const settings = settingsFake();
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  settings.setConfig({ biliLikeNotifyEnabled: false });
  await service.configChanged();
  assert.equal(store.current().accounts[UID].categories.like.enabled, false);
  assert.equal(service.status().state, 'disabled');
  await service.check({ manual: true });
  assert.equal(calls, 1);

  clock = T + 400_000;
  settings.setConfig({ biliLikeNotifyEnabled: true });
  await service.configChanged();
  let category = store.current().accounts[UID].categories.like;
  assert.equal(category.enabled, true);
  assert.equal(category.baseline.phase, 'pending');
  await service.check({ manual: true });
  category = store.current().accounts[UID].categories.like;
  assert.equal(category.baseline.phase, 'complete', JSON.stringify(category));
  assert.equal(accountEvents(store).length, 0);
});

test('verifyAccount switches the visible account without fetching lists and preserves old queues', async () => {
  let clock = T;
  let navUid = '300';
  let likeCalls = 0;
  const client = clientFake({
    nav: async () => ({ mid: navUid, uname: '', serverTime: clock }),
    like: async () => {
      likeCalls += 1;
      return { items: [], cursor: null, isEnd: true, serverTime: clock };
    },
  });
  const settings = settingsFake({ like: false, reply: false, follow: false });
  const { store, service } = await harness({ settings, client, now: () => clock });
  await store.transaction((draft) => {
    draft.currentUid = '999';
    draft.accounts['999'] = createInteractionAccount('old-epoch');
    const event = sampleEvent();
    event.category = 'like';
    event.identity = 'queued-old';
    event.key = 'event-old';
    draft.accounts['999'].events[event.key] = event;
  });
  await service.verifyAccount();
  assert.equal(store.current().currentUid, '300');
  assert.equal(service.status().account.verified, true);
  assert.equal(likeCalls, 0);
  assert.ok(store.current().accounts['999'].events['event-old']);
  navUid = '301';
  settings.setCookie('SESSDATA=synthetic-next');
  await service.verifyAccount();
  assert.equal(store.current().currentUid, '301');
  assert.ok(store.current().accounts['999'].events['event-old']);
  assert.equal(likeCalls, 0);
});

test('credential revision is part of verified status and same-account re-login keeps its epoch', async () => {
  let clock = T;
  const client = clientFake({ nav: async () => ({ mid: UID, uname: '', serverTime: clock }) });
  const settings = settingsFake();
  const { store, service } = await harness({ settings, client, now: () => clock });
  await service.check({ manual: true });
  const epoch = store.current().accounts[UID].accountEpoch;
  assert.equal(service.status().account.verified, true);
  settings.setCookie('SESSDATA=synthetic-rotated');
  assert.equal(service.status().account.verified, false);
  assert.equal(service.status().state, 'paused');
  clock = T + 1;
  await service.check({ manual: true });
  assert.equal(store.current().accounts[UID].accountEpoch, epoch);
  assert.equal(service.status().account.verified, true);
});

test('an event created while the initial list request is in flight uses its pre-request boundary', async () => {
  let clock = T;
  const client = clientFake({
    like: async () => {
      clock += 10_000;
      return {
        items: [likeRaw({ time: Math.floor(T / 1000) + 5 })],
        isEnd: true, cursor: null, serverTime: clock,
      };
    },
  });
  const { service, store } = await harness({ client, now: () => clock });
  await service.check();
  assert.equal(store.current().accounts[UID].categories.like.baseline.boundary, T);
  assert.equal(accountEvents(store).length, 1);
});

test('missing trusted initial time can recover when a later navigation supplies time', async () => {
  let clock = T;
  let trusted = false;
  let items = [likeRaw({ id: '101', time: Math.floor(T / 1000) - 10 })];
  const client = clientFake({
    nav: async () => ({ mid: UID, serverTime: trusted ? clock : null }),
    like: async () => ({ items, isEnd: true, cursor: null, serverTime: null }),
  });
  const { service, store } = await harness({ client, now: () => clock });
  await service.check();
  assert.equal(store.current().accounts[UID].categories.like.baseline.boundary, null);
  clock += 100_000;
  trusted = true;
  await service.check();
  assert.equal(store.current().accounts[UID].categories.like.baseline.boundary, clock);
  items = [likeRaw({ id: '102', time: Math.floor(clock / 1000) + 5 })];
  await service.check();
  assert.equal(accountEvents(store).length, 1);
  assert.equal(accountEvents(store)[0].identity, '102');
});

test('known aggregate count growth below the scan floor is discovered, while re-enable absorbs downtime growth', async () => {
  let clock = T;
  let count = 1;
  const client = clientFake({
    nav: async () => ({ mid: UID, serverTime: clock }),
    like: async () => ({
      items: [likeRaw({ count, time: Math.floor(T / 1000) - 10 })],
      isEnd: true, cursor: null, serverTime: clock,
    }),
  });
  const { service, settings, store } = await harness({ client, now: () => clock });
  await service.check();
  clock += 10_000;
  await service.check();
  count = 2;
  await service.check();
  assert.equal(accountEvents(store).length, 1);
  assert.equal(accountEvents(store)[0].count, 2);
  settings.setConfig({ biliLikeNotifyEnabled: false });
  await service.configChanged();
  count = 3;
  clock += 100_000;
  settings.setConfig({ biliLikeNotifyEnabled: true });
  await service.configChanged();
  await service.check();
  await service.check();
  assert.equal(accountEvents(store).length, 1);
  assert.equal(accountEvents(store)[0].count, 2, 'already queued content remains intact');
});

for (const category of ['like', 'follow']) {
  test(`${category} long pagination probes the head without losing its next page or fixed bounds`, async () => {
    let clock = T;
    let calls = 0;
    const requested = [];
    const handler = async (cookie, options) => {
      calls += 1;
      const page = category === 'follow' ? options.page : Number(options.cursor?.id || 1);
      requested.push(page);
      if (calls === 1) return { items: [], isEnd: true, cursor: null, total: 0 };
      const head = calls === 6;
      const time = Math.floor(T / 1000) + (head ? 150 : 20 + page);
      const item = category === 'follow'
        ? followRaw({ mid: head ? '999' : String(200 + page), time })
        : likeRaw({ id: head ? '999' : String(200 + page), time });
      return {
        items: [item], total: 300,
        cursor: category === 'follow' ? { page: page + 1, size: 50 } : { id: String(page + 1), time },
        isEnd: head || page === 6,
      };
    };
    const client = clientFake({
      nav: async () => ({ mid: UID, serverTime: clock }),
      [category]: handler,
    });
    const settings = settingsFake({ like: category === 'like', follow: category === 'follow' });
    const { service, store } = await harness({ client, settings, now: () => clock });
    await service.check();
    clock += 100_000;
    for (let turn = 0; turn < 4; turn += 1) await service.check();
    const before = store.current().accounts[UID].categories[category];
    assert.equal(before.scanFloor, T);
    assert.equal(before.scanUpper, T + 100_000);
    await service.check();
    const after = store.current().accounts[UID].categories[category];
    assert.deepEqual(after.scanCursor, before.scanCursor);
    assert.equal(after.scanFloor, before.scanFloor);
    assert.equal(after.scanUpper, before.scanUpper);
    assert.equal(after.scanInProgress, true, 'a head response cannot complete the ongoing scan');
    assert.ok(accountEvents(store).some((event) => event.identity === '999'));
    await service.check();
    await service.check();
    assert.deepEqual(requested, [1, 1, 2, 3, 4, 1, 5, 6]);
    assert.equal(store.current().accounts[UID].categories[category].scanInProgress, false);
    assert.equal(store.current().accounts[UID].categories[category].committedBoundary, T + 100_000);
  });
}

test('short follower coverage retries the same page until the reported gap is resolved', async () => {
  let clock = T;
  let calls = 0;
  const pages = [];
  const client = clientFake({
    nav: async () => ({ mid: UID, serverTime: clock }),
    follow: async (cookie, options) => {
      calls += 1;
      pages.push(options.page);
      if (calls === 1) return { items: [], isEnd: true, total: 0 };
      return {
        items: [followRaw({ mid: '101', time: Math.floor(T / 1000) + 5 })],
        total: 5, isEnd: calls >= 3, ...(calls === 2 ? { limited: true, gap: true } : {}),
      };
    },
  });
  const { service, store } = await harness({
    client, settings: settingsFake({ like: false, follow: true }), now: () => clock,
  });
  await service.check();
  clock += 10_000;
  await service.check();
  assert.equal(store.current().accounts[UID].categories.follow.coverage.gap, true);
  await service.check();
  assert.deepEqual(pages, [1, 1, 1]);
  assert.equal(store.current().accounts[UID].categories.follow.coverage.gap, false);
  assert.equal(accountEvents(store).length, 1);
});

test('authentication failure revokes cached navigation before the retry window ends', async () => {
  let clock = T;
  let navCalls = 0;
  const client = clientFake({
    nav: async () => {
      navCalls += 1;
      if (navCalls > 1) throw Object.assign(new Error('synthetic auth'), { code: 'BILI_AUTH' });
      return { mid: UID, serverTime: T };
    },
    like: async () => { throw Object.assign(new Error('synthetic auth'), { code: 'BILI_AUTH' }); },
  });
  const { service } = await harness({ client, now: () => clock });
  await service.check();
  assert.equal(service.status().account.verified, false);
  assert.equal(service.status().categories.like.state, 'paused');
  clock += 60_000;
  await service.check();
  assert.equal(navCalls, 2, 'old cached navigation cannot restore verification');
  assert.equal(service.status().account.verified, false);
});

test('concurrent explicit verification is shared and list scans wait for it', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let navCalls = 0;
  const client = clientFake({
    nav: async () => { navCalls += 1; await gate; return { mid: UID, serverTime: T }; },
  });
  const { service } = await harness({ client });
  const first = service.verifyAccount();
  assert.equal(service.verifyAccount(), first);
  const scan = service.check();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(navCalls, 1);
  assert.equal(client.calls.filter((call) => call.kind === 'like').length, 0);
  release();
  await Promise.all([first, scan]);
  assert.equal(navCalls, 1);
  assert.equal(client.calls.filter((call) => call.kind === 'like').length, 1);
});

test('a delayed old configuration cannot overwrite a later re-enable', async () => {
  const io = memoryIo();
  let release;
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const original = io.writeFile;
  let hold = false;
  io.writeFile = async (...args) => {
    if (hold) { hold = false; entered(); await gate; }
    return original(...args);
  };
  const settings = settingsFake();
  const store = createBiliInteractionStore({ dataDir: '/data', robotKey: 'robot-1', io, now: () => T });
  await store.ready;
  const service = createBiliInteractionService({
    store, client: clientFake(), settings, now: () => T, autoSchedule: false,
  });
  await service.ready;
  await service.check();
  hold = true;
  settings.setConfig({ biliLikeNotifyEnabled: false });
  const old = service.configChanged();
  await enteredPromise;
  settings.setConfig({ biliLikeNotifyEnabled: true });
  const latest = service.configChanged();
  release();
  await Promise.all([old, latest]);
  const category = store.current().accounts[UID].categories.like;
  assert.equal(category.enabled, true);
  assert.equal(category.baseline.phase, 'pending');
  assert.notEqual(service.status().reasonCode, 'BI_WRITE_FAILED');
});

test('manual verification respects an indefinite shared authentication hold', async () => {
  const client = clientFake();
  const { service } = await harness({
    client,
    requestPolicy: { async status() { return { paused: true, pauseReason: 'auth', nextAllowedAt: null }; } },
    requestScope: () => ({ providerId: 'bilibili', accountKey: 'synthetic', credentialVersion: 'synthetic' }),
  });
  await service.verifyAccount();
  assert.equal(client.calls.length, 0);
  assert.equal(service.status().reasonCode, 'BI_AUTH');
});

test('a persisted recovery workflow spans navigation, interrupted pagination and completion after restart', async () => {
  let clock = T;
  let baseline = true;
  let failPage = true;
  let recoveryWorkflow = '';
  const requests = [];
  const successes = [];
  const requestPolicy = {
    async status() { return { paused: false, nextAllowedAt: null }; },
    async recordSyncSuccess(scope) {
      successes.push(scope.workflowId);
      if (!baseline) assert.equal(scope.workflowId, recoveryWorkflow);
      return { recorded: true };
    },
  };
  const requestScope = () => ({
    providerId: 'bilibili', accountKey: 'synthetic', credentialVersion: 'synthetic',
  });
  const enforce = (options) => {
    if (!baseline) {
      recoveryWorkflow ||= options.workflowId;
      assert.equal(options.workflowId, recoveryWorkflow, 'recovery admits one workflow only');
      requests.push(options.workflowId);
    }
  };
  const client = clientFake({
    nav: async (cookie, options) => { enforce(options); return { mid: UID, serverTime: clock }; },
    like: async (cookie, options) => {
      enforce(options);
      if (baseline) return { items: [], isEnd: true, cursor: null };
      if (options.cursor && failPage) {
        failPage = false;
        throw Object.assign(new Error('synthetic outage'), { code: 'BILI_NETWORK' });
      }
      return {
        items: [likeRaw({ id: options.cursor ? '202' : '201', time: Math.floor(T / 1000) + 5 })],
        isEnd: Boolean(options.cursor), cursor: options.cursor ? null : { id: '2', time: 1 },
      };
    },
  });
  const { service, store, settings } = await harness({ client, now: () => clock, requestPolicy, requestScope });
  await service.check();
  assert.equal(successes.length, 1);
  baseline = false;
  clock += 100_000;
  await service.check();
  await service.check();
  assert.equal(successes.length, 1, 'a partial/failed scan cannot clear recovery');
  service.deactivate();
  await service.flush();
  const resumed = createBiliInteractionService({
    store, settings, client, now: () => clock, requestPolicy, requestScope, autoSchedule: false,
  });
  await resumed.ready;
  await resumed.check();
  assert.equal(successes.length, 2);
  assert.ok(requests.length >= 4);
  assert.equal(new Set(requests).size, 1);
  assert.equal(accountEvents(store).length, 2);
});

test('policy success waits until each enabled category has completed a visible scan', async () => {
  let failFollow = true;
  let recorded = 0;
  const client = clientFake({
    follow: async () => {
      if (failFollow) throw Object.assign(new Error('synthetic'), { code: 'BILI_RESPONSE' });
      return { items: [], isEnd: true, total: 0 };
    },
  });
  const { service } = await harness({
    client, settings: settingsFake({ like: true, follow: true }),
    requestPolicy: {
      async status() { return { paused: false, nextAllowedAt: null }; },
      async recordSyncSuccess() { recorded += 1; return { recorded: true }; },
    },
    requestScope: () => ({ providerId: 'bilibili', accountKey: 'synthetic', credentialVersion: 'synthetic' }),
  });
  await service.check();
  assert.equal(recorded, 0);
  failFollow = false;
  await service.check();
  assert.equal(recorded, 1);
});

test('risk, API rejection and local request budget retain distinct safe status codes', async () => {
  for (const [code, expected] of [
    ['BILI_RISK', 'BI_RISK'], ['BILI_API', 'BI_API'],
    ['REQUEST_BUDGET', 'BI_BUDGET'], ['BILI_RATE_LIMIT', 'BI_RATE_LIMIT'],
  ]) {
    const { service } = await harness({
      client: clientFake({ like: async () => { throw Object.assign(new Error('synthetic'), { code }); } }),
    });
    await service.check();
    assert.equal(service.status().reasonCode, expected);
    assert.equal(service.status().categories.like.reasonCode, expected);
  }
});
