/**
 * Build the self-contained Douyin vendor tree.
 *
 * Inputs are the already-patched research/douyin-im/roost-lib and the pinned
 * node_modules used during P1. The script copies only runtime files, resolves
 * the dependency closure, dereferences pnpm links and writes a relative-only
 * provenance manifest. It never reads p1/private or user session data.
 *
 * Root should execute this once before installing the candidate:
 *   node scripts/build-douyin-sdk.mjs
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_DIR = path.resolve(SCRIPT_DIR, '..');
export const REPO_ROOT = path.resolve(PLUGIN_DIR, '..', '..');
export const SDK_DIR = path.join(REPO_ROOT, 'research', 'douyin-im');
export const SDK_LIB_DIR = path.join(SDK_DIR, 'roost-lib');
export const VENDOR_DIR = path.join(PLUGIN_DIR, 'vendor', 'douyin');
const SKIP_COPY = new Set(['.map', '.d.ts']);
const SKIP_DIRS = new Set(['node_modules', '.bin', '.git', 'coverage', '.pnpm']);
const LICENSE_RE = /^(?:license|licence|copying|notice)(?:\..*)?$/i;

export const ROOST_NETWORK_SOURCE = `import { createDouyinNetworkGate } from '../../douyin-network-gate.js';

let installedGate = null;

export class RoostNetworkGateError extends Error {
  constructor(code, options = {}) {
    super(options.message || '抖音安全网关已停止请求。');
    this.name = 'RoostNetworkGateError';
    this.code = code;
  }
}

export function installRoostNetworkGate(gateOrOptions = {}) {
  let gate = gateOrOptions;
  if (!gate || typeof gate.fetch !== 'function' || typeof gate.connect !== 'function') {
    gate = createDouyinNetworkGate(gateOrOptions);
  }
  installedGate = gate;
  return () => {
    if (installedGate === gate) installedGate = null;
  };
}

export function roostGateInstalled() {
  return installedGate !== null;
}

export async function roostFetch(url, init, meta) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.fetch(url, init, meta);
}

export async function roostConnect(options, callback) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.connect(options, callback);
}

export async function roostGuardWsSend(data, kind) {
  if (!installedGate) throw new RoostNetworkGateError('DY_GATE_NOT_INSTALLED');
  return installedGate.guardWsSend(data, kind);
}
`;

export function renderRoostNetworkModule() {
  return ROOST_NETWORK_SOURCE;
}

function comparable(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function assertInside(parent, child, label) {
  const relative = path.relative(parent, child);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} must be a strict child of ${parent}`);
  }
}

async function safeRealpath(target) {
  const real = await fs.realpath(target);
  if (comparable(real) !== comparable(target)) {
    throw new Error(`refusing redirected path: ${target} -> ${real}`);
  }
  return real;
}

export async function validateVendorOutputPath({
  pluginDir = PLUGIN_DIR,
  vendorDir = VENDOR_DIR,
} = {}) {
  const plugin = path.resolve(pluginDir);
  const output = path.resolve(vendorDir);
  assertInside(plugin, output, 'vendor output');
  if (comparable(output) === comparable(SDK_LIB_DIR)) {
    throw new Error('refusing to use the upstream roost-lib as output');
  }
  let current = plugin;
  for (const segment of path.relative(plugin, output).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let stats;
    try {
      stats = await fs.lstat(current);
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`refusing symlink/junction output ancestor: ${current}`);
    }
    const real = await safeRealpath(current);
    if (comparable(real) !== comparable(current)) {
      throw new Error(`refusing redirected output ancestor: ${current}`);
    }
  }
  return { pluginDir: plugin, vendorDir: output };
}

async function walkFiles(root) {
  const files = [];
  async function visit(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`refusing symlink in vendor input: ${full}`);
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await visit(full);
      } else if (entry.isFile()) {
        if (SKIP_COPY.has(path.extname(entry.name))) continue;
        files.push(full);
      }
    }
  }
  await visit(root);
  return files;
}

async function copyTree(source, destination) {
  const files = await walkFiles(source);
  for (const file of files) {
    const relative = path.relative(source, file);
    const target = path.join(destination, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(file, target);
  }
  return files.length;
}

async function readPackage(dir) {
  const text = await fs.readFile(path.join(dir, 'package.json'), 'utf8');
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed.name !== 'string' || !parsed.name) {
    throw new Error(`invalid package.json in ${dir}`);
  }
  return parsed;
}

async function resolvePackageDir(name, fromDir) {
  const direct = path.join(fromDir, 'node_modules', ...name.split('/'));
  try {
    const stats = await fs.stat(direct);
    if (stats.isDirectory()) {
      const real = await fs.realpath(direct);
      const pkg = await readPackage(real);
      if (pkg.name === name) return real;
    }
  } catch {
    // Fall through to Node resolution for pnpm layouts.
  }
  const require = createRequire(path.join(fromDir, '__roost_resolve__.cjs'));
  let resolved = null;
  for (const request of [name, `${name}/package.json`]) {
    try {
      resolved = require.resolve(request);
      break;
    } catch {
      // Try the next fixed resolver form.
    }
  }
  if (!resolved) throw new Error(`dependency not found: ${name} (from ${path.basename(fromDir)})`);
  let current = path.dirname(resolved);
  while (true) {
    try {
      const pkg = await readPackage(current);
      if (pkg.name === name) return fs.realpath(current);
    } catch {
      // Walk up until the package root is found.
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error(`dependency package root not found: ${name}`);
}

export async function collectDependencyGraph({ sdkDir = SDK_DIR, sdkPackage = null } = {}) {
  const rootPackage = sdkPackage || await readPackage(sdkDir);
  const graph = new Map();
  const queue = Object.keys(rootPackage.dependencies || {}).map((name) => ({ name, fromDir: sdkDir }));
  while (queue.length > 0) {
    const next = queue.shift();
    if (graph.has(next.name)) continue;
    const dir = await resolvePackageDir(next.name, next.fromDir);
    const pkg = await readPackage(dir);
    graph.set(next.name, {
      name: pkg.name,
      version: String(pkg.version || ''),
      license: String(pkg.license || pkg.licenses || ''),
      dir,
      dependencies: Object.keys(pkg.dependencies || {}),
    });
    for (const dependency of Object.keys(pkg.dependencies || {})) {
      if (!graph.has(dependency)) queue.push({ name: dependency, fromDir: dir });
    }
  }
  return graph;
}

function sanitizePackageName(name) {
  return name.replace(/^@/, '').replace(/[\\/]/g, '__').replace(/[^A-Za-z0-9._-]/g, '_');
}

async function copyLicenses(packageDir, destination) {
  const copied = [];
  const entries = await fs.readdir(packageDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !LICENSE_RE.test(entry.name)) continue;
    const target = path.join(destination, entry.name);
    await fs.copyFile(path.join(packageDir, entry.name), target);
    copied.push(entry.name);
  }
  return copied;
}

async function hashFile(file) {
  const bytes = await fs.readFile(file);
  return {
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function fileManifest(root) {
  const files = [];
  async function visit(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`symlink in vendor output: ${full}`);
      if (entry.isDirectory()) {
        await visit(full);
      } else if (entry.isFile()) {
        const relative = path.relative(root, full).split(path.sep).join('/');
        if (relative === 'PROVENANCE.json') continue;
        files.push({ path: relative, ...(await hashFile(full)) });
      }
    }
  }
  await visit(root);
  return files;
}

export async function buildDouyinVendor({
  sdkDir = SDK_DIR,
  sdkLibDir = SDK_LIB_DIR,
  vendorDir = VENDOR_DIR,
  pluginDir = PLUGIN_DIR,
} = {}) {
  await validateVendorOutputPath({ pluginDir, vendorDir });
  const libStats = await fs.stat(sdkLibDir).catch(() => null);
  if (!libStats?.isDirectory()) {
    throw new Error(`patched SDK directory is missing: ${sdkLibDir}`);
  }
  const rootPackage = await readPackage(sdkDir);
  const graph = await collectDependencyGraph({ sdkDir, sdkPackage: rootPackage });

  const parent = path.dirname(vendorDir);
  await fs.mkdir(parent, { recursive: true });
  const temp = path.join(parent, `.douyin-build-${randomUUID()}`);
  await fs.rm(temp, { recursive: true, force: true });
  await fs.mkdir(temp, { recursive: true, mode: 0o700 });

  try {
    await copyTree(sdkLibDir, temp);
    await fs.writeFile(path.join(temp, 'roost-network.mjs'), ROOST_NETWORK_SOURCE, 'utf8');
    await fs.copyFile(path.join(sdkDir, 'LICENSE'), path.join(temp, 'LICENSE'));
    if (await fs.stat(path.join(sdkDir, 'THIRD_PARTY_NOTICES.md')).catch(() => null)) {
      await fs.copyFile(
        path.join(sdkDir, 'THIRD_PARTY_NOTICES.md'),
        path.join(temp, 'THIRD_PARTY_NOTICES.md'),
      );
    }
    await fs.copyFile(path.join(sdkDir, 'package.json'), path.join(temp, 'package.json'));

    const licenseRoot = path.join(temp, 'licenses');
    await fs.mkdir(licenseRoot, { recursive: true });
    const dependencies = [];
    for (const entry of [...graph.values()].sort((left, right) => left.name.localeCompare(right.name))) {
      const namePath = entry.name.split('/');
      const target = path.join(temp, 'node_modules', ...namePath);
      await fs.mkdir(target, { recursive: true });
      await copyTree(entry.dir, target);
      const licenseDir = path.join(licenseRoot, sanitizePackageName(entry.name));
      await fs.mkdir(licenseDir, { recursive: true });
      const licenses = await copyLicenses(entry.dir, licenseDir);
      dependencies.push({
        name: entry.name,
        version: entry.version,
        license: entry.license,
        path: `node_modules/${entry.name}`,
        licenses,
      });
    }

    const files = await fileManifest(temp);
    const provenance = {
      schemaVersion: 1,
      sdk: {
        name: rootPackage.name,
        version: rootPackage.version,
        license: rootPackage.license,
        source: 'research/douyin-im/roost-lib',
        packageJsonSha256: (await hashFile(path.join(sdkDir, 'package.json'))).sha256,
      },
      generatedNetworkModule: 'roost-network.mjs',
      dependencies,
      files,
    };
    await fs.writeFile(
      path.join(temp, 'PROVENANCE.json'),
      `${JSON.stringify(provenance, null, 2)}\n`,
      'utf8',
    );

    const existing = await fs.stat(vendorDir).catch(() => null);
    if (existing) await fs.rm(vendorDir, { recursive: true, force: true });
    await fs.rename(temp, vendorDir);
    return provenance;
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function main() {
  const manifest = await buildDouyinVendor();
  process.stdout.write(`${JSON.stringify({
    vendor: 'vendor/douyin',
    sdk: manifest.sdk,
    dependencies: manifest.dependencies.map((entry) => `${entry.name}@${entry.version}`),
    files: manifest.files.length,
  }, null, 2)}\n`);
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invoked) {
  main().catch((error) => {
    process.stderr.write(`build-douyin-sdk failed: ${error?.message || error}\n`);
    process.exitCode = 1;
  });
}
