import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  NODE_RESOLVE_CODES,
  resolveDouyinNodePath,
} from '../douyin-node-path.js';
import { createDouyinWorkerClient } from '../douyin-worker-client.js';
import { PREFLIGHT_CODES, runDouyinRuntimePreflight } from '../douyin-runtime-preflight.js';

const NODE_NAME = process.platform === 'win32' ? 'node.exe' : 'node';

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function temporaryDir(prefix = 'dy-node-path-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function makeNode(directory) {
  await fs.mkdir(directory, { recursive: true });
  const candidate = path.join(directory, NODE_NAME);
  await fs.writeFile(candidate, '');
  await fs.chmod(candidate, 0o755);
  return candidate;
}

function envWithPath(...directories) {
  return { PATH: directories.join(path.delimiter) };
}

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.stdout = { resume() {} };
    this.stderr = { resume() {} };
  }

  send(message) {
    this.messages.push(message);
    return true;
  }

  kill() {
    this.emit('exit', 0, null);
    return true;
  }
}

function fakePolicy() {
  return {
    run(input, task) {
      return task(new AbortController().signal);
    },
    async recordFailure() {},
    async recordSyncSuccess() {},
    async status() {
      return { paused: false };
    },
  };
}

test('electron execPath resolves a PATH node and preserves spaces', async () => {
  const root = await temporaryDir();
  try {
    const nodeDirectory = path.join(root, 'node runtime with spaces');
    const nodePath = await makeNode(nodeDirectory);
    const guiPath = path.join(root, 'DeepSeek Harness.exe');
    const result = resolveDouyinNodePath({
      configuredPath: '',
      execPath: guiPath,
      versions: { electron: '31.0.0' },
      env: envWithPath(path.join(root, 'empty'), nodeDirectory),
    });
    assert.equal(result.ok, true);
    assert.equal(result.nodePath, nodePath);
    assert.equal(result.source, 'path');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('ordinary Node reuses process.execPath without filesystem search', async () => {
  const result = resolveDouyinNodePath({
    configuredPath: '',
    execPath: process.execPath,
    versions: {},
    env: { PATH: '' },
  });
  assert.equal(result.ok, true);
  assert.equal(result.nodePath, process.execPath);
  assert.equal(result.source, 'self');
});

test('explicit absolute Node path takes priority over PATH', async () => {
  const root = await temporaryDir();
  try {
    const explicit = await makeNode(path.join(root, 'explicit'));
    const pathNode = await makeNode(path.join(root, 'path'));
    const result = resolveDouyinNodePath({
      configuredPath: explicit,
      execPath: path.join(root, 'electron.exe'),
      versions: { electron: '31.0.0' },
      env: envWithPath(path.dirname(pathNode)),
    });
    assert.equal(result.ok, true);
    assert.equal(result.nodePath, explicit);
    assert.equal(result.source, 'configured');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('electron runtime without any Node returns the safe missing code', async () => {
  const root = await temporaryDir();
  try {
    const result = resolveDouyinNodePath({
      configuredPath: '',
      execPath: path.join(root, 'electron.exe'),
      versions: { electron: '31.0.0' },
      env: envWithPath(path.join(root, 'empty')),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, NODE_RESOLVE_CODES.missing);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('explicit self GUI executable is rejected, not resolved through PATH', async () => {
  const root = await temporaryDir();
  try {
    const nodePath = await makeNode(path.join(root, 'node'));
    const guiPath = path.join(root, 'DeepSeek Harness.exe');
    const result = resolveDouyinNodePath({
      configuredPath: guiPath,
      execPath: guiPath,
      versions: { electron: '31.0.0' },
      env: envWithPath(path.dirname(nodePath)),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, NODE_RESOLVE_CODES.invalid);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('known GUI executables are rejected even when the caller runs under standalone Node', async () => {
  const guiPath = path.resolve('DeepSeek Harness.exe');
  const resolved = resolveDouyinNodePath({
    configuredPath: guiPath,
    execPath: process.execPath,
    versions: {},
  }, { isFile: () => true, isExecutable: () => true });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, NODE_RESOLVE_CODES.invalid);
  let spawns = 0;
  const probe = await runDouyinRuntimePreflight({
    nodePath: guiPath,
    sdkEntry: path.resolve('vendor/douyin/index.js'),
  }, { spawn() { spawns += 1; throw new Error('GUI must never be spawned'); } });
  assert.equal(probe.code, PREFLIGHT_CODES.nodePathInvalid);
  assert.equal(spawns, 0);
});

test('invalid explicit path never silently falls back to PATH Node', async () => {
  const root = await temporaryDir();
  try {
    await makeNode(path.join(root, 'path'));
    const result = resolveDouyinNodePath({
      configuredPath: path.join(root, 'missing', NODE_NAME),
      execPath: path.join(root, 'electron.exe'),
      versions: { electron: '31.0.0' },
      env: envWithPath(path.join(root, 'path')),
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, NODE_RESOLVE_CODES.invalid);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

async function createClient({
  directory,
  nodePath,
  nodePathResolver,
  preflightCalls,
  spawnCalls,
  children,
}) {
  return createDouyinWorkerClient({
    dataDir: directory,
    nodePath,
    nodePathResolver,
    requestPolicy: fakePolicy(),
    existsSync: () => true,
    preflightRunner: async (options) => {
      preflightCalls.push(options);
      return {
        code: PREFLIGHT_CODES.ok,
        nodeVersion: '22.11.0',
        sqliteAvailable: true,
        sdkExports: { createClient: true, Client: true, Account: true, MessageEvent: true },
      };
    },
    spawnImpl(file, args, options) {
      const child = new FakeChild();
      children.push(child);
      spawnCalls.push({ file, args, options });
      return child;
    },
    workerPath: path.join(directory, 'douyin-worker.js'),
    closeTimeoutMs: 20,
  });
}

async function startWorker(client, children) {
  const promise = client.request('loginInspect');
  await tick();
  const child = children[0];
  assert.ok(child);
  child.emit('message', { type: 'ready' });
  await tick();
  const request = child.messages.find((message) => message.type === 'request');
  assert.ok(request);
  child.emit('message', {
    type: 'reply',
    id: request.id,
    ok: true,
    value: { state: 'idle', login: { state: 'idle' } },
  });
  await promise;
  return child;
}

test('worker client reuses the resolved PATH Node for preflight and IPC child', async () => {
  const root = await temporaryDir();
  const children = [];
  const spawnCalls = [];
  const preflightCalls = [];
  const resolved = path.join(root, 'Program Files', 'nodejs', 'node.exe');
  const guiPath = path.join(root, 'DeepSeek Harness.exe');
  const client = await createClient({
    directory: root,
    nodePath: '',
    nodePathResolver: ({ configuredPath }) => {
      assert.equal(configuredPath, '');
      return { ok: true, nodePath: resolved, source: 'path' };
    },
    preflightCalls,
    spawnCalls,
    children,
  });
  try {
    const result = await client.preflight();
    assert.equal(result.code, PREFLIGHT_CODES.ok);
    assert.equal(preflightCalls.length, 1);
    assert.equal(preflightCalls[0].nodePath, resolved);
    await startWorker(client, children);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].file, resolved);
    assert.notEqual(spawnCalls[0].file, guiPath);
    assert.equal(spawnCalls[0].options.windowsHide, true);
    assert.equal(spawnCalls[0].options.shell, false);
  } finally {
    const closing = client.close();
    await tick();
    children[0]?.emit('exit', 0, null);
    await closing;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('worker client reports missing Node and never spawns', async () => {
  const root = await temporaryDir();
  const children = [];
  const spawnCalls = [];
  const preflightCalls = [];
  const client = await createClient({
    directory: root,
    nodePath: '',
    nodePathResolver: () => ({ ok: false, code: NODE_RESOLVE_CODES.missing }),
    preflightCalls,
    spawnCalls,
    children,
  });
  try {
    const result = await client.preflight();
    assert.equal(result.code, PREFLIGHT_CODES.nodePathMissing);
    assert.equal(preflightCalls.length, 0);
    await assert.rejects(
      client.request('loginInspect'),
      (error) => error.code === NODE_RESOLVE_CODES.missing,
    );
    assert.equal(spawnCalls.length, 0);
    assert.equal(children.length, 0);
  } finally {
    await client.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
