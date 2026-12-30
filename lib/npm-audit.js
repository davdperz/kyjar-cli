import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function entries(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()));
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

export function inspectNpmLock(directory, filename) {
  const lock = readJson(join(directory, filename));
  if (!lock?.packages || ![2, 3].includes(lock.lockfileVersion)) return null;
  const manifest = readJson(join(directory, 'package.json'));
  if (!manifest) throw new Error('package.json could not be read');

  const installed = new Map();
  const problems = [];
  const roots = ['node_modules'];
  const visited = new Set();
  for (const [path, metadata] of Object.entries(lock.packages)) {
    if (metadata.link && /^@?[\w.-]+(?:\/[\w.-]+)*$/.test(metadata.resolved ?? '')
      && !metadata.resolved.split('/').some(part => part === '.' || part === '..')) {
      roots.push(`${metadata.resolved}/node_modules`);
    }
  }

  for (const modules of roots) {
    const folder = join(directory, modules);
    const children = entries(folder);
    if (children.length === 0) continue;
    const target = realpathSync(folder);
    if (visited.has(target)) continue;
    visited.add(target);
    for (const entry of children) {
      const prefix = `${modules}/${entry.name}`;
      const packages = entry.name.startsWith('@') && entry.isDirectory()
        ? entries(join(directory, prefix)).map(child => [`${prefix}/${child.name}`, child])
        : [[prefix, entry]];
      for (const [path, pkg] of packages) {
        let metadata;
        try {
          metadata = readJson(join(directory, path, 'package.json'));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          problems.push(`invalid package.json: ${path}`);
        }
        installed.set(path, metadata);
        if (!Object.hasOwn(lock.packages, path)) {
          problems.push(`outside lockfile: ${path}${metadata?.version ? ` (${metadata.version})` : ''}`);
        } else if (metadata === null) {
          problems.push(`missing package.json: ${path}`);
        } else {
          const expected = lock.packages[path]?.version;
          if (metadata && expected && metadata.version !== expected) {
            problems.push(`lockfile mismatch: ${path} (installed ${metadata.version ?? 'unknown'}, expected ${expected})`);
          }
        }
        if (pkg.isDirectory()) roots.push(`${path}/node_modules`);
      }
    }
  }

  const required = Object.keys(manifest.dependencies ?? {});
  for (const name of required) {
    if (Object.hasOwn(manifest.optionalDependencies ?? {}, name)) continue;
    if (!installed.has(`node_modules/${name}`)) problems.push(`missing required dependency: ${name}`);
  }
  return { installed: installed.size, problems: problems.sort() };
}
