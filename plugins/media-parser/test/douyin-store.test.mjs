import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createDouyinDmStore, ensureDyConversation, makeDyMessageKey, makeDyRequestId,
  makeDySegmentKey, shortDyMessageId,
} from '../douyin-dm-store.js';

const T = 1_700_000_000_000;

async function tempDir() {
  return fs.mkdtemp(path.join(process.cwd(), '.tmp-dy-store-'));
}

function addMessage(account, {
  conversationId = '0:1:100:200', serverMessageId = '900719925474099312345',
  clientMessageId = '', sequence = '', text = '正文', key,
} = {}) {
  const conversation = ensureDyConversation(account, {
    conversationId, conversationType: 1, inboxType: 0, peerName: '对方', now: T,
  });
  conversation.baselineComplete = true;
  const messageKey = key || makeDyMessageKey({
    robotKey: 'bot-1',
    accountScope: account.partition,
    conversationId,
    serverMessageId,
    clientMessageId,
    sequence,
  });
  account.messages[messageKey] = {
    key: messageKey,
    shortId: shortDyMessageId(messageKey),
    accountScope: account.partition,
    conversationKey: conversation.key,
    conversationId,
    conversationType: 1,
    inboxType: 0,
    accountId: '100',
    imAccountId: '101',
    bridgeId: `bridge-${serverMessageId}`,
    serverMessageId,
    clientMessageId,
    sequence,
    senderId: '200',
    senderName: '对方',
    sentAt: String(T),
    sentAtMs: T + 1000,
    contentType: 'text',
    text,
    mediaReferences: [],
    sourceStatus: 'normal',
    status: 'unfinished',
    deliveryState: 'queued',
    createdAt: T,
    completedAt: null,
  };
  return messageKey;
}

test('dy store persists baseline, big integer ids, targets and segments across restart', async () => {
  const dir = await tempDir();
  try {
    const store = createDouyinDmStore({ dataDir: dir, robotKey: 'bot-1', now: () => T });
    await store.ready;
    const account = await store.setAccount({
      accountKey: 'douyin:100', accountEpoch: 'epoch-1', sessionVersion: 1,
      platformAccountId: '100', imAccountId: '101',
    });
    await store.bindOwner('owner-1');
    await store.setTarget({ targetKind: 'c2c', target: 'owner-1' });
    const persisted = await store.transaction((draft) => {
      const current = draft.accounts[account.partition];
      const messageKey = addMessage(current);
      const segmentKey = makeDySegmentKey({
        messageKey, bindingVersion: 1, target: 'owner-1', index: 0,
      });
      current.segments[segmentKey] = {
        key: segmentKey,
        messageKey,
        accountScope: current.partition,
        target: 'owner-1',
        targetKind: 'c2c',
        bindingVersion: 1,
        index: 0,
        total: 1,
        body: '正文',
        requestId: makeDyRequestId({
          robotKey: 'bot-1',
          accountScope: current.partition,
          target: 'owner-1',
          bindingVersion: 1,
          messageKey,
          index: 0,
        }),
        state: 'planned',
        attempts: 0,
        createdAt: T,
        updatedAt: T,
        nextRetryAt: 0,
        lastErrorCode: '',
        sentAt: null,
      };
      return { messageKey, segmentKey };
    });
    await store.flush();

    const reloaded = createDouyinDmStore({ dataDir: dir, robotKey: 'bot-1', now: () => T + 1 });
    await reloaded.ready;
    const state = reloaded.current();
    assert.equal(state.binding.ownerTarget, 'owner-1');
    assert.equal(state.accountVersion, 1);
    const restored = state.accounts[account.partition];
    assert.equal(restored.platformAccountId, '100');
    assert.equal(restored.messages[persisted.messageKey].serverMessageId,
      '900719925474099312345');
    assert.equal(restored.messages[persisted.messageKey].text, '正文');
    assert.equal(restored.conversations['dy:0%3A1%3A100%3A200'].baselineComplete, true);
    assert.equal(restored.segments[persisted.segmentKey].requestId,
      state.accounts[account.partition].segments[persisted.segmentKey].requestId);
    assert.match(restored.segments[persisted.segmentKey].requestId, /^dy-dm:[a-f0-9]{40}$/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dy corrupt state file is preserved and never rebuilt as empty', async () => {
  const dir = await tempDir();
  try {
    const file = path.join(dir, 'douyin-dm-state.json');
    await fs.writeFile(file, '{"schemaVersion":1,"broken":', 'utf8');
    const before = await fs.readFile(file, 'utf8');
    const store = createDouyinDmStore({ dataDir: dir, robotKey: 'bot-1' });
    await assert.rejects(store.ready, { code: 'DY_STATE_CORRUPT' });
    assert.equal(await fs.readFile(file, 'utf8'), before);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dy message identity prefers server id and does not hash body text', async () => {
  const scope = 'douyin:100';
  const first = makeDyMessageKey({
    robotKey: 'bot-1', accountScope: scope, conversationId: '0:1:100:200',
    serverMessageId: '900719925474099312345', clientMessageId: 'c-1', sequence: '9',
  });
  const again = makeDyMessageKey({
    robotKey: 'bot-1', accountScope: scope, conversationId: '0:1:100:200',
    serverMessageId: '900719925474099312345', clientMessageId: 'c-2', sequence: '10',
  });
  const different = makeDyMessageKey({
    robotKey: 'bot-1', accountScope: scope, conversationId: '0:1:100:200',
    serverMessageId: '900719925474099399999', clientMessageId: 'c-1', sequence: '9',
  });
  assert.equal(first, again);
  assert.notEqual(first, different);
  assert.match(shortDyMessageId(first), /^[A-F0-9]{12}$/);
  const requestOne = makeDyRequestId({
    robotKey: 'bot-1', accountScope: scope, target: 'owner-1', bindingVersion: 1,
    messageKey: first, index: 0,
  });
  const requestTwo = makeDyRequestId({
    robotKey: 'bot-1', accountScope: scope, target: 'owner-1', bindingVersion: 2,
    messageKey: first, index: 0,
  });
  assert.match(requestOne, /^dy-dm:[a-f0-9]{40}$/);
  assert.notEqual(requestOne, requestTwo);
});

test('dy capacity rejects extra unfinished messages and preserves prior file', async () => {
  const dir = await tempDir();
  try {
    const store = createDouyinDmStore({
      dataDir: dir, robotKey: 'bot-1', maxUnfinished: 1, now: () => T,
    });
    await store.ready;
    const account = await store.setAccount({
      accountKey: 'douyin:100', accountEpoch: 'epoch-1', sessionVersion: 1,
      platformAccountId: '100', imAccountId: '101',
    });
    await store.bindOwner('owner-1');
    await store.transaction((draft) => {
      addMessage(draft.accounts[account.partition], { serverMessageId: 'm-1' });
    });
    await assert.rejects(store.transaction((draft) => {
      addMessage(draft.accounts[account.partition], { serverMessageId: 'm-2' });
    }), { code: 'DY_CAPACITY' });
    assert.equal(store.statusCounters().unfinished, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dy same account relogin keeps partition and account switch freezes old queue', async () => {
  const dir = await tempDir();
  try {
    const store = createDouyinDmStore({ dataDir: dir, robotKey: 'bot-1', now: () => T });
    await store.ready;
    const first = await store.setAccount({
      accountKey: 'douyin:100', accountEpoch: 'epoch-1', sessionVersion: 1,
      platformAccountId: '100', imAccountId: '101',
    });
    await store.bindOwner('owner-1');
    await store.transaction((draft) => {
      addMessage(draft.accounts[first.partition], { serverMessageId: 'old-1' });
    });
    const second = await store.setAccount({
      accountKey: 'douyin:100', accountEpoch: 'epoch-2', sessionVersion: 2,
      platformAccountId: '100', imAccountId: '101',
    });
    assert.equal(first.partition, second.partition);
    assert.equal(second.accountVersion, 1);
    assert.equal(store.currentAccount().accountEpoch, 'epoch-2');
    assert.equal(store.currentAccount().sessionVersion, 2);
    assert.equal(Object.keys(store.current().accounts).length, 1);

    const other = await store.setAccount({
      accountKey: 'douyin:300', accountEpoch: 'epoch-1', sessionVersion: 1,
      platformAccountId: '300', imAccountId: '301',
    });
    assert.notEqual(other.partition, first.partition);
    assert.equal(other.accountVersion, 2);
    assert.equal(Object.keys(store.current().accounts).length, 2);
    const old = store.current().accounts[first.partition];
    assert.equal(Object.keys(old.messages).length, 1);
    assert.equal(old.messages[Object.keys(old.messages)[0]].status, 'unfinished');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('dy cancel removes unattempted segments and marks message cancelled', async () => {
  const dir = await tempDir();
  try {
    const store = createDouyinDmStore({ dataDir: dir, robotKey: 'bot-1', now: () => T });
    await store.ready;
    const account = await store.setAccount({
      accountKey: 'douyin:100', accountEpoch: 'epoch-1', sessionVersion: 1,
      platformAccountId: '100', imAccountId: '101',
    });
    await store.bindOwner('owner-1');
    await store.setTarget({ targetKind: 'c2c', target: 'owner-1' });
    const messageKey = await store.transaction((draft) => {
      const current = draft.accounts[account.partition];
      const key = addMessage(current, { serverMessageId: 'm-cancel' });
      const segmentKey = makeDySegmentKey({
        messageKey: key, bindingVersion: 1, target: 'owner-1', index: 0,
      });
      current.segments[segmentKey] = {
        key: segmentKey,
        messageKey: key,
        accountScope: current.partition,
        target: 'owner-1',
        targetKind: 'c2c',
        bindingVersion: 1,
        index: 0,
        total: 1,
        body: 'body',
        requestId: makeDyRequestId({
          robotKey: 'bot-1',
          accountScope: current.partition,
          target: 'owner-1',
          bindingVersion: 1,
          messageKey: key,
          index: 0,
        }),
        state: 'planned',
        attempts: 0,
        createdAt: T,
        updatedAt: T,
        nextRetryAt: 0,
        lastErrorCode: '',
        sentAt: null,
      };
      return key;
    });
    const result = await store.cancelMessage(messageKey);
    assert.equal(result.cancelled, true);
    const state = store.current().accounts[account.partition];
    assert.equal(state.messages[messageKey].status, 'cancelled');
    assert.equal(Object.keys(state.segments).length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
