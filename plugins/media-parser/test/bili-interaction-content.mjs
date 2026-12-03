import test from 'node:test';
import assert from 'node:assert/strict';
import {
  interactionRevision, isNewActivity, normalizeInteraction, renderInteraction, safeInteractionLink,
} from '../bili-interaction-content.js';

const OBSERVED_AT = Date.UTC(2026, 11, 2, 12, 34, 56);

function likeRaw(overrides = {}) {
  return {
    id: '9007199254740993',
    users: [{ mid: '10001', nickname: '用户甲' }],
    item: {
      item_id: '80001',
      type: 'reply',
      business: '评论',
      title: '测试视频',
      desc: '这里是评论正文',
      uri: 'https://www.bilibili.com/video/BV1test',
    },
    counts: 3,
    like_time: 1_800_000_003,
    ...overrides,
  };
}

function replyRaw(overrides = {}) {
  return {
    id: '710000000000000001',
    user: { mid: '10002', nickname: '用户乙' },
    item: {
      subject_id: '60001',
      root_id: '50001',
      source_id: '50001',
      type: 'reply',
      business: '视频',
      title: '测试视频',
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

function followRaw(overrides = {}) {
  return {
    mid: '910000000000000001',
    uname: '用户丁',
    mtime: 1_800_000_006,
    sign: '这里是主页签名',
    ...overrides,
  };
}

test('like normalization preserves IDs, aggregate counts, source time, and comment anchors', () => {
  const event = normalizeInteraction('like', likeRaw(), { observedAt: OBSERVED_AT });
  assert.equal(event.category, 'like');
  assert.equal(event.identity, '9007199254740993');
  assert.equal(event.sourceAt, 1_800_000_003);
  assert.equal(event.observedAt, OBSERVED_AT);
  assert.equal(event.count, 3);
  assert.equal(event.aggregate, true);
  assert.deepEqual(event.actorNames, ['用户甲']);
  assert.deepEqual(event.actorUids, ['10001']);
  assert.equal(event.objectId, '80001');
  assert.equal(event.business, '评论');
  assert.equal(event.body, '这里是评论正文');
  assert.equal(event.link, 'https://www.bilibili.com/video/BV1test#reply80001');
  assert.match(event.sourceRevision, /^[a-f0-9]{64}$/);
  assert.match(renderInteraction(event, { summary: true }), /当前这条通知显示共 3 人/);
});

test('activity detection is monotonic by trusted timestamp or counter and ignores display-only changes', () => {
  const first = normalizeInteraction('like', likeRaw(), { observedAt: OBSERVED_AT });
  const renamed = normalizeInteraction('like', likeRaw({
    users: [{ mid: '10001', nickname: '改了昵称' }],
  }), { observedAt: OBSERVED_AT + 1000 });
  assert.equal(isNewActivity(first, renamed), false);
  assert.equal(interactionRevision(first), interactionRevision(renamed));

  const more = normalizeInteraction('like', likeRaw({ counts: 4 }), { observedAt: OBSERVED_AT });
  assert.equal(isNewActivity(first, more), true);
  assert.equal(isNewActivity(more, first), false);

  const newer = normalizeInteraction('like', likeRaw({ like_time: 1_800_000_004 }), { observedAt: OBSERVED_AT });
  assert.equal(isNewActivity(first, newer), true);
  assert.equal(isNewActivity(first, { ...newer, category: 'reply' }), false);

  const displayChanged = normalizeInteraction('like', likeRaw({
    counts: 3,
    like_time: 1_800_000_003,
    item: {
      ...likeRaw().item,
      business: '新展示类别',
      title: '发生变化的展示标题',
      desc: '发生变化的展示正文',
      uri: 'https://www.bilibili.com/video/BV1changed',
    },
  }), { observedAt: OBSERVED_AT + 10_000 });
  assert.equal(interactionRevision(first), interactionRevision(displayChanged));
  assert.equal(isNewActivity(first, displayChanged), false);
  assert.equal(interactionRevision(first), interactionRevision({ ...first, aggregate: false }));
});

test('reply normalization keeps the new message distinct from target and root content', () => {
  const event = normalizeInteraction('reply', replyRaw(), { observedAt: OBSERVED_AT });
  assert.equal(event.identity, '710000000000000001');
  assert.equal(event.body, '这是对方本次发言');
  assert.equal(event.targetContent, '被回复的片段');
  assert.equal(event.rootContent, '根评论片段');
  assert.equal(event.aggregate, true);
  assert.equal(event.objectId, '60001');
  assert.equal(event.link, 'https://www.bilibili.com/video/BV1test#reply50001');
  const rendered = renderInteraction(event);
  assert.match(rendered, /回复对象：被回复的片段/);
  assert.equal(rendered.includes('你的评论'), false);
  assert.match(rendered, /聚合回复通知/);

  const rootOnly = normalizeInteraction('reply', replyRaw({
    item: { ...replyRaw().item, target_reply_content: '' },
  }));
  assert.match(renderInteraction(rootOnly), /根评论（归属未确认）：根评论片段/);
  assert.equal(renderInteraction(rootOnly).includes('你的评论'), false);
});

test('follower normalization uses UID identity and never invents a follow time', () => {
  const event = normalizeInteraction('follow', {
    mid: '9007199254740995',
    uname: '用户丙',
    mtime: 1_800_000_005,
    sign: '主页签名',
  }, { observedAt: OBSERVED_AT });
  assert.equal(event.identity, '9007199254740995');
  assert.equal(event.sourceAt, 1_800_000_005);
  assert.equal(event.link, 'https://space.bilibili.com/9007199254740995');
  assert.match(renderInteraction(event), /关系时间：2027-01-15 16:00:05/);

  const missingTime = normalizeInteraction('follow', {
    mid: '9007199254740996',
    uname: '用户丁',
  }, { observedAt: OBSERVED_AT });
  assert.equal(missingTime.sourceAt, null);
  assert.match(renderInteraction(missingTime), /发现时间：2026-12-02 20:34:56/);
  assert.equal(renderInteraction(missingTime).includes('关系时间'), false);
});

test('safe links accept only fixed Bilibili HTTPS hosts and reject credentials, ports and foreign hosts', () => {
  assert.equal(
    safeInteractionLink('https://space.bilibili.com/42'),
    'https://space.bilibili.com/42',
  );
  assert.equal(
    safeInteractionLink('https://t.bilibili.com/123'),
    'https://t.bilibili.com/123',
  );
  for (const value of [
    'http://www.bilibili.com/video/BV1test',
    'https://bilibili.com.evil.example/video',
    'https://user@space.bilibili.com/42',
    'https://space.bilibili.com:444/42',
    'https://space.bilibili.com:443/42',
    'https://example.com/video',
    'javascript:alert(1)',
  ]) {
    assert.equal(safeInteractionLink(value), '', value);
  }
});

test('invalid identities fail closed and rendering uses plain bounded text with Shanghai time', () => {
  assert.throws(
    () => normalizeInteraction('like', likeRaw({ id: '01' })),
    { code: 'BI_CONTENT' },
  );
  assert.throws(
    () => normalizeInteraction('follow', { mid: '42', uname: '' }),
    { code: 'BI_CONTENT' },
  );
  assert.throws(
    () => normalizeInteraction('unknown', {}),
    { code: 'BI_CONTENT' },
  );

  const event = normalizeInteraction('reply', replyRaw({
    item: {
      ...replyRaw().item,
      source_content: '正文 '.repeat(400),
      title: '【B站】/命令 [链接](https://example.com)',
      uri: 'https://example.com/not-bilibili',
    },
  }), { observedAt: OBSERVED_AT });
  event.shortId = 'BI-ABCDEF123456';
  const rendered = renderInteraction(event, { summary: true });
  assert.match(rendered, /^【B站 · 评论与回复】/);
  assert.match(rendered, /编号：BI-ABCDEF123456/);
  assert.match(rendered, /时间：2027-01-15 16:00:04/);
  assert.equal(rendered.includes('https://example.com/not-bilibili'), false);
  assert.ok(rendered.length < 5000);
});

test('command-like and control text remains inert plain content', () => {
  const event = normalizeInteraction('reply', replyRaw({
    item: {
      ...replyRaw().item,
      source_content: '/解析 私信 B站 开\u0000\n<script>alert(1)</script>',
    },
  }));
  const rendered = renderInteraction(event);
  assert.match(rendered, /\/解析 私信 B站 开/);
  assert.equal(rendered.includes('\u0000'), false);
  assert.match(rendered, /<script>alert\(1\)<\/script>/);
});

test('full view preserves stored reply context while summary stays bounded', () => {
  const body = `正文${'甲'.repeat(2400)}结尾`;
  const targetContent = `回复对象${'乙'.repeat(1800)}结束`;
  const rootContent = `根评论${'丙'.repeat(1800)}归宿`;
  const event = normalizeInteraction('reply', replyRaw({
    item: {
      ...replyRaw().item,
      source_content: body,
      target_reply_content: targetContent,
      root_reply_content: rootContent,
    },
  }));

  const summary = renderInteraction(event, { summary: true });
  const full = renderInteraction(event, { summary: false });
  assert.ok(summary.length < 2200);
  assert.equal(summary.includes('结尾'), false);
  assert.equal(full.includes(body), true);
  assert.equal(full.includes(targetContent), true);
  assert.equal(full.includes(`根评论（归属未确认）：${rootContent}`), true);
});

test('unavailable events omit stored body and reply context without inferring deletion', () => {
  const event = normalizeInteraction('reply', replyRaw());
  assert.equal(event.unavailable, false);

  const unavailable = { ...event, unavailable: true };
  const rendered = renderInteraction(unavailable, { summary: false });
  assert.equal(rendered.includes(event.body), false);
  assert.equal(rendered.includes(event.targetContent), false);
  assert.equal(rendered.includes(event.rootContent), false);
  assert.match(rendered, /当前内容不可用/);

  const like = normalizeInteraction('like', likeRaw());
  const unavailableLike = renderInteraction({ ...like, unavailable: true }, { summary: false });
  assert.equal(unavailableLike.includes(like.body), false);

  const follower = normalizeInteraction('follow', followRaw());
  assert.equal(follower.unavailable, false);
  const unavailableFollower = renderInteraction({ ...follower, unavailable: true });
  assert.match(unavailableFollower, /当前内容不可用/);
  assert.match(unavailableFollower, /space\.bilibili\.com/);
});
