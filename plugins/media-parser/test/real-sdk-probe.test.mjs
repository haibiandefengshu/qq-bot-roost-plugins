import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeDouyinRuntime } from '../douyin-runtime-probe.mjs';

const version = process.versions.node.split('.').map(Number);
const supported = version[0] > 22 || (version[0] === 22 && version[1] >= 5);
const sdkEntry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'douyin', 'index.js');

test('the delivered Douyin SDK imports using bundled dependencies without platform requests', {
  skip: !supported && 'Douyin worker requires Node >=22.5 and node:sqlite',
}, async (context) => {
  let sqlite;
  try {
    sqlite = await import('node:sqlite');
  } catch {
    context.skip('node:sqlite is unavailable in this Node build');
    return;
  }
  if (typeof sqlite.DatabaseSync !== 'function') {
    context.skip('node:sqlite DatabaseSync is unavailable in this Node build');
    return;
  }
  const result = await probeDouyinRuntime(sdkEntry);
  assert.equal(result.code, 'DY_OK', JSON.stringify(result));
  assert.equal(result.sqliteAvailable, true);
  assert.equal(result.sdkExports.createClient, true);
  assert.equal(result.sdkExports.Client, true);
  assert.equal(result.sdkExports.Account, true);
});
