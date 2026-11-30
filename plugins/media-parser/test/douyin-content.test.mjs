import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDouyinSegmentBodies, describeDouyinContent, formatDyTime, normalizeDouyinMessage,
  splitDyText,
} from '../douyin-dm-content.js';

const T = 1_700_000_000_000;

function event(overrides = {}) {
  return {
    bridgeId: 'bridge-1',
    accountId: '100',
    imAccountId: '101',
    conversationId: '0:1:100:200',
    conversationType: 1,
    inboxType: 0,
    serverMessageId: '900719925474099312345',
    clientMessageId: 'client-1',
    sequence: '9',
    senderId: '200',
    senderName: '对方',
    sentAt: T + 1000,
    contentType: 'text',
    text: '第一条消息',
    mediaReferences: [],
    sourceStatus: 'normal',
    ...overrides,
  };
}

test('dy content keeps stable decimal ids as strings and builds a safe header', () => {
  const result = normalizeDouyinMessage(event(), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(result.ok, true);
  assert.equal(result.record.serverMessageId, '900719925474099312345');
  assert.equal(result.record.sequence, '9');
  assert.match(result.record.key, /\|sid%3A900719925474099312345$/);
  assert.equal(result.record.shortId.length, 12);
  const body = buildDouyinSegmentBodies(result.record)[0];
  assert.match(body, /【抖音私信】/);
  assert.match(body, /来自：对方/);
  assert.match(body, /时间：2023-11-15 06:13:21/);
  assert.match(body, /第一条消息/);
  assert.equal(body.includes('900719925474099312345'), false);
});

test('dy content maps real SDK text, image, emoji, share and unknown semantics', () => {
  const image = normalizeDouyinMessage(event({
    contentType: 'image',
    text: '',
    mediaReferences: [
      { kind: 'image', url: 'https://example.test/a.jpg', width: 80, height: 60 },
      { kind: 'image', url: 'javascript:alert(1)' },
    ],
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.equal(image.ok, true);
  assert.equal(image.record.mediaReferences.length, 2);
  assert.equal(image.record.mediaReferences[0].url, 'https://example.test/a.jpg');
  assert.equal(image.record.mediaReferences[1].url, undefined);
  assert.match(describeDouyinContent(image.record), /\[图片\]/);
  assert.match(describeDouyinContent(image.record), /https:\/\/example\.test\/a\.jpg/);

  const emoji = normalizeDouyinMessage(event({
    contentType: 'emoji', text: '', mediaReferences: [{ kind: 'emoji', url: 'https://example.test/e.png' }],
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.match(describeDouyinContent(emoji.record), /\[表情\]/);

  const share = normalizeDouyinMessage(event({
    contentType: 'share', text: '', serverMessageId: 's-2',
    mediaReferences: [{ kind: 'share', title: '作品标题', url: 'https://www.douyin.com/video/1' }],
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.match(describeDouyinContent(share.record), /作品标题/);

  const unknown = normalizeDouyinMessage(event({
    contentType: 'unknown', text: '', serverMessageId: 's-3', mediaReferences: [],
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.equal(unknown.ok, true);
  assert.match(describeDouyinContent(unknown.record), /未知类型/);
  assert.match(describeDouyinContent(unknown.record), /抖音查看/);
});

test('dy content filters self, group, system and deleted/recalled events', () => {
  const self = normalizeDouyinMessage(event({ senderId: '100' }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(self.ok, false);
  assert.equal(self.filtered, true);
  assert.equal(self.reasonCode, 'DY_SELF_FILTERED');

  const group = normalizeDouyinMessage(event({ conversationType: 2 }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(group.filtered, true);
  assert.equal(group.reasonCode, 'DY_GROUP_FILTERED');

  const system = normalizeDouyinMessage(event({ contentType: 'system' }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(system.filtered, true);
  assert.equal(system.reasonCode, 'DY_SYSTEM_FILTERED');

  const deleted = normalizeDouyinMessage(event({ sourceStatus: 'recalled' }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(deleted.filtered, true);
  assert.equal(deleted.reasonCode, 'DY_DELETED_FILTERED');
});

test('dy content rejects unsafe or missing identities and timestamps', () => {
  const noId = normalizeDouyinMessage(event({
    serverMessageId: '', clientMessageId: '', sequence: '',
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.equal(noId.ok, false);
  assert.equal(noId.reasonCode, 'DY_MESSAGE_ID_INVALID');

  const noTime = normalizeDouyinMessage(event({ sentAt: 'not-a-time' }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(noTime.ok, false);
  assert.equal(noTime.reasonCode, 'DY_MESSAGE_INVALID');

  const noAccount = normalizeDouyinMessage(event({ accountId: '', imAccountId: '' }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(noAccount.ok, false);
  assert.equal(noAccount.reasonCode, 'DY_ACCOUNT_INVALID');
});

test('dy long text is split on graphemes and time uses Asia/Shanghai', () => {
  const chunks = splitDyText('a😀b'.repeat(700), 100);
  assert.equal(chunks.length > 1, true);
  assert.equal(chunks.join(''), 'a😀b'.repeat(700));
  assert.equal(formatDyTime(T), '2023-11-15 06:13:20');
});

test('dy content rejects precision-unsafe numeric ids and placeholder sequence zero', () => {
  const unsafeAccount = normalizeDouyinMessage(event({ accountId: 9007199254740993 }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(unsafeAccount.ok, false);
  assert.equal(unsafeAccount.reasonCode, 'DY_ACCOUNT_INVALID');

  const unsafeSender = normalizeDouyinMessage(event({ senderId: 9007199254740993 }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(unsafeSender.ok, false);
  assert.equal(unsafeSender.reasonCode, 'DY_MESSAGE_INVALID');

  const unsafeServerId = normalizeDouyinMessage(event({ serverMessageId: 9007199254740993 }), {
    robotKey: 'bot-1', accountScope: 'douyin:100',
  });
  assert.equal(unsafeServerId.ok, false);
  assert.equal(unsafeServerId.reasonCode, 'DY_MESSAGE_ID_INVALID');

  const placeholderOnly = normalizeDouyinMessage(event({
    serverMessageId: '0', clientMessageId: '0', sequence: '0',
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.equal(placeholderOnly.ok, false);
  assert.equal(placeholderOnly.reasonCode, 'DY_MESSAGE_ID_INVALID');

  const first = normalizeDouyinMessage(event({
    serverMessageId: '7001', clientMessageId: '', sequence: '0',
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  const second = normalizeDouyinMessage(event({
    serverMessageId: '7002', clientMessageId: '', sequence: '0',
  }), { robotKey: 'bot-1', accountScope: 'douyin:100' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.record.key, second.record.key);
  assert.deepEqual(first.record.sequence, '');
});
