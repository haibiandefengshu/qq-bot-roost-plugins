import fs from 'node:fs';
import path from 'node:path';

export const NODE_RESOLVE_CODES = Object.freeze({
  ok: 'DY_OK',
  missing: 'DY_NODE_PATH_MISSING',
  invalid: 'DY_NODE_PATH_INVALID',
});

const GUI_EXECUTABLE_NAMES = new Set([
  'electron',
  'electron.exe',
  'deepseek harness',
  'deepseek harness.exe',
  'deepseek-harness',
  'deepseek-harness.exe',
]);
const WINDOWS_NODE_NAMES = Object.freeze(['node.exe', 'nodejs.exe']);
const POSIX_NODE_NAMES = Object.freeze(['node', 'nodejs']);
const MAX_PATH_LENGTH = 4096;
const MAX_SEARCH_DIRECTORIES = 64;

function defaultIsFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function defaultIsExecutable(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function compareKey(value, platform) {
  const text = path.resolve(String(value ?? ''));
  return platform === 'win32' ? text.toLowerCase() : text;
}

function baseName(value) {
  return path.basename(String(value ?? '')).toLowerCase();
}

function invalidPath(value) {
  const text = String(value ?? '');
  return !text || text.length > MAX_PATH_LENGTH || /[\u0000\r\n]/.test(text);
}

export function isElectronLikeRuntime({
  execPath = process.execPath,
  versions = process.versions,
} = {}) {
  const electron = versions && typeof versions.electron === 'string'
    ? versions.electron.trim() : '';
  if (electron) return true;
  return GUI_EXECUTABLE_NAMES.has(baseName(execPath));
}

function resolveConfigured(configuredPath, context, deps) {
  const text = String(configuredPath ?? '').trim();
  if (!text) return null;
  if (invalidPath(text) || !path.isAbsolute(text)) {
    return { ok: false, code: NODE_RESOLVE_CODES.invalid };
  }
  const sameGui = context.guiRuntime
    && compareKey(text, context.platform) === compareKey(context.execPath, context.platform);
  const guiName = GUI_EXECUTABLE_NAMES.has(baseName(text));
  if (sameGui || guiName) {
    return { ok: false, code: NODE_RESOLVE_CODES.invalid };
  }
  if (!deps.isFile(text) || !deps.isExecutable(text)) {
    return { ok: false, code: NODE_RESOLVE_CODES.invalid };
  }
  return { ok: true, nodePath: text, source: 'configured' };
}

function searchPath(context, deps) {
  const raw = context.env && typeof context.env.PATH === 'string'
    ? context.env.PATH : '';
  if (!raw) return { ok: false, code: NODE_RESOLVE_CODES.missing };
  const names = context.platform === 'win32' ? WINDOWS_NODE_NAMES : POSIX_NODE_NAMES;
  const seen = new Set();
  let visited = 0;
  for (const segment of raw.split(path.delimiter)) {
    if (visited >= MAX_SEARCH_DIRECTORIES) break;
    if (!segment) continue;
    visited += 1;
    if (invalidPath(segment) || !path.isAbsolute(segment)) continue;
    const key = compareKey(segment, context.platform);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const name of names) {
      const candidate = path.join(segment, name);
      if (compareKey(candidate, context.platform)
        === compareKey(context.execPath, context.platform)) continue;
      if (!deps.isFile(candidate) || !deps.isExecutable(candidate)) continue;
      return { ok: true, nodePath: candidate, source: 'path' };
    }
  }
  return { ok: false, code: NODE_RESOLVE_CODES.missing };
}

export function resolveDouyinNodePath({
  configuredPath = '',
  execPath = process.execPath,
  platform = process.platform,
  env = process.env,
  versions = process.versions,
} = {}, dependencies = {}) {
  const deps = {
    isFile: typeof dependencies.isFile === 'function'
      ? dependencies.isFile : defaultIsFile,
    isExecutable: typeof dependencies.isExecutable === 'function'
      ? dependencies.isExecutable : defaultIsExecutable,
  };
  const executable = typeof execPath === 'string' ? execPath : '';
  const guiRuntime = isElectronLikeRuntime({ execPath: executable, versions });
  const configured = resolveConfigured(configuredPath, {
    execPath: executable,
    platform,
    guiRuntime,
  }, deps);
  if (configured) return configured;
  if (invalidPath(executable) || !path.isAbsolute(executable)) {
    return { ok: false, code: NODE_RESOLVE_CODES.invalid };
  }
  if (!guiRuntime) {
    return { ok: true, nodePath: executable, source: 'self' };
  }
  return searchPath({ execPath: executable, platform, env }, deps);
}

export default resolveDouyinNodePath;
