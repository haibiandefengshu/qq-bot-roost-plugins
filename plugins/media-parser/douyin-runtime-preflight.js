import { spawn as defaultSpawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isElectronLikeRuntime } from './douyin-node-path.js';

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 15_000;

export const PREFLIGHT_CODES = Object.freeze({
  ok: 'DY_OK',
  sdkMissing: 'DY_SDK_MISSING',
  sdkEntryInvalid: 'DY_SDK_ENTRY_INVALID',
  nodePathMissing: 'DY_NODE_PATH_MISSING',
  nodePathInvalid: 'DY_NODE_PATH_INVALID',
  nodeVersionUnsupported: 'DY_NODE_VERSION_UNSUPPORTED',
  sqliteUnavailable: 'DY_SQLITE_UNAVAILABLE',
  sdkImportFailed: 'DY_SDK_IMPORT_FAILED',
  sdkExportsInvalid: 'DY_SDK_EXPORTS_INVALID',
  timeout: 'DY_TIMEOUT',
  spawnFailed: 'DY_SPAWN_FAILED',
  probeFailed: 'DY_PROBE_FAILED',
  probeInvalidOutput: 'DY_PROBE_INVALID_OUTPUT',
});

export const SDK_EXPORT_KEYS = Object.freeze([
  'createClient',
  'Client',
  'Account',
  'MessageEvent',
]);

const PROBE_MARKER = 'DY_PREFLIGHT_RESULT:';
const PROBE_PATH = fileURLToPath(new URL('./douyin-runtime-probe.mjs', import.meta.url));
const ACCEPTED_PROBE_CODES = new Set([
  PREFLIGHT_CODES.ok,
  PREFLIGHT_CODES.nodeVersionUnsupported,
  PREFLIGHT_CODES.sqliteUnavailable,
  PREFLIGHT_CODES.sdkMissing,
  PREFLIGHT_CODES.sdkImportFailed,
  PREFLIGHT_CODES.sdkExportsInvalid,
]);
const OUTPUT_LIMIT = 128 * 1024;
const REQUIRED_SDK_EXPORTS = Object.freeze(['createClient', 'Client', 'Account']);

function emptySdkExports() {
  return Object.freeze(Object.fromEntries(SDK_EXPORT_KEYS.map(key => [key, false])));
}

function safeResult(code, nodeVersion = null) {
  return Object.freeze({
    code,
    nodeVersion,
    sqliteAvailable: false,
    sdkExports: emptySdkExports(),
  });
}

function safeNodeVersion(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/^v/, '');
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(normalized) ? normalized.slice(0, 64) : null;
}

function isSupportedNodeVersion(value) {
  const normalized = safeNodeVersion(value);
  if (!normalized) return false;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(normalized);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 22 || (major === 22 && minor >= 5);
}

function normalizeTimeout(value) {
  const timeout = value === undefined ? DEFAULT_PREFLIGHT_TIMEOUT_MS : value;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 120_000) {
    throw new RangeError('timeoutMs must be an integer between 1 and 120000');
  }
  return timeout;
}

function appendBounded(current, chunk) {
  const text = typeof chunk === 'string' ? chunk : String(chunk);
  if (current.length >= OUTPUT_LIMIT) return current;
  return (current + text).slice(0, OUTPUT_LIMIT);
}

function parseProbeOutput(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  let raw = null;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = lines[index].trim();
    const candidate = trimmed.startsWith(PROBE_MARKER)
      ? trimmed.slice(PROBE_MARKER.length)
      : trimmed.startsWith('{')
        ? trimmed
        : '';
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.code === 'string') {
        raw = parsed;
        break;
      }
    } catch {
      // Keep looking for the final structured probe line.
    }
  }
  if (!raw) return null;

  let code = ACCEPTED_PROBE_CODES.has(raw.code)
    ? raw.code
    : PREFLIGHT_CODES.probeInvalidOutput;
  const nodeVersion = safeNodeVersion(raw.nodeVersion);
  const sourceExports = raw.sdkExports && typeof raw.sdkExports === 'object' && !Array.isArray(raw.sdkExports)
    ? raw.sdkExports
    : {};
  const sdkExports = Object.freeze(Object.fromEntries(
    SDK_EXPORT_KEYS.map(key => [key, sourceExports[key] === true]),
  ));
  const sqliteAvailable = raw.sqliteAvailable === true;
  if (code === PREFLIGHT_CODES.ok) {
    const contradictory = !isSupportedNodeVersion(nodeVersion)
      || !sqliteAvailable
      || REQUIRED_SDK_EXPORTS.some(key => sdkExports[key] !== true);
    if (contradictory) code = PREFLIGHT_CODES.probeInvalidOutput;
  }
  return Object.freeze({
    code,
    nodeVersion,
    sqliteAvailable,
    sdkExports,
  });
}

/**
 * Run an offline, read-only runtime preflight for the fixed Douyin SDK entry.
 *
 * The caller must supply an explicit node executable and absolute SDK entry.
 * No directory discovery, network access, account loading or SDK construction
 * happens in the parent process. Results are intentionally enum/boolean-only.
 */
export function runDouyinRuntimePreflight(options = {}, dependencies = {}) {
  const { sdkEntry, nodePath } = options;
  const spawnImpl = dependencies.spawn ?? defaultSpawn;

  if (typeof sdkEntry !== 'string' || sdkEntry.trim() === '') {
    return Promise.resolve(safeResult(PREFLIGHT_CODES.sdkMissing));
  }
  if (!path.isAbsolute(sdkEntry)) {
    return Promise.resolve(safeResult(PREFLIGHT_CODES.sdkEntryInvalid));
  }
  if (typeof nodePath !== 'string' || nodePath.trim() === '') {
    return Promise.resolve(safeResult(PREFLIGHT_CODES.nodePathMissing));
  }
  if (!path.isAbsolute(nodePath)) {
    return Promise.resolve(safeResult(PREFLIGHT_CODES.nodePathInvalid));
  }
  const pathKey = value => process.platform === 'win32'
    ? path.resolve(value).toLowerCase() : path.resolve(value);
  if (isElectronLikeRuntime({ execPath: nodePath, versions: {} })
    || (isElectronLikeRuntime() && pathKey(nodePath) === pathKey(process.execPath))) {
    return Promise.resolve(safeResult(PREFLIGHT_CODES.nodePathInvalid));
  }

  let timeoutMs;
  try {
    timeoutMs = normalizeTimeout(options.timeoutMs);
  } catch (error) {
    return Promise.reject(error);
  }

  return new Promise(resolve => {
    let settled = false;
    let stdout = '';
    let timer;
    let child;

    try {
      child = spawnImpl(nodePath, [PROBE_PATH, sdkEntry], {
        cwd: path.dirname(PROBE_PATH),
        windowsHide: true,
        shell: false,
        detached: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve(safeResult(PREFLIGHT_CODES.spawnFailed));
      return;
    }

    const settle = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };

    if (child.stdout?.on) {
      child.stdout.on('data', chunk => {
        stdout = appendBounded(stdout, chunk);
      });
    }
    if (child.stderr?.on) {
      child.stderr.on('data', () => {
        // Deliberately discarded; raw SDK stderr never reaches the result.
      });
    }
    if (child.once) {
      child.once('error', () => settle(safeResult(PREFLIGHT_CODES.spawnFailed)));
      child.once('close', (exitCode, signal) => {
        if (exitCode !== 0 || signal) {
          settle(safeResult(PREFLIGHT_CODES.probeFailed));
          return;
        }
        const parsed = parseProbeOutput(stdout);
        settle(parsed ?? safeResult(PREFLIGHT_CODES.probeFailed));
      });
    } else {
      settle(safeResult(PREFLIGHT_CODES.spawnFailed));
      return;
    }

    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // A child that already exited or cannot be signalled is still our timed-out probe.
      }
      settle(safeResult(PREFLIGHT_CODES.timeout));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

export default runDouyinRuntimePreflight;
