import test from 'node:test';
import assert from 'node:assert/strict';
import { createBiliClient } from '../bili-client.js';

const COOKIE = 'SESSDATA=fixture-only';
const SERVER_DATE = 'Tue, 02 Dec 2026 12:34:56 GMT';
const ACCOUNT_UID = '425503913';
const LIKE_ID = '9007199254740993';

function jsonResponse(value, { status = 200 } = {}) {
  const headers = new Headers({
    'content-type': 'application/json',
    date: SERVER_DATE,
  });
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), { status, headers });
}

function likeItem(overrides = {}) {
  return {
    id: LIKE_ID,
    users: [{ mid: '10001', nickname: '用户甲' }],
    item: {
      item_id: '80001',
      pid: '70001',
      type: 'reply',
      business: '评论',
      title: '讨论中的视频',
      desc: '一条评论',
      uri: 'https://www.bilibili.com/video/BV1test',
    },
    counts: 3,
    like_time: 1_800_000_003,
    ...overrides,
  };
}

function replyItem(overrides = {}) {
  return {
    id: '710000000000000001',
    user: { mid: '10002', nickname: '用户乙' },
    item: {
      subject_id: '60001',
      root_id: '50001',
      source_id: '50001',
      type: 'reply',
      business: '视频',
      title: '一条测试视频',
      source_content: '这是对方本次发言',
      target_reply_content: '被回复的片段',
      root_reply_content: '根评论片段',
      uri: 'https://www.bilibili.com/video/BV1test',
    },
    counts: 2,
    is_multi: 1,
    reply_time: 1_800_000_004,
    ...overrides,
  };
}

function policySpy(calls) {
  return {
    async run(meta, task) {
      calls.push({ kind: 'policy', ...meta });
      return task();
    },
  };
}

const requestScope = ({ cookie, kind, requestKey }) => ({
  providerId: 'bilibili',
  accountKey: cookie.includes('fixture-only') ? ACCOUNT_UID : 'other',
  credentialVersion: 7,
  workflowId: `fixture:${kind}:${requestKey}`,
});

test('like pages use the fixed endpoint, merge duplicate variants, and remain data requests', async () => {
  const calls = [];
  const requested = [];
  const client = createBiliClient({
    requestPolicy: policySpy(calls),
    requestScope,
    fetchImpl: async (url, options) => {
      requested.push({ url: new URL(url), options });
      return jsonResponse({
        code: 0,
        data: {
          latest: {
            items: [likeItem(), {
              ...likeItem({ id: '9007199254740994', counts: 1, like_time: 1_800_000_001 }),
            }],
          },
          total: {
            items: [
              likeItem({ users: [{ mid: '10003', nickname: '用户丙' }], counts: 2, like_time: 1_800_000_002 }),
            ],
            cursor: { id: '9007199254740994', time: 1_800_000_001, is_end: 0 },
          },
        },
      });
    },
  });

  const page = await client.interactionLikes(COOKIE, {
    cursor: { id: '9007199254740992', time: 1_800_000_000 },
    workflowId: 'likes-page-2',
    expiresAt: Date.now() + 60_000,
  });
  assert.equal(page.items.length, 2);
  assert.equal(page.items.find((item) => item.id === LIKE_ID).counts, 3);
  assert.deepEqual(page.cursor, { id: '9007199254740994', time: 1_800_000_001 });
  assert.equal(page.isEnd, false);
  assert.equal(page.serverTime, Date.parse(SERVER_DATE));

  const url = requested[0].url;
  assert.equal(url.href.split('?')[0], 'https://api.bilibili.com/x/msgfeed/like');
  assert.equal(url.searchParams.get('id'), '9007199254740992');
  assert.equal(url.searchParams.get('like_time'), '1800000000');
  assert.equal(url.searchParams.get('mobi_app'), 'web');
  assert.equal(requested[0].options.method, 'GET');
  assert.equal(requested[0].options.headers.referer, 'https://message.bilibili.com/');
  assert.equal(calls[0].kind, 'data');
  assert.equal(calls[0].providerId, 'bilibili');
  assert.equal(calls[0].workflowId, 'likes-page-2');
});

test('reply pages keep a separate time cursor and merge trustworthy duplicate revisions', async () => {
  const requested = [];
  const client = createBiliClient({
    fetchImpl: async (url) => {
      requested.push(new URL(url));
      return jsonResponse({
        code: 0,
        data: {
          items: [
            replyItem(),
            replyItem({ counts: 1, reply_time: 1_800_000_002 }),
          ],
          cursor: { id: '710000000000000001', time: 1_800_000_004, is_end: true },
        },
      });
    },
  });
  const page = await client.interactionReplies(COOKIE, {
    cursor: { id: '710000000000000000', time: 1_800_000_000 },
  });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].counts, 2);
  assert.equal(page.isEnd, true);
  assert.deepEqual(page.cursor, { id: '710000000000000001', time: 1_800_000_004 });
  assert.equal(requested[0].pathname, '/x/msgfeed/reply');
  assert.equal(requested[0].searchParams.get('id'), '710000000000000000');
  assert.equal(requested[0].searchParams.get('reply_time'), '1800000000');
});

test('follower pages are restricted to the verified account UID and the documented page size', async () => {
  const requested = [];
  const client = createBiliClient({
    fetchImpl: async (url) => {
      requested.push({ url: new URL(url) });
      return jsonResponse({
        code: 0,
        data: {
          total: 51,
          list: Array.from({ length: 50 }, (_, index) => ({
            mid: String(20_000 + index),
            uname: `粉丝${index}`,
            mtime: 1_800_000_000 + index,
          })),
        },
      });
    },
  });
  const page = await client.interactionFollowers(COOKIE, { accountUid: ACCOUNT_UID, page: 1, size: 50 });
  assert.equal(page.page, 1);
  assert.equal(page.size, 50);
  assert.equal(page.total, 51);
  assert.equal(page.isEnd, false);
  assert.equal(requested[0].url.pathname, '/x/relation/followers');
  assert.equal(requested[0].url.searchParams.get('vmid'), ACCOUNT_UID);
  assert.equal(requested[0].url.searchParams.get('pn'), '1');
  assert.equal(requested[0].url.searchParams.get('ps'), '50');
  assert.equal(requested[0].url.searchParams.get('order'), 'desc');

  await assert.rejects(
    client.interactionFollowers(COOKIE, { accountUid: ACCOUNT_UID, size: 51 }),
    { code: 'BILI_RESPONSE' },
  );
  await assert.rejects(client.interactionFollowers(COOKIE, { accountUid: '0' }), { code: 'BILI_RESPONSE' });
});

test('interaction pages reject ambiguous cursors, malformed buckets, and non-data policy routing', async () => {
  for (const body of [
    {
      code: 0,
      data: {
        latest: { items: [] },
        total: { items: [], cursor: { id: '1', time: '1.5', is_end: false } },
      },
    },
  ]) {
    const client = createBiliClient({ fetchImpl: async () => jsonResponse(body) });
    await assert.rejects(client.interactionLikes(COOKIE), { code: 'BILI_RESPONSE' });
  }

  const calls = [];
  const client = createBiliClient({
    requestPolicy: policySpy(calls),
    requestScope,
    fetchImpl: async () => jsonResponse({
      code: 0,
      data: { items: [], cursor: { id: '1', time: 1, is_end: true } },
    }),
  });
  await client.interactionReplies(COOKIE);
  assert.equal(calls[0].kind, 'data');
  assert.equal(calls[0].requestKey.startsWith('/x/msgfeed/reply?'), true);
});

test('interaction pages accept only structurally justified empty buckets', async () => {
  const pages = [
    {
      call: (client) => client.interactionLikes(COOKIE),
      body: {
        code: 0,
        data: {
          total: {
            items: null,
            cursor: { id: '9007199254740994', time: 1_800_000_001, is_end: 1 },
          },
        },
      },
      expected: { items: [], cursor: { id: '9007199254740994', time: 1_800_000_001 }, isEnd: true },
    },
    {
      call: (client) => client.interactionLikes(COOKIE),
      body: {
        code: 0,
        data: {
          latest: null,
          total: {
            items: [likeItem()],
            cursor: { id: LIKE_ID, time: 1_800_000_003, is_end: 0 },
          },
        },
      },
      expected: { itemCount: 1, isEnd: false },
    },
    {
      call: (client) => client.interactionReplies(COOKIE),
      body: {
        code: 0,
        data: {
          items: null,
          cursor: { id: '710000000000000001', time: 1_800_000_004, is_end: true },
        },
      },
      expected: { items: [], cursor: { id: '710000000000000001', time: 1_800_000_004 }, isEnd: true },
    },
    {
      call: (client) => client.interactionFollowers(COOKIE, {
        accountUid: ACCOUNT_UID, page: 1, size: 50,
      }),
      body: { code: 0, data: { total: 0, list: null } },
      expected: { items: [], total: 0, isEnd: true },
    },
  ];

  for (const page of pages) {
    const client = createBiliClient({ fetchImpl: async () => jsonResponse(page.body) });
    const result = await page.call(client);
    if (page.expected.itemCount !== undefined) {
      assert.equal(result.items.length, page.expected.itemCount);
    } else {
      assert.deepEqual(result.items, page.expected.items);
    }
    if (page.expected.cursor !== undefined) assert.deepEqual(result.cursor, page.expected.cursor);
    if (page.expected.total !== undefined) assert.equal(result.total, page.expected.total);
    assert.equal(result.isEnd, page.expected.isEnd);
  }

  for (const [call, body] of [
    [
      (client) => client.interactionLikes(COOKIE),
      {
        code: 0,
        data: {
          total: {
            items: null,
            cursor: { id: '1', time: 1, is_end: 0 },
          },
        },
      },
    ],
    [
      (client) => client.interactionReplies(COOKIE),
      {
        code: 0,
        data: {
          items: null,
          cursor: { id: '1', time: 1, is_end: false },
        },
      },
    ],
    [
      (client) => client.interactionLikes(COOKIE),
      { code: 0, data: { total: { items: null, cursor: null } } },
    ],
    [
      (client) => client.interactionReplies(COOKIE),
      { code: 0, data: { items: null, cursor: null } },
    ],
    [
      (client) => client.interactionFollowers(COOKIE, { accountUid: ACCOUNT_UID }),
      { code: 0, data: { total: 1, list: null } },
    ],
  ]) {
    const client = createBiliClient({ fetchImpl: async () => jsonResponse(body) });
    await assert.rejects(call(client), { code: 'BILI_RESPONSE' });
  }

  const likes = createBiliClient({
    fetchImpl: async () => jsonResponse({
      code: 0,
      data: {
        latest: null,
        total: {
          items: [],
          cursor: { id: '2', time: 2, is_end: 0 },
        },
      },
    }),
  });
  const emptyLikes = await likes.interactionLikes(COOKIE);
  assert.deepEqual(emptyLikes.items, []);
  assert.equal(emptyLikes.isEnd, false);

  const replies = createBiliClient({
    fetchImpl: async () => jsonResponse({
      code: 0,
      data: {
        items: [],
        cursor: { id: '2', time: 2, is_end: 0 },
      },
    }),
  });
  const emptyReplies = await replies.interactionReplies(COOKIE);
  assert.deepEqual(emptyReplies.items, []);
  assert.equal(emptyReplies.isEnd, false);
});

test('a short follower page below the advertised total cannot silently end coverage', async () => {
  const client = createBiliClient({
    fetchImpl: async () => jsonResponse({ code: 0, data: { list: [], total: 5 } }),
  });
  const page = await client.interactionFollowers(COOKIE, { accountUid: ACCOUNT_UID });
  assert.equal(page.isEnd, false);
  assert.equal(page.limited, true);
  assert.equal(page.gap, true);
});
