import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const vendor = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'douyin');
const upstream = process.argv[2] ? path.resolve(process.argv[2]) : null;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function walk(root, relative = '', result = new Map()) {
  for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Symlink: ${relative}/${entry.name}`);
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' && root === vendor) throw new Error('Forbidden runtime node_modules');
      await walk(root, rel, result);
    } else if (entry.isFile()) {
      const bytes = await fs.readFile(path.join(root, rel));
      result.set(rel, { path: rel, bytes: bytes.length, sha256: digest(bytes) });
    } else throw new Error(`Unexpected entry: ${rel}`);
  }
  return result;
}
function equalRecord(actual, expected, label) {
  if (!actual || !expected || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
    throw new Error(`Hash mismatch: ${label}`);
  }
}
const actual = await walk(vendor);
const provenance = JSON.parse(await fs.readFile(path.join(vendor, 'PROVENANCE.json'), 'utf8'));
const patches = JSON.parse(await fs.readFile(path.join(vendor, 'PATCHES.json'), 'utf8'));
if (provenance.schemaVersion !== 2 || patches.schemaVersion !== 2) throw new Error('Unexpected provenance schema');
if (actual.size !== provenance.files.length + 1) throw new Error(`File count mismatch ${actual.size}/${provenance.files.length + 1}`);
const covered = new Set(['PROVENANCE.json']);
for (const file of provenance.files) {
  if (covered.has(file.path)) throw new Error(`Duplicate manifest path: ${file.path}`);
  equalRecord(actual.get(file.path), file, file.path);
  covered.add(file.path);
}
for (const file of actual.keys()) if (!covered.has(file)) throw new Error(`Unlisted file: ${file}`);
equalRecord(actual.get('PATCHES.json'), provenance.sdk.patchManifest, 'patch manifest');
if (actual.get('package.json')?.sha256 !== provenance.sdk.packageJsonSha256) throw new Error('SDK package hash mismatch');
equalRecord(actual.get('pnpm-lock.yaml'), provenance.sdk.dependencyLock, 'dependency lock');
equalRecord(actual.get('runtime-deps/BUILD.json'), provenance.sdk.dependencyBuild, 'dependency build');
const build = JSON.parse(await fs.readFile(path.join(vendor, 'runtime-deps', 'BUILD.json'), 'utf8'));
for (const entry of [...build.bundles, ...build.dependencies]) {
  const rel = entry.output ?? entry.path;
  equalRecord(actual.get(rel), entry, `bundled dependency ${rel}`);
}

const touched = new Set();
for (const entry of patches.changed) {
  const rel = String(entry.delivered.path).replace(/^vendor\/douyin\//, '');
  if (touched.has(rel) || !entry.reason) throw new Error(`Duplicate/unreasoned patch: ${rel}`);
  equalRecord(actual.get(rel), entry.delivered, rel);
  touched.add(rel);
  if (upstream) {
    const original = await fs.readFile(path.join(upstream, entry.original.path));
    equalRecord({ bytes: original.length, sha256: digest(original) }, entry.original, entry.original.path);
  }
}
for (const entry of patches.generated) {
  const rel = String(entry.delivered.path).replace(/^vendor\/douyin\//, '');
  if (touched.has(rel) || !entry.reason) throw new Error(`Duplicate/unreasoned generated file: ${rel}`);
  equalRecord(actual.get(rel), entry.delivered, rel);
  touched.add(rel);
}
if (upstream) {
  for (const [rel, file] of actual) {
    if (rel === 'PROVENANCE.json' || rel === 'PATCHES.json' || touched.has(rel)) continue;
    const upstreamFile = await fs.readFile(path.join(upstream, 'lib', rel));
    equalRecord({ bytes: upstreamFile.length, sha256: digest(upstreamFile) }, file, `unchanged upstream ${rel}`);
  }
}
console.log(JSON.stringify({ files: actual.size, changed: patches.changed.length, generated: patches.generated.length, upstreamChecked: Boolean(upstream) }));
