import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const MINIMUM_NODE = [22, 5, 0];
const SDK_EXPORT_KEYS = ['createClient', 'Client', 'Account', 'MessageEvent'];
const REQUIRED_SDK_EXPORTS = ['createClient', 'Client', 'Account'];

function supportedNodeVersion(version) {
  const parts = String(version).split('.').map(part => Number.parseInt(part, 10));
  if (parts.length < 3 || parts.some(part => !Number.isSafeInteger(part) || part < 0)) return false;
  for (let index = 0; index < MINIMUM_NODE.length; index += 1) {
    if (parts[index] > MINIMUM_NODE[index]) return true;
    if (parts[index] < MINIMUM_NODE[index]) return false;
  }
  return true;
}

async function checkSqlite() {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    if (typeof DatabaseSync !== 'function') return false;
    const database = new DatabaseSync(':memory:');
    try {
      database.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
      database.prepare('INSERT INTO probe (value) VALUES (?)').run('ok');
      const row = database.prepare('SELECT value FROM probe WHERE id = 1').get();
      return Boolean(row && row.value === 'ok');
    } finally {
      database.close();
    }
  } catch {
    return false;
  }
}

function emptySdkExports() {
  return Object.fromEntries(SDK_EXPORT_KEYS.map(key => [key, false]));
}

async function inspectSdk(sdkEntry) {
  const exports = emptySdkExports();
  if (typeof sdkEntry !== 'string' || sdkEntry === '' || !path.isAbsolute(sdkEntry)) {
    return { importable: false, exports };
  }
  try {
    const module = await import(pathToFileURL(sdkEntry).href);
    for (const key of SDK_EXPORT_KEYS) exports[key] = typeof module[key] === 'function';
    return { importable: true, exports };
  } catch {
    return { importable: false, exports };
  }
}

export async function probeDouyinRuntime(sdkEntry, dependencies = {}) {
  const nodeVersion = dependencies.nodeVersion ?? process.versions.node;
  const completed = (code, sqliteAvailable, sdkExports) => ({
    code,
    nodeVersion,
    sqliteAvailable,
    sdkExports,
  });

  if (!supportedNodeVersion(nodeVersion)) {
    return completed('DY_NODE_VERSION_UNSUPPORTED', false, emptySdkExports());
  }

  const sqliteAvailable = await (dependencies.checkSqlite ?? checkSqlite)();
  if (!sqliteAvailable) {
    return completed('DY_SQLITE_UNAVAILABLE', false, emptySdkExports());
  }

  if (typeof sdkEntry !== 'string' || sdkEntry === '') {
    return completed('DY_SDK_MISSING', true, emptySdkExports());
  }
  if (!path.isAbsolute(sdkEntry)) {
    return completed('DY_SDK_ENTRY_INVALID', true, emptySdkExports());
  }

  const sdk = await (dependencies.inspectSdk ?? inspectSdk)(sdkEntry);
  if (!sdk.importable) {
    return completed('DY_SDK_IMPORT_FAILED', true, sdk.exports);
  }
  if (REQUIRED_SDK_EXPORTS.some(key => sdk.exports[key] !== true)) {
    return completed('DY_SDK_EXPORTS_INVALID', true, sdk.exports);
  }
  return completed('DY_OK', true, sdk.exports);
}

function isMainModule() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return path.resolve(invoked) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  const result = await probeDouyinRuntime(process.argv[2]);
  process.stdout.write(JSON.stringify(result) + '\n');
}
