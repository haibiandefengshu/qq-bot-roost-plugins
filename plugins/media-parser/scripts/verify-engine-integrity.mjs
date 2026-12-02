import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXPECTED = Object.freeze({
  schemaVersion: 1,
  pluginVersion: '0.6.0',
  engineProtocolVersion: '0.1.0',
  originalArchiveSha256: 'd75f10eba41d3c202696d3da7c5c5efce1135b39401fd4cf170075e37bba9c05',
  baselineVersion: '0.4.1',
  treeFiles: 123,
  archiveFiles: 1,
  vendorFiles: 108,
  totalEntries: 124,
});

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifestPath = path.join(root, 'ENGINE-PROVENANCE.json');
const errors = [];

function fail(message) {
  errors.push(message);
}

function isSha256(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function relativePath(value) {
  if (typeof value !== 'string' || !value) return null;
  if (value.includes('\\') || value.includes('\0')) return null;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return null;
  if (path.posix.normalize(value) !== value) return null;
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  return segments;
}

function checkNoSymlink(relative) {
  const segments = relativePath(relative);
  if (!segments) return null;
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      fail(`清单路径不存在：${relative}`);
      return null;
    }
    if (stat.isSymbolicLink()) {
      fail(`不允许符号链接：${relative}`);
      return null;
    }
  }
  return current;
}

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walkEngine(dir, prefix, found) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    fail(`无法读取目录：${prefix}`);
    return;
  }
  for (const dirent of entries) {
    const relative = `${prefix}/${dirent.name}`;
    const absolute = path.join(dir, dirent.name);
    if (dirent.isSymbolicLink()) {
      fail(`不允许符号链接：${relative}`);
    } else if (dirent.isDirectory()) {
      walkEngine(absolute, relative, found);
    } else if (dirent.isFile()) {
      found.add(relative);
    } else {
      fail(`不支持的条目类型：${relative}`);
    }
  }
}

function readManifest() {
  let text;
  try {
    text = fs.readFileSync(manifestPath, 'utf8');
  } catch {
    fail('缺少 ENGINE-PROVENANCE.json。');
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    fail('ENGINE-PROVENANCE.json 不是有效 JSON。');
    return null;
  }
}

function verifyManifest(manifest) {
  if (manifest.schemaVersion !== EXPECTED.schemaVersion) {
    fail(`schemaVersion 应为 ${EXPECTED.schemaVersion}。`);
  }
  if (manifest.pluginVersion !== EXPECTED.pluginVersion) {
    fail(`pluginVersion 应为 ${EXPECTED.pluginVersion}。`);
  }
  if (manifest.engineProtocolVersion !== EXPECTED.engineProtocolVersion) {
    fail(`engineProtocolVersion 应为 ${EXPECTED.engineProtocolVersion}。`);
  }
  if (manifest.originalArchiveSha256 !== EXPECTED.originalArchiveSha256) {
    fail('originalArchiveSha256 与固定原始归档摘要不一致。');
  }
  if (manifest.baselineVersion !== EXPECTED.baselineVersion) {
    fail(`baselineVersion 应为 ${EXPECTED.baselineVersion}。`);
  }
  if (typeof manifest.baselineSource !== 'string' || !manifest.baselineSource.trim()) {
    fail('baselineSource 缺失。');
  }
  if (!Array.isArray(manifest.files)) {
    fail('files 必须是数组。');
    return { expected: new Set(), counts: null };
  }

  const seen = new Set();
  const expected = new Set();
  for (const [index, entry] of manifest.files.entries()) {
    const label = `清单第 ${index + 1} 条`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      fail(`${label} 不是对象。`);
      continue;
    }
    const relative = entry.path;
    if (!relativePath(relative)) {
      fail(`${label} 路径不安全：${String(relative)}`);
      continue;
    }
    if (relative !== 'engine.tar.gz' && !relative.startsWith('engine/')) {
      fail(`${label} 超出引擎树或原始归档范围：${relative}`);
      continue;
    }
    if (seen.has(relative)) {
      fail(`清单路径重复：${relative}`);
      continue;
    }
    seen.add(relative);
    expected.add(relative);

    if (!Number.isInteger(entry.bytes) || entry.bytes < 0) {
      fail(`${relative} 的 bytes 无效。`);
    }
    if (!isSha256(entry.sha256)) {
      fail(`${relative} 的 sha256 无效。`);
    }
    if (!isSha256(entry.baselineSha256)) {
      fail(`${relative} 的 baselineSha256 无效。`);
    }

    const absolute = checkNoSymlink(relative);
    if (!absolute) continue;
    let stat;
    try {
      stat = fs.lstatSync(absolute);
    } catch {
      fail(`清单路径不可读取：${relative}`);
      continue;
    }
    if (!stat.isFile()) {
      fail(`清单路径不是普通文件：${relative}`);
      continue;
    }
    if (stat.size !== entry.bytes) {
      fail(`${relative} 大小不符：清单 ${entry.bytes}，实际 ${stat.size}`);
    }
    let actual;
    try {
      actual = hashFile(absolute);
    } catch {
      fail(`${relative} 无法计算摘要。`);
      continue;
    }
    if (actual !== entry.baselineSha256) {
      fail(`${relative} 与 baselineSha256 不一致。`);
    }
    if (actual !== entry.sha256) {
      fail(`${relative} 与当前 sha256 不一致。`);
    }
    if (relative === 'engine.tar.gz' && actual !== EXPECTED.originalArchiveSha256) {
      fail('原始归档摘要与固定值不一致。');
    }
  }

  const tree = [...expected].filter((relative) => relative.startsWith('engine/'));
  const archive = [...expected].filter((relative) => relative === 'engine.tar.gz');
  const vendor = tree.filter((relative) => relative.startsWith('engine/vendor/'));
  const actualCounts = {
    engineTreeFiles: tree.length,
    originalArchiveFiles: archive.length,
    totalEntries: expected.size,
    vendorFiles: vendor.length,
  };

  if (actualCounts.engineTreeFiles !== EXPECTED.treeFiles) {
    fail(`引擎树应为 ${EXPECTED.treeFiles} 个文件，清单为 ${actualCounts.engineTreeFiles}。`);
  }
  if (actualCounts.originalArchiveFiles !== EXPECTED.archiveFiles) {
    fail(`原始归档应恰好 1 个文件，清单为 ${actualCounts.originalArchiveFiles}。`);
  }
  if (actualCounts.vendorFiles !== EXPECTED.vendorFiles) {
    fail(`vendor 应为 ${EXPECTED.vendorFiles} 个文件，清单为 ${actualCounts.vendorFiles}。`);
  }
  if (actualCounts.totalEntries !== EXPECTED.totalEntries) {
    fail(`清单总数应为 ${EXPECTED.totalEntries}，实际为 ${actualCounts.totalEntries}。`);
  }

  const declared = manifest.counts;
  if (!declared || typeof declared !== 'object') {
    fail('counts 缺失。');
  } else {
    for (const key of Object.keys(actualCounts)) {
      if (declared[key] !== actualCounts[key]) {
        fail(`counts.${key} 应为 ${actualCounts[key]}，实际为 ${declared[key]}。`);
      }
    }
  }

  return { expected, counts: actualCounts };
}

function verifyFilesystem(expected) {
  const actual = new Set();
  const engineDir = path.join(root, 'engine');
  let engineStat;
  try {
    engineStat = fs.lstatSync(engineDir);
  } catch {
    fail('缺少 engine/ 目录。');
    engineStat = null;
  }
  if (engineStat) {
    if (engineStat.isSymbolicLink()) fail('engine/ 不允许是符号链接。');
    else if (!engineStat.isDirectory()) fail('engine/ 不是目录。');
    else walkEngine(engineDir, 'engine', actual);
  }

  const archive = path.join(root, 'engine.tar.gz');
  try {
    const stat = fs.lstatSync(archive);
    if (stat.isSymbolicLink()) fail('engine.tar.gz 不允许是符号链接。');
    else if (!stat.isFile()) fail('engine.tar.gz 不是普通文件。');
    else actual.add('engine.tar.gz');
  } catch {
    fail('缺少 engine.tar.gz。');
  }

  for (const relative of expected) {
    if (!actual.has(relative)) fail(`缺少文件：${relative}`);
  }
  for (const relative of actual) {
    if (!expected.has(relative)) fail(`存在清单外文件：${relative}`);
  }
  return actual;
}

const manifest = readManifest();
if (manifest) {
  const { expected } = verifyManifest(manifest);
  verifyFilesystem(expected);
}

if (errors.length) {
  for (const error of errors) console.error(`[verify-engine-integrity] ${error}`);
  console.error(`[verify-engine-integrity] 失败：${errors.length} 项问题。`);
  process.exitCode = 1;
} else {
  console.log('[verify-engine-integrity] 通过：' +
    `清单 ${EXPECTED.totalEntries}/${EXPECTED.totalEntries}，` +
    `引擎树 ${EXPECTED.treeFiles}/${EXPECTED.treeFiles}，` +
    `原始归档 ${EXPECTED.archiveFiles}/${EXPECTED.archiveFiles}，` +
    `vendor ${EXPECTED.vendorFiles}/${EXPECTED.vendorFiles}。`);
}
