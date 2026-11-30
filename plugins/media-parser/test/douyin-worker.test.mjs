import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  BRIDGE_LIMITS,
  DouyinBridgeStore,
  createDouyinWorkerRuntime,
  credentialFingerprintFromAccount,
  extractMediaReferences,
  isNetworkWorkflowAction,
  normalizeInboundMessage,
  normalizeSentAt,
} from '../douyin-worker.js';
import {
  DouyinRequestError,
  createDouyinNetworkGate,
  validateDouyinGateRequest,
} from '../douyin-network-gate.js';
import {
  renderRoostNetworkModule,
  validateVendorOutputPath,
} from '../scripts/build-douyin-sdk.mjs';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PNG_DATA_URL = `data:image/png;base64,${PNG.toString('base64')}`;

function temporaryDir(prefix = 'dy-worker-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeStoredAccount(dataDir, uid, account) {
  const directory = path.join(dataDir, 'douyin', 'session', 'accounts', uid);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'account.json'), JSON.stringify(account), 'utf8');
  return account;
}

function storedAccount(overrides = {}) {
  return {
    platformUid: '1001',
    session: {
      cookies: 'sessionid=stable-session; sid_tt=stable-tt; ttwid=volatile-device',
      verifiedAt: '2026-01-01T00:00:00.000Z',
      desktopTicketGuard: {
        version: 1,
        privateKey: 'stable-private-key',
        clientCert: 'stable-client-cert',
        serverCert: 'stable-server-cert',
        serverSn: 'stable-server-sn',
        binding: { sessionHash: 'a'.repeat(64), tsSignRee: 'timestamp-binding' },
      },
    },
    deviceProfile: { userAgent: 'ua', bizTraceId: 'trace' },
    meta: {
      screenName: 'Name',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

function bridgeRecord(overrides = {}) {
  return {
    bridgeId: `DY-${'a'.repeat(24)}`,
    accountId: '1001',
    imAccountId: '2002',
    conversationId: 'thread-1',
    conversationType: 1,
    inboxType: 0,
    serverMessageId: '999999999999999999',
    clientMessageId: 'client-1',
    sequence: '55',
    senderId: '3003',
    senderName: 'sender',
    sentAt: 1_700_000_000_000,
    contentType: 'text',
    text: 'hello',
    mediaReferences: [],
    sourceStatus: 'live',
    ...overrides,
  };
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

function fakeSdk({ im = null, onContinue = null } = {}) {
  const created = {
    client: null,
    clientOptions: null,
    account: null,
    logins: 0,
    cancels: 0,
    logouts: 0,
    continuations: 0,
    onContinue,
  };
  const sdk = {
    LogLevel: { SILENT: 'silent' },
    configureLogger() {},
    createClient(options = {}) {
      created.clientOptions = options;
      const client = new EventEmitter();
      client.createAccount = () => {
        const account = new EventEmitter();
        account.uid = undefined;
        account.imUid = undefined;
        account.state = 'idle';
        account.im = im || undefined;
        account.login = async () => {
          created.logins += 1;
          account.state = 'logging-in';
        };
        account.continueLogin = async () => {
          created.continuations += 1;
          if (typeof created.onContinue === 'function') {
            await created.onContinue(account, client);
          }
        };
        account.cancelLogin = () => {
          created.cancels += 1;
        };
        account.logout = async () => {
          created.logouts += 1;
          account.state = 'offline';
        };
        created.account = account;
        return account;
      };
      created.client = client;
      return client;
    },
  };
  return { sdk, created };
}

function workerRuntime(overrides = {}) {
  const events = [];
  const fake = overrides.fake || fakeSdk(overrides.fakeOptions || {});
  const runtime = createDouyinWorkerRuntime({
    dataDir: overrides.dataDir,
    emit: (event) => events.push(event),
    coordinate: overrides.coordinate,
    sdkLoader: async () => fake.sdk,
    networkLoader: async () => ({ installRoostNetworkGate: () => () => {} }),
    vendorLoader: async () => ({}),
    networkInstaller: overrides.networkInstaller || (() => () => {}),
    cacheReader: overrides.cacheReader || (async () => ({ status: 'ok', messages: [] })),
    storageProbe: overrides.storageProbe,
    storageLimits: overrides.storageLimits,
    fetchImpl: overrides.fetchImpl,
    autoRecover: false,
    ...overrides.options,
  });
  return { runtime, events, created: fake.created, fake };
}

test('normalizes inbound private messages with lossless IDs and media references', () => {
  const event = {
    type: 'message.private',
    senderUid: '333333333333333333',
    threadId: 'thread-abc',
    conversationType: 1,
    inboxType: 0,
    serverMessageId: '999999999999999999',
    clientMessageId: 'client-9',
    indexInConversationV2: '700000000000000001',
    createTime: '1700000000',
    text: 'hello',
    messageType: 7,
    friend: { nickname: 'Alice' },
    content: {
      kind: 'image',
      text: '',
      image: {
        originUrls: ['https://example.com/image.jpg'],
        largeUrls: ['https://example.com/large.jpg'],
      },
    },
  };
  const record = normalizeInboundMessage(event, {
    accountId: '1001',
    imAccountId: '2002',
  });
  assert.ok(record);
  assert.match(record.bridgeId, /^DY-[a-f0-9]{24}$/);
  assert.equal(record.accountId, '1001');
  assert.equal(record.imAccountId, '2002');
  assert.equal(record.conversationId, 'thread-abc');
  assert.equal(record.serverMessageId, '999999999999999999');
  assert.equal(record.sequence, '700000000000000001');
  assert.equal(record.sentAt, 1_700_000_000_000);
  assert.equal(record.contentType, 'image');
  assert.equal(record.mediaReferences[0].url, 'https://example.com/image.jpg');
  assert.equal(record.sourceStatus, 'live');
  assert.equal(normalizeSentAt('1700000000'), 1_700_000_000_000);
});

test('rejects self, group and unstable inbound messages', () => {
  const identity = { accountId: '1001', imAccountId: '2002' };
  const base = {
    type: 'message.private',
    senderUid: '3333',
    threadId: 'thread',
    conversationType: 1,
    serverMessageId: '1',
    createTime: '1700000000',
    text: 'x',
  };
  assert.equal(normalizeInboundMessage({ ...base, senderUid: '1001' }, identity), null);
  assert.equal(normalizeInboundMessage({ ...base, conversationType: 2 }, identity), null);
  assert.equal(normalizeInboundMessage({ ...base, type: 'message.group' }, identity), null);
  assert.equal(normalizeInboundMessage({ ...base, serverMessageId: undefined }, identity), null);
  const withoutType = { ...base };
  delete withoutType.conversationType;
  assert.ok(normalizeInboundMessage(withoutType, identity));
  const unknownPath = { ...withoutType, type: undefined };
  assert.equal(normalizeInboundMessage(unknownPath, identity), null);
});

test('media extraction never invents URLs for share cards', () => {
  const references = extractMediaReferences({
    kind: 'share',
    share: { itemId: '123', title: 'Title' },
  });
  assert.equal(references.length, 1);
  assert.equal(references[0].type, 'share');
  assert.equal(references[0].itemId, '123');
  assert.equal(references[0].url, '');
});

test('bridge persists before acknowledgement and reloads unacked records', async () => {
  const directory = await temporaryDir();
  const file = path.join(directory, 'bridge.json');
  try {
    const bridge = new DouyinBridgeStore({ filePath: file });
    const added = await bridge.addInbound(bridgeRecord());
    assert.equal(added.stored, true);
    const text = await fs.readFile(file, 'utf8');
    assert.match(text, /DY-aaaaaaaaaaaaaaaaaaaaaaaa/);

    const reloaded = new DouyinBridgeStore({ filePath: file });
    await reloaded.load();
    assert.equal(reloaded.status().pending, 1);
    assert.equal(reloaded.pendingRecords('1001').length, 1);

    const acked = await reloaded.ack([`DY-${'a'.repeat(24)}`]);
    assert.equal(acked.acked, 1);
    assert.equal(acked.pending, 0);
    const after = await fs.readFile(file, 'utf8');
    assert.doesNotMatch(after, /"pending": \{\s*"DY-aaaaaaaaaaaaaaaaaaaaaaaa"/);

    const again = new DouyinBridgeStore({ filePath: file });
    await again.load();
    assert.equal(again.status().pending, 0);
    assert.equal((await again.addInbound(bridgeRecord())).duplicate, true);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('bridge applies a bounded capacity instead of growing without limit', async () => {
  const directory = await temporaryDir();
  try {
    const bridge = new DouyinBridgeStore({
      filePath: path.join(directory, 'bridge.json'),
      limits: { maxPending: 1 },
    });
    assert.equal((await bridge.addInbound(bridgeRecord())).stored, true);
    const second = await bridge.addInbound(bridgeRecord({
      bridgeId: `DY-${'b'.repeat(24)}`,
      serverMessageId: '2',
      conversationId: 'thread-2',
    }));
    assert.equal(second.capacity, true);
    assert.equal(bridge.status().pending, 1);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('runtime accepts QR login only after both online identities are verified', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    const started = await runtime.handleRequest('loginStart');
    assert.equal(started.started, true);
    assert.equal(fake.created.logins, 1);

    fake.created.client.emit('system.login.qrcode', {
      qrcodeBase64: PNG.toString('base64'),
      expireTime: Math.floor(Date.now() / 1000) + 120,
    });
    await tick();
    const qr = events.find((event) => event.type === 'login' && event.login.state === 'qr');
    assert.equal(qr.login.pngDataUrl, PNG_DATA_URL);

    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));

    const online = events.find((event) => event.type === 'login' && event.login.state === 'online');
    assert.equal(online.accountId, '1001');
    assert.equal(online.imAccountId, '2002');
    const baselineIndex = events.findIndex((event) => event.type === 'baseline');
    const onlineIndex = events.findIndex((event) => event.type === 'login'
      && event.login.state === 'online');
    assert.ok(onlineIndex >= 0 && baselineIndex > onlineIndex);
    assert.equal(events[baselineIndex].complete, true);

    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-1',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '999999999999999999',
      clientMessageId: 'client-1',
      indexInConversationV2: '55',
      createTime: '1700000000',
      text: 'hello',
      messageType: 7,
      friend: { nickname: 'Alice' },
      content: { kind: 'text', text: 'hello' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages'));
    const messageEvent = events.find((event) => event.type === 'messages');
    assert.equal(messageEvent.replay, false);
    assert.equal(messageEvent.messages[0].text, 'hello');
    assert.equal(messageEvent.messages[0].sourceStatus, 'live');
    const record = messageEvent.messages[0];
    assert.equal(runtime.bridge.status().pending, 1);

    const acked = await runtime.handleRequest('ack', { ids: [record.bridgeId] });
    assert.equal(acked.acked, 1);
    assert.equal(runtime.bridge.status().pending, 0);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('QR callback invokes guarded continueLogin and loginStart stays prompt', async () => {
  const directory = await temporaryDir();
  try {
    let finishContinuation;
    const continuationGate = new Promise((resolve) => {
      finishContinuation = resolve;
    });
    const fake = fakeSdk({
      onContinue: async (account, client) => {
        await continuationGate;
        account.uid = '1001';
        account.imUid = '2002';
        account.state = 'online';
        client.emit('system.online', { platformUid: '1001' });
      },
    });
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    const started = await runtime.handleRequest('loginStart');
    assert.equal(started.started, true);
    assert.equal(fake.created.continuations, 0);

    fake.created.client.emit('system.login.qrcode', {
      qrcodeBase64: PNG.toString('base64'),
      expireTime: Math.floor(Date.now() / 1000) + 120,
    });
    await waitFor(() => fake.created.continuations === 1);
    assert.equal(events.some((event) => event.type === 'login'
      && event.login.state === 'online'), false);

    finishContinuation();
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    const online = events.find((event) => event.type === 'login' && event.login.state === 'online');
    assert.equal(online.accountId, '1001');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('restore gate is installed in restore mode before account.login', async () => {
  const directory = await temporaryDir();
  try {
    let installedGate = null;
    const coordinate = {
      async run(descriptor, task) {
        const result = await task(new AbortController().signal);
        return result.value;
      },
    };
    const fake = fakeSdk();
    const { runtime } = workerRuntime({
      dataDir: directory,
      fake,
      coordinate,
      networkInstaller: (gate) => {
        installedGate = gate;
        return () => {};
      },
    });
    await runtime.handleRequest('recover', { accountId: '1001' });
    assert.ok(installedGate);
    await assert.rejects(() => installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/get_qrcode/',
      { method: 'GET' },
      {},
    ), (error) => error.code === 'DY_PATH_REJECTED');
    await assert.rejects(() => installedGate.fetch(
      'https://imdesktop.douyin.com/passport/web/check_qrconnect/',
      { method: 'GET' },
      {},
    ), (error) => error.code === 'DY_PATH_REJECTED');
    assert.equal(fake.created.cancels, 0);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('restore login never falls back to a QR code', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('recover', { accountId: '1001' });
    fake.created.client.emit('system.login.qrcode', {
      qrcodeBase64: PNG.toString('base64'),
      expireTime: Math.floor(Date.now() / 1000) + 120,
    });
    await tick();
    assert.equal(fake.created.cancels, 1);
    const failure = events.find((event) => event.type === 'login'
      && event.login.errorCode === 'DY_RESTORE_QR');
    assert.ok(failure);
    assert.equal(events.some((event) => event.login?.state === 'online'), false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('check replays bounded SDK cache records and does not duplicate bridge IDs', async () => {
  const directory = await temporaryDir();
  try {
    let reads = 0;
    const cacheReader = async () => {
      reads += 1;
      if (reads === 1) return {
        status: 'ok',
        messages: [{
          senderUid: '3333',
          threadId: 'thread-cache',
          conversationShortId: '7001',
          conversationType: 1,
          inboxType: 0,
          msgId: '888888888888888887',
          indexInConversationV2: '76',
          createTime: '1700000000',
          msgType: 7,
          content: JSON.stringify({ text: 'baseline' }),
        }],
      };
      return {
        status: 'ok',
        messages: [{
          senderUid: '3333',
          threadId: 'thread-cache',
          conversationType: 1,
          inboxType: 0,
          msgId: '888888888888888888',
          indexInConversationV2: '77',
          createTime: '1700000001',
          msgType: 7,
          content: JSON.stringify({ text: 'cached', aweType: 700 }),
        }],
      };
    };
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake, cacheReader });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));

    const checked = await runtime.handleRequest('check');
    assert.equal(checked.replay.cache, 1);
    const replay = events.find((event) => event.type === 'messages'
      && event.replay === true && event.baselineOnly === false);
    assert.ok(replay);
    assert.equal(replay.messages[0].sourceStatus, 'cache');
    assert.equal(replay.messages[0].text, 'cached');
    assert.ok(replay.messages[0].bridgeId);
    const again = await runtime.handleRequest('check');
    assert.equal(again.replay.cache, 0);
    assert.equal(runtime.bridge.pendingRecords('1001').length, 1);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('initial cache snapshot is baseline-only, ordered oldest first, and durable', async () => {
  const directory = await temporaryDir();
  try {
    const cached = [
      {
        senderUid: '3333',
        threadId: 'thread-1',
        conversationShortId: '7001',
        conversationType: 1,
        inboxType: 0,
        msgId: '300',
        indexInConversationV2: '3',
        createTime: '1700000003',
        msgType: 7,
        content: JSON.stringify({ text: 'third' }),
      },
      {
        senderUid: '3333',
        threadId: 'thread-1',
        conversationShortId: '7001',
        conversationType: 1,
        inboxType: 0,
        msgId: '100',
        indexInConversationV2: '1',
        createTime: '1700000001',
        msgType: 7,
        content: JSON.stringify({ text: 'first' }),
      },
    ];
    const cacheReader = async () => ({ status: 'ok', messages: cached, stats: { messages: 2, conversations: 1 } });
    const fake = fakeSdk();
    const first = workerRuntime({ dataDir: directory, fake, cacheReader });
    await first.runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => first.events.some((event) => event.type === 'baseline'));
    const snapshot = first.events.find((event) => event.type === 'messages');
    assert.equal(snapshot.baselineOnly, true);
    assert.equal(snapshot.replay, true);
    assert.deepEqual(snapshot.messages.map((message) => message.text), ['first', 'third']);
    const bridge = first.runtime.bridge;
    for (const message of snapshot.messages) {
      assert.equal(bridge.contains(message.bridgeId, '1001'), true);
    }
    assert.equal(bridge.state.accounts['1001'].baseline.initialized, true);
    assert.equal(bridge.state.accounts['1001'].baseline.watermark.sequence, '3');
    await first.runtime.close();

    const second = workerRuntime({ dataDir: directory, fake: fakeSdk(), cacheReader });
    await second.runtime.handleRequest('loginStart');
    second.created.account.state = 'online';
    second.created.account.uid = '1001';
    second.created.account.imUid = '2002';
    second.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => second.events.some((event) => event.type === 'status' && event.state === 'online'));
    await tick();
    assert.equal(second.events.some((event) => event.type === 'baseline'), false);
    assert.equal(second.events.some((event) => event.type === 'messages' && event.baselineOnly === true), false);
    await second.runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('live messages arriving during initialization replay without baselineOnly', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({
      dataDir: directory,
      fake,
      cacheReader: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { status: 'ok', messages: [], stats: { messages: 0, conversations: 0 } };
      },
    });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-live',
      conversationShortId: '7100',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '555',
      indexInConversationV2: '5',
      createTime: '1700000005',
      text: 'during-init',
      messageType: 7,
      content: { kind: 'text', text: 'during-init' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages'));
    const messageEvent = events.find((event) => event.type === 'messages');
    assert.equal(messageEvent.replay, true);
    assert.equal(messageEvent.baselineOnly, false);
    assert.equal(messageEvent.messages[0].sourceStatus, 'replay');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('cache record already pending from initialization is never seeded as baselineOnly', async () => {
  const directory = await temporaryDir();
  try {
    const raw = {
      senderUid: '3333',
      threadId: 'thread-init',
      conversationShortId: '7002',
      conversationType: 1,
      inboxType: 0,
      msgId: '610',
      clientMessageId: 'client-610',
      indexInConversationV2: '61',
      createTime: '1700000061',
      msgType: 7,
      content: JSON.stringify({ text: 'init-live' }),
    };
    const expected = normalizeInboundMessage({
      type: 'message.private',
      senderUid: raw.senderUid,
      threadId: raw.threadId,
      conversationShortId: raw.conversationShortId,
      conversationType: 1,
      inboxType: 0,
      serverMessageId: raw.msgId,
      clientMessageId: raw.clientMessageId,
      indexInConversationV2: raw.indexInConversationV2,
      createTime: raw.createTime,
      messageType: raw.msgType,
      text: 'init-live',
      content: { kind: 'text', text: 'init-live' },
    }, { accountId: '1001', imAccountId: '2002' });
    assert.ok(expected);
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({
      dataDir: directory,
      fake,
      cacheReader: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          status: 'ok', messages: [raw], stats: { messages: 1, conversations: 1 },
        };
      },
    });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: raw.senderUid,
      threadId: raw.threadId,
      conversationShortId: raw.conversationShortId,
      conversationType: 1,
      inboxType: 0,
      serverMessageId: raw.msgId,
      clientMessageId: raw.clientMessageId,
      indexInConversationV2: raw.indexInConversationV2,
      createTime: raw.createTime,
      text: 'init-live',
      messageType: 7,
      content: { kind: 'text', text: 'init-live' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages'
      && event.messages.some((message) => message.bridgeId === expected.bridgeId)));
    assert.equal(events.some((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.bridgeId === expected.bridgeId)), false);
    const ordinary = events.find((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.bridgeId === expected.bridgeId));
    assert.ok(ordinary);
    assert.equal(runtime.bridge.contains(expected.bridgeId, '1001'), true);
    assert.equal(runtime.bridge.state.accounts['1001'].seen.includes(expected.bridgeId), false);
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.bridgeId === expected.bridgeId), true);
    assert.equal(runtime.bridge.state.accounts['1001'].baseline.complete, true);
    await runtime.close();

    const reloaded = workerRuntime({
      dataDir: directory,
      fake: fakeSdk(),
      cacheReader: async () => ({
        status: 'ok', messages: [raw], stats: { messages: 1, conversations: 1 },
      }),
    });
    await reloaded.runtime.handleRequest('loginStart');
    reloaded.created.account.state = 'online';
    reloaded.created.account.uid = '1001';
    reloaded.created.account.imUid = '2002';
    reloaded.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => reloaded.events.some((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.bridgeId === expected.bridgeId)));
    assert.equal(reloaded.events.some((event) => event.type === 'messages'
      && event.baselineOnly === true), false);
    await reloaded.runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

async function preseedBridgeForCacheReplay(dataDir, { conversations = [], pending = [] } = {}) {
  const filePath = path.join(dataDir, 'douyin', 'worker-bridge.json');
  const store = new DouyinBridgeStore({ filePath });
  await store.markBaseline('1001', { complete: true });
  if (conversations.length > 0) {
    await store.rememberConversations('1001', conversations);
  }
  for (const record of pending) {
    await store.addInbound(record);
  }
  return store;
}

function cachedReplayRow(overrides = {}) {
  return {
    senderUid: '3333',
    threadId: 'thread-1',
    conversationShortId: '7001',
    conversationType: 1,
    inboxType: 0,
    msgId: '101',
    indexInConversationV2: '10',
    createTime: '1700000010',
    msgType: 7,
    content: JSON.stringify({ text: 'cache-row' }),
    ...overrides,
  };
}

function expectedCachedReplayId(raw) {
  const record = normalizeInboundMessage({
    type: 'message.private',
    senderUid: raw.senderUid,
    threadId: raw.threadId,
    conversationShortId: raw.conversationShortId,
    conversationType: raw.conversationType,
    inboxType: raw.inboxType,
    serverMessageId: raw.msgId,
    clientMessageId: raw.clientMessageId,
    indexInConversationV2: raw.indexInConversationV2,
    indexInConversation: raw.indexInConversation,
    orderInConversation: raw.orderInConversation,
    createTime: raw.createTime,
    messageType: raw.msgType,
    text: '',
    content: { kind: 'text', text: '' },
  }, { accountId: '1001', imAccountId: '2002' });
  assert.ok(record);
  return record.bridgeId;
}

async function startSeededCacheReplayRuntime(directory, cacheState) {
  const cacheReader = async () => ({
    status: 'ok',
    messages: cacheState.messages,
    stats: { messages: cacheState.messages.length, conversations: 1 },
  });
  const fake = fakeSdk();
  const worker = workerRuntime({ dataDir: directory, fake, cacheReader });
  await worker.runtime.handleRequest('loginStart');
  fake.created.account.state = 'online';
  fake.created.account.uid = '1001';
  fake.created.account.imUid = '2002';
  fake.created.client.emit('system.online', { platformUid: '1001' });
  await waitFor(() => worker.events.some((event) => event.type === 'status' && event.state === 'online'));
  await tick();
  return worker;
}

test('older unseen cache below a known conversation watermark is baseline-only', async () => {
  const directory = await temporaryDir();
  try {
    await preseedBridgeForCacheReplay(directory, {
      conversations: [bridgeRecord({
        bridgeId: 'DY-' + 'b'.repeat(24),
        conversationId: 'thread-1',
        conversationShortId: '7001',
        serverMessageId: '800',
        sequence: '50',
      })],
    });
    const cacheState = { messages: [] };
    const { runtime, events } = await startSeededCacheReplayRuntime(directory, cacheState);
    const oldRaw = cachedReplayRow({
      msgId: '101',
      indexInConversationV2: '10',
      content: JSON.stringify({ text: 'old-unseen' }),
    });
    const oldId = expectedCachedReplayId(oldRaw);
    cacheState.messages = [oldRaw];

    const checked = await runtime.handleRequest('check');
    assert.equal(checked.replay.cache, 0);
    assert.equal(events.some((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.bridgeId === oldId)), false);
    const seeded = events.find((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.bridgeId === oldId));
    assert.ok(seeded);
    assert.equal(runtime.bridge.contains(oldId, '1001'), true);
    assert.equal(runtime.bridge.state.accounts['1001'].seen.includes(oldId), true);
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.bridgeId === oldId), false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('unknown cache conversation is seeded baseline-only with a history gap', async () => {
  const directory = await temporaryDir();
  try {
    await preseedBridgeForCacheReplay(directory);
    const cacheState = { messages: [] };
    const { runtime, events } = await startSeededCacheReplayRuntime(directory, cacheState);
    const unknownRaw = cachedReplayRow({
      threadId: 'thread-unknown',
      conversationShortId: '7999',
      msgId: '201',
      indexInConversationV2: '7',
      content: JSON.stringify({ text: 'unknown-seed' }),
    });
    const unknownId = expectedCachedReplayId(unknownRaw);
    cacheState.messages = [unknownRaw];

    const recovered = await runtime.handleRequest('recover', { accountId: '1001' });
    assert.equal(recovered.replay.gap, 'DY_GAP_HISTORY');
    assert.equal(recovered.replay.cache, 0);
    assert.equal(events.some((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.bridgeId === unknownId)), false);
    const seeded = events.find((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.bridgeId === unknownId));
    assert.ok(seeded);
    assert.equal(runtime.bridge.contains(unknownId, '1001'), true);
    assert.equal(runtime.bridge.state.accounts['1001'].seen.includes(unknownId), true);
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.bridgeId === unknownId), false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('newer unseen cache above a known conversation watermark is replayed normally', async () => {
  const directory = await temporaryDir();
  try {
    await preseedBridgeForCacheReplay(directory, {
      conversations: [bridgeRecord({
        bridgeId: 'DY-' + 'b'.repeat(24),
        conversationId: 'thread-1',
        conversationShortId: '7001',
        serverMessageId: '800',
        sequence: '50',
      })],
    });
    const cacheState = { messages: [] };
    const { runtime, events } = await startSeededCacheReplayRuntime(directory, cacheState);
    const newerRaw = cachedReplayRow({
      msgId: '301',
      indexInConversationV2: '60',
      createTime: '1700000060',
      content: JSON.stringify({ text: 'newer-unseen' }),
    });
    const newerId = expectedCachedReplayId(newerRaw);
    cacheState.messages = [newerRaw];

    const checked = await runtime.handleRequest('check');
    assert.equal(checked.replay.cache, 1);
    const ordinary = events.find((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.bridgeId === newerId));
    assert.ok(ordinary);
    assert.equal(events.some((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.bridgeId === newerId)), false);
    assert.equal(runtime.bridge.state.accounts['1001'].seen.includes(newerId), false);
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.bridgeId === newerId), true);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('durable pending bridge records replay before cache watermark filtering', async () => {
  const directory = await temporaryDir();
  try {
    const pending = bridgeRecord({
      bridgeId: 'DY-' + 'c'.repeat(24),
      conversationId: 'thread-pending',
      conversationShortId: '7003',
      serverMessageId: '900',
      sequence: '70',
      text: 'pending-durable',
    });
    await preseedBridgeForCacheReplay(directory, { pending: [pending] });
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'messages'
      && event.messages.some((message) => message.bridgeId === pending.bridgeId)));
    const replayed = events.find((event) => event.type === 'messages'
      && event.messages.some((message) => message.bridgeId === pending.bridgeId));
    assert.equal(replayed.replay, true);
    assert.equal(replayed.baselineOnly, false);
    assert.equal(replayed.messages.find((message) => message.bridgeId === pending.bridgeId).text,
      'pending-durable');
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.bridgeId === pending.bridgeId), true);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('server recovery uses bounded low-level history and stranger snapshots', async () => {
  const directory = await temporaryDir();
  try {
    const im = {
      messageCalls: [],
      strangerCalls: [],
      async getMessages(options) {
        this.messageCalls.push(options);
        return {
          statusCode: 0,
          statusMsg: '',
          hasMore: false,
          cursor: '11',
          direction: 'newer',
          messages: [{
            senderUid: '4444',
            threadId: 'thread-1',
            msgId: '501',
            indexInConversationV2: '1',
            createTime: '1700000001',
            msgType: 7,
            content: JSON.stringify({ text: 'anchor-again' }),
          }, {
            senderUid: '4444',
            threadId: 'thread-1',
            msgId: '900',
            indexInConversationV2: '9',
            createTime: '1700000009',
            msgType: 7,
            content: JSON.stringify({ text: 'server-newer' }),
          }],
        };
      },
      async getRecentStrangerMessages(options) {
        this.strangerCalls.push(options);
        const second = this.strangerCalls.length > 1;
        return {
          statusCode: 0,
          statusMsg: '',
          hasMore: false,
          nextStrangerVersion: second ? '11' : '10',
          messages: [{
            conversationId: 'stranger-thread',
            conversationShortId: '8001',
            version: second ? '9' : '8',
            badgeCount: 1,
            messages: [{
              senderUid: '5555',
              threadId: 'stranger-thread',
              msgId: second ? '902' : '901',
              indexInConversationV2: second ? '2' : '1',
              createTime: second ? '1700000011' : '1700000010',
              msgType: 7,
              content: JSON.stringify({ text: second ? 'stranger-newer' : 'stranger-seed' }),
            }],
          }],
        };
      },
    };
    const fake = fakeSdk({ im });
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-1',
      conversationShortId: '7001',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '500',
      indexInConversationV2: '1',
      createTime: '1700000001',
      text: 'known',
      messageType: 7,
      content: { kind: 'text', text: 'known' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages' && !event.replay));

    const checked = await runtime.handleRequest('check');
    assert.equal(im.messageCalls.length, 1);
    assert.equal(im.messageCalls[0].conversationShortId, '7001');
    assert.equal(im.messageCalls[0].count, BRIDGE_LIMITS.maxHistoryPageSize);
    assert.equal(im.messageCalls[0].cursor, '1');
    assert.equal(im.strangerCalls.length, 1);
    assert.equal(im.strangerCalls[0].inboxType, 1);
    assert.equal(checked.replay.history, 1);
    assert.equal(checked.replay.stranger, 0);
    assert.equal(checked.replay.complete, false);
    assert.equal(checked.replay.gap, 'DY_GAP_STRANGER');
    const history = events.find((event) => event.type === 'messages'
      && event.messages.some((message) => message.text === 'server-newer'));
    assert.ok(history);
    assert.equal(history.baselineOnly, false);
    assert.equal(events.some((event) => event.type === 'messages'
      && event.messages.some((message) => message.text === 'anchor-again')), false);
    const strangerSeed = events.find((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.text === 'stranger-seed'));
    assert.ok(strangerSeed);
    assert.equal(runtime.bridge.state.accounts['1001'].strangerCursors.latest, '10');
    assert.equal(
      runtime.bridge.state.accounts['1001'].conversations['thread-1'].cursor,
      '11',
    );

    const checkedAgain = await runtime.handleRequest('check');
    assert.equal(checkedAgain.replay.stranger, 1);
    assert.equal(checkedAgain.replay.complete, false);
    assert.equal(checkedAgain.replay.gap, 'DY_GAP_STRANGER');
    const strangerNewer = events.find((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.text === 'stranger-newer'));
    assert.ok(strangerNewer);
    assert.equal(runtime.bridge.state.accounts['1001'].strangerCursors.latest, '11');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('history recovery stops on a non-advancing cursor and keeps an explicit gap', async () => {
  const directory = await temporaryDir();
  try {
    const im = {
      calls: [],
      async getMessages(options) {
        this.calls.push(options);
        return {
          statusCode: 0,
          statusMsg: '',
          hasMore: true,
          cursor: '2',
          direction: 'newer',
          messages: this.calls.length === 1 ? [{
            senderUid: '4444',
            threadId: 'thread-1',
            msgId: '950',
            indexInConversationV2: '1',
            createTime: '1700000011',
            msgType: 7,
            content: JSON.stringify({ text: 'one-page' }),
          }] : [],
        };
      },
      async getRecentStrangerMessages() {
        return {
          statusCode: 0, statusMsg: '', hasMore: false,
          nextStrangerVersion: '0', messages: [],
        };
      },
    };
    const fake = fakeSdk({ im });
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-1',
      conversationShortId: '7001',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '600',
      indexInConversationV2: '1',
      createTime: '1700000002',
      text: 'known',
      messageType: 7,
      content: { kind: 'text', text: 'known' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages' && !event.replay));

    const checked = await runtime.handleRequest('check');
    assert.equal(im.calls.length, 2);
    assert.equal(checked.replay.complete, false);
    assert.equal(checked.replay.gap, 'DY_GAP_CONVERSATION');
    assert.equal(runtime.status().recovery.complete, false);
    assert.equal(runtime.status().recovery.gap, 'DY_GAP_CONVERSATION');
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('missing per-conversation watermark seeds a bounded baselineOnly snapshot', async () => {
  const directory = await temporaryDir();
  try {
    const im = {
      calls: [],
      async getMessages(options) {
        this.calls.push(options);
        return {
          statusCode: 0,
          statusMsg: '',
          hasMore: true,
          cursor: '50',
          direction: 'newer',
          messages: [{
            senderUid: '4444',
            threadId: 'thread-seed',
            msgId: '960',
            indexInConversationV2: '5',
            createTime: '1700000012',
            msgType: 7,
            content: JSON.stringify({ text: 'old-seed' }),
          }],
        };
      },
      async getRecentStrangerMessages() {
        return {
          statusCode: 0, statusMsg: '', hasMore: false,
          nextStrangerVersion: '0', messages: [],
        };
      },
    };
    const fake = fakeSdk({ im });
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-seed',
      conversationShortId: '7301',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '700',
      createTime: '1700000003',
      text: 'no-index-live',
      messageType: 7,
      content: { kind: 'text', text: 'no-index-live' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages' && !event.replay));

    const checked = await runtime.handleRequest('check');
    assert.equal(im.calls.length, 1);
    assert.equal(Object.hasOwn(im.calls[0], 'cursor'), false);
    assert.equal(checked.replay.complete, false);
    assert.equal(checked.replay.gap, 'DY_GAP_HISTORY');
    assert.equal(checked.replay.history, 0);
    const seed = events.find((event) => event.type === 'messages'
      && event.baselineOnly === true
      && event.messages.some((message) => message.text === 'old-seed'));
    assert.ok(seed);
    assert.equal(events.some((event) => event.type === 'messages'
      && event.baselineOnly === false
      && event.messages.some((message) => message.text === 'old-seed')), false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('storage capacity closes the owned connection and requires explicit recovery', async () => {
  const directory = await temporaryDir();
  try {
    let over = false;
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({
      dataDir: directory,
      fake,
      storageProbe: async () => ({ bytes: over ? 10_000 : 10, messages: 1, conversations: 1 }),
      storageLimits: { maxDbBytes: 1000 },
    });
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-capacity',
      conversationShortId: '7200',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '776',
      indexInConversationV2: '6',
      createTime: '1700000006',
      text: 'kept-pending',
      messageType: 7,
      content: { kind: 'text', text: 'kept-pending' },
    });
    await waitFor(() => events.some((event) => event.type === 'messages'
      && event.messages.some((message) => message.text === 'kept-pending')));

    over = true;
    fake.created.client.emit('message.private', {
      type: 'message.private',
      senderUid: '3333',
      threadId: 'thread-capacity',
      conversationShortId: '7200',
      conversationType: 1,
      inboxType: 0,
      serverMessageId: '777',
      indexInConversationV2: '7',
      createTime: '1700000007',
      text: 'too-much',
      messageType: 7,
      content: { kind: 'text', text: 'too-much' },
    });
    await waitFor(() => fake.created.logouts > 0);
    assert.equal(runtime.bridge.pendingRecords('1001')
      .some((record) => record.text === 'kept-pending'), true);
    const status = runtime.status();
    assert.equal(status.capacitySuspended, true);
    assert.equal(status.baseline.initialized, true);
    assert.equal(status.baseline.complete, true);
    assert.equal(status.recovery.complete, false);
    assert.equal(status.recovery.gap, 'DY_STORAGE_CAPACITY');
    assert.ok(events.some((event) => event.type === 'status'
      && event.reasonCode === 'DY_STORAGE_CAPACITY'));

    over = false;
    const recovered = await runtime.handleRequest('recover', { accountId: '1001' });
    assert.equal(recovered.started, true);
    assert.equal(runtime.status().capacitySuspended, false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('gate validator accepts only fixed HTTP/WS endpoints and read operations', () => {
  const now = Date.now();
  const descriptor = {
    transport: 'http',
    protocol: 'https:',
    host: 'imdesktop.douyin.com',
    pathname: '/passport/token/beat/web/',
    port: '',
    method: 'POST',
    requestKey: 'dy-1-abcdefabcdefabcdefabcdef',
    expiresAt: now + 20_000,
  };
  const valid = validateDouyinGateRequest(descriptor, { now });
  assert.equal(valid.kind, 'control');
  assert.equal(validateDouyinGateRequest({ ...descriptor, requestKey: 'dy-default-clock' }).kind, 'control');
  assert.throws(() => validateDouyinGateRequest({
    ...descriptor,
    requestKey: 'dy-restore-qr',
    pathname: '/passport/web/get_qrcode/',
    method: 'GET',
  }, { now, restoreOnly: true }), (error) => error.code === 'DY_PATH_REJECTED');

  assert.throws(() => validateDouyinGateRequest({
    transport: 'http',
    protocol: 'https:',
    host: 'imdesktop.douyin.com',
    pathname: '/evil',
    method: 'GET',
    requestKey: 'dy-2-abcdef',
    expiresAt: now + 20_000,
  }, { now }), (error) => error.code === 'DY_PATH_REJECTED');

  assert.throws(() => validateDouyinGateRequest({
    transport: 'http',
    protocol: 'https:',
    host: 'imapi3-normal.zijieapi.com',
    pathname: '/v1/conversation/list',
    method: 'POST',
    binary: true,
    meta: { cmd: 301, endpoint: '/v1/conversation/list' },
    requestKey: 'dy-3-abcdef',
    expiresAt: now + 20_000,
  }, { now }), (error) => error.code === 'DY_BUSINESS_BLOCKED');

  const ws = validateDouyinGateRequest({
    transport: 'ws',
    protocol: 'wss:',
    host: 'frontier100-normal.zijieapi.com',
    pathname: '/ws/v2',
    port: '',
    requestKey: 'dy-ws-4',
    expiresAt: now + 20_000,
  }, { now });
  assert.equal(ws.kind, 'control');
});

test('worker fetch gate asks the coordinator before dispatch and blocks restore QR', async () => {
  const descriptors = [];
  const coordinate = {
    async run(descriptor, task) {
      descriptors.push(descriptor);
      const result = await task(new AbortController().signal);
      return result.value;
    },
  };
  const gate = createDouyinNetworkGate({
    coordinate,
    fetchImpl: async () => new Response('ok', { status: 200 }),
    restoreOnly: true,
  });
  const response = await gate.fetch(
    'https://imdesktop.douyin.com/passport/token/beat/web/',
    { method: 'POST' },
    {},
  );
  assert.equal(await response.text(), 'ok');
  assert.equal(descriptors.length, 1);
  assert.equal(descriptors[0].transport, 'http');
  assert.equal(descriptors[0].host, 'imdesktop.douyin.com');

  await assert.rejects(() => gate.fetch(
    'https://imdesktop.douyin.com/passport/web/get_qrcode/',
    { method: 'GET' },
    {},
  ), (error) => error instanceof DouyinRequestError && error.code === 'DY_PATH_REJECTED');
  assert.equal(descriptors.length, 1);

  await assert.rejects(() => gate.fetch(
    'https://evil.example.com/passport/token/beat/web/',
    { method: 'POST' },
    {},
  ), (error) => error.code === 'DY_HOST_REJECTED');
});

test('credential fingerprint ignores timestamps and volatile cookies but tracks real auth changes', async () => {
  const directory = await temporaryDir();
  try {
    const original = storedAccount();
    await writeStoredAccount(directory, '1001', original);
    const file = path.join(directory, 'douyin', 'session', 'accounts', '1001', 'account.json');
    const reloaded = JSON.parse(await fs.readFile(file, 'utf8'));
    const base = credentialFingerprintFromAccount(original);
    assert.match(base, /^[a-f0-9]{64}$/);
    assert.equal(credentialFingerprintFromAccount(reloaded), base);

    const timestampOnly = JSON.parse(JSON.stringify(original));
    timestampOnly.session.verifiedAt = '2027-07-07T07:07:07.000Z';
    timestampOnly.session.cookies = timestampOnly.session.cookies.replace('volatile-device', 'new-device');
    timestampOnly.session.desktopTicketGuard.binding.tsSignRee = 'new-binding-time';
    timestampOnly.meta.updatedAt = '2027-07-07T07:07:07.000Z';
    timestampOnly.meta.createdAt = '2025-01-01T00:00:00.000Z';
    assert.equal(credentialFingerprintFromAccount(timestampOnly), base);

    const newSession = JSON.parse(JSON.stringify(original));
    newSession.session.cookies = newSession.session.cookies.replace('stable-session', 'replacement-session');
    assert.notEqual(credentialFingerprintFromAccount(newSession), base);

    const newGuard = JSON.parse(JSON.stringify(original));
    newGuard.session.desktopTicketGuard.privateKey = 'replacement-private-key';
    assert.notEqual(credentialFingerprintFromAccount(newGuard), base);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('pre-online restore loads the selected saved session fingerprint for the gate', async () => {
  const directory = await temporaryDir();
  try {
    const account = storedAccount();
    const expected = credentialFingerprintFromAccount(account);
    await writeStoredAccount(directory, '1001', account);
    let installedGate = null;
    const descriptors = [];
    const coordinate = {
      async run(descriptor, task) {
        descriptors.push(descriptor);
        const result = await task(new AbortController().signal);
        return result.value;
      },
    };
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({
      dataDir: directory,
      fake,
      coordinate,
      networkInstaller: (gate) => {
        installedGate = gate;
        return () => {};
      },
      fetchImpl: async () => new Response('ok', { status: 200 }),
    });
    await runtime.handleRequest('recover', { accountId: '1001' });
    assert.ok(installedGate);
    const response = await installedGate.fetch(
      'https://imdesktop.douyin.com/passport/token/beat/web/',
      { method: 'POST' },
      {},
    );
    assert.equal(await response.text(), 'ok');
    assert.equal(descriptors[0].credentialVersion, expected);
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    const online = events.find((event) => event.type === 'login'
      && event.login.state === 'online');
    assert.equal(online.credentialVersion, expected);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('stale online processing cannot publish after a new login generation starts', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake });
    await runtime.handleRequest('loginStart');
    const staleAccount = fake.created.account;
    const staleClient = fake.created.client;
    staleAccount.uid = '1001';
    staleAccount.imUid = '2002';
    staleAccount.state = 'online';
    staleClient.emit('system.online', { platformUid: '1001' });
    await runtime.handleRequest('loginStart');
    await tick();
    assert.equal(events.some((event) => event.type === 'login'
      && event.login.state === 'online' && event.accountId === '1001'), false);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('only network lifecycle actions may rotate the active recovery workflow', () => {
  assert.equal(isNetworkWorkflowAction('loginStart'), true);
  assert.equal(isNetworkWorkflowAction('recover'), true);
  assert.equal(isNetworkWorkflowAction('check'), true);
  assert.equal(isNetworkWorkflowAction('ack'), false);
  assert.equal(isNetworkWorkflowAction('loginInspect'), false);
  assert.equal(isNetworkWorkflowAction('stop'), false);
});

test('bridge limits are explicit and small enough for crash recovery', () => {
  assert.equal(BRIDGE_LIMITS.maxPending, 500);
  assert.ok(BRIDGE_LIMITS.maxFileBytes <= 2 * 1024 * 1024);
  assert.ok(BRIDGE_LIMITS.maxCacheMessages <= 200);
});

test('vendor build renders a self-contained network module and rejects outside paths', async () => {
  const source = renderRoostNetworkModule();
  assert.match(source, /\.\.\/\.\.\/douyin-network-gate\.js/);
  assert.equal(source.includes('p1/request-gate'), false);
  const directory = await temporaryDir('dy-build-');
  try {
    const plugin = path.join(directory, 'media-parser');
    await fs.mkdir(plugin, { recursive: true });
    const accepted = await validateVendorOutputPath({
      pluginDir: plugin,
      vendorDir: path.join(plugin, 'vendor', 'douyin'),
    });
    assert.equal(accepted.vendorDir, path.join(plugin, 'vendor', 'douyin'));
    await assert.rejects(() => validateVendorOutputPath({
      pluginDir: plugin,
      vendorDir: path.join(directory, 'outside'),
    }), /strict child/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('conversation recovery watermark follows exact indices despite timestamp order', async () => {
  const directory = await temporaryDir();
  try {
    const store = new DouyinBridgeStore({
      filePath: path.join(directory, 'worker-bridge.json'),
    });
    const initial = bridgeRecord({ sequence: '9007199254740993', sentAt: 2000 });
    await store.rememberConversations('1001', [initial]);
    await store.rememberConversations('1001', [
      bridgeRecord({ sequence: '9007199254740994', sentAt: 1000 }),
      bridgeRecord({ sequence: '9007199254740992', sentAt: 3000 }),
      bridgeRecord({ sequence: '', sentAt: 4000 }),
    ]);
    const readSequence = () => store.account('1001').conversations['thread-1'].watermark.sequence;
    assert.equal(readSequence(), '9007199254740994');
    await store.rememberConversationMeta('1001', {
      conversationId: 'thread-1',
      watermark: { sequence: '9007199254740995', sentAt: 500 },
    });
    assert.equal(readSequence(), '9007199254740995');
    await store.rememberConversationMeta('1001', {
      conversationId: 'thread-1',
      watermark: { sequence: '9007199254740994', sentAt: 5000 },
    });
    assert.equal(readSequence(), '9007199254740995');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('account local state resolves only a validated per-account IM path', async () => {
  const directory = await temporaryDir();
  try {
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({
      dataDir: directory,
      fake,
      cacheReader: async () => ({ status: 'ok', messages: [] }),
    });
    await runtime.handleRequest('loginStart');
    const firstLocalState = fake.created.clientOptions.localState;
    assert.equal(Object.keys(firstLocalState).includes('accountDir'), true);
    assert.throws(() => firstLocalState.accountDir, (error) => error.code === 'DY_IDENTITY_MISSING');
    fake.created.account.uid = '0';
    assert.throws(() => firstLocalState.accountDir, (error) => error.code === 'DY_IDENTITY_MISSING');
    fake.created.account.uid = '../escape';
    assert.throws(() => firstLocalState.accountDir, (error) => error.code === 'DY_IDENTITY_MISSING');
    fake.created.account.uid = '1001';
    assert.equal(
      firstLocalState.accountDir,
      path.join(directory, 'douyin', 'im-state', '1001'),
    );

    fake.created.account.imUid = '2002';
    fake.created.account.state = 'online';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));

    await runtime.handleRequest('loginStart');
    const secondLocalState = fake.created.clientOptions.localState;
    assert.notEqual(secondLocalState, firstLocalState);
    assert.throws(() => secondLocalState.accountDir, (error) => error.code === 'DY_IDENTITY_MISSING');
    fake.created.account.uid = '2001';
    assert.equal(
      secondLocalState.accountDir,
      path.join(directory, 'douyin', 'im-state', '2001'),
    );
    assert.equal(
      firstLocalState.accountDir,
      path.join(directory, 'douyin', 'im-state', '1001'),
    );
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('account switch reads only its per-account cache and never relabels old rows', async () => {
  const directory = await temporaryDir();
  try {
    const calls = [];
    const cacheReader = async (file) => {
      calls.push(file);
      if (file === path.join(directory, 'douyin', 'im-state', '1001', 'im-state.sqlite')) {
        return {
          status: 'ok',
          messages: [{
            senderUid: '3333',
            threadId: 'thread-private-1001',
            conversationShortId: '7001',
            conversationType: 1,
            inboxType: 0,
            msgId: '111111111111111111',
            indexInConversationV2: '11',
            createTime: '1700000100',
            msgType: 7,
            content: JSON.stringify({ text: 'private-1001' }),
          }],
          stats: { messages: 1, conversations: 1 },
        };
      }
      return { status: 'ok', messages: [], stats: { messages: 0, conversations: 0 } };
    };
    const fake = fakeSdk();
    const { runtime, events } = workerRuntime({ dataDir: directory, fake, cacheReader });

    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '1001';
    fake.created.account.imUid = '2002';
    fake.created.client.emit('system.online', { platformUid: '1001' });
    await waitFor(() => events.some((event) => event.type === 'baseline'));
    assert.equal(calls[0], path.join(directory, 'douyin', 'im-state', '1001', 'im-state.sqlite'));
    assert.ok(events.some((event) => event.type === 'messages'
      && event.messages.some((message) => message.text === 'private-1001')));

    await runtime.handleRequest('loginLogout');
    const switchedAt = events.length;
    await runtime.handleRequest('loginStart');
    fake.created.account.state = 'online';
    fake.created.account.uid = '2001';
    fake.created.account.imUid = '2003';
    fake.created.client.emit('system.online', { platformUid: '2001' });
    await waitFor(() => events.slice(switchedAt).some((event) => event.type === 'baseline'));

    assert.equal(calls[calls.length - 1], path.join(directory, 'douyin', 'im-state', '2001', 'im-state.sqlite'));
    assert.equal(calls.includes(path.join(directory, 'douyin', 'im-state', 'im-state.sqlite')), false);
    assert.equal(events.slice(switchedAt).some((event) => event.type === 'messages'
      && event.messages.some((message) => message.text === 'private-1001')), false);
    assert.equal(runtime.bridge.pendingRecords('2001').length, 0);
    await runtime.close();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
