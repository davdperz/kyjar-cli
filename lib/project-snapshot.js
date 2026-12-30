import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { inspectDoctor } from './doctor.js';
import { makeSnapshot, parseSnapshot } from './runtime.js';

const files = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock',
  '.nvmrc', '.node-version', '.python-version', 'pyproject.toml', 'uv.lock', 'poetry.lock',
  'compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml', 'Dockerfile',
]);

export function captureProject(directory) {
  const root = resolve(directory);
  const doctor = inspectDoctor(root);
  const snapshot = makeSnapshot(doctor.tools);
  const project = Object.create(null);
  const folders = new Set(['.', ...doctor.projects.map(entry => entry.directory)]);
  for (const folder of folders) {
    const path = resolve(root, folder);
    const key = folder.split(sep).join('/');
    const toolchain = doctor.projects.find(entry => entry.directory === folder);
    const fingerprints = Object.create(null);
    for (const name of readdirSync(path).sort()) {
      if (!files.has(name) && !/^requirements.*\.txt$/.test(name)) continue;
      const filename = join(path, name);
      if (!existsSync(filename) || !lstatSync(filename).isFile()) continue;
      fingerprints[name] = createHash('sha256').update(readFileSync(filename)).digest('hex');
    }
    project[key] = {
      files: fingerprints,
      python: toolchain?.python?.version ?? null,
      docker: toolchain?.docker?.version ?? null,
      compose: toolchain?.docker?.compose ?? null,
    };
  }
  return { ...snapshot, schema: 2, project };
}

export function readSnapshot(text) {
  const data = JSON.parse(text);
  if (data?.schema !== 2) return parseSnapshot(text);
  parseSnapshot(JSON.stringify({ ...data, schema: 1 }));
  if (!data.project || typeof data.project !== 'object' || Array.isArray(data.project)) throw new Error('Invalid project snapshot');
  for (const [folder, record] of Object.entries(data.project)) {
    if (folder !== '.' && (!folder || folder.includes('/') || folder.includes('\\') || folder === '..')) throw new Error('Invalid project directory in snapshot');
    if (!record?.files || typeof record.files !== 'object' || Array.isArray(record.files)) throw new Error('Invalid project files in snapshot');
    for (const [name, hash] of Object.entries(record.files)) {
      if ((!files.has(name) && !/^requirements[^/\\]*\.txt$/.test(name)) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid project fingerprint');
    }
    for (const field of ['python', 'docker', 'compose']) {
      if (record[field] !== null && (typeof record[field] !== 'string' || record[field].length > 256)) throw new Error('Invalid project tool version');
    }
  }
  return data;
}

export function compareProjects(reference, current) {
  const changes = [];
  for (const folder of new Set([...Object.keys(reference), ...Object.keys(current)])) {
    const before = Object.hasOwn(reference, folder) ? reference[folder] : null;
    const after = Object.hasOwn(current, folder) ? current[folder] : null;
    if (!before || !after) {
      changes.push({ location: folder, kind: before ? 'removed project' : 'added project' });
      continue;
    }
    for (const name of new Set([...Object.keys(before.files), ...Object.keys(after.files)])) {
      if (before.files[name] !== after.files[name]) changes.push({ location: folder === '.' ? name : `${folder}/${name}`, kind: 'file changed' });
    }
    for (const tool of ['python', 'docker', 'compose']) {
      if (before[tool] !== after[tool]) changes.push({ location: `${folder} · ${tool}`, kind: 'version changed', before: before[tool], after: after[tool] });
    }
  }
  return changes;
}
