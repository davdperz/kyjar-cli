import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import semver from 'semver';

function yarnVersions(lock) {
  const versions = new Map();
  let descriptors = [];
  for (const line of lock.split(/\r?\n/)) {
    if (/^\S/.test(line) && !line.startsWith('#')) {
      descriptors = [];
      const key = line.match(/^(.+):\s*$/)?.[1];
      if (!key || key === '__metadata') continue;
      // Classic quotes individual descriptors; modern Yarn can quote a whole group.
      const keys = key.match(/"(?:[^"\\]|\\.)*"|[^,]+/g) ?? [];
      descriptors = keys.flatMap(item => {
        const value = item.trim();
        return value.startsWith('"') ? JSON.parse(value).split(/, (?=@?[^ ,]+@)/) : [value];
      });
    } else {
      const match = /^ {2}version(?::\s*|\s+)"?([^"\s]+)"?\s*$/.exec(line);
      if (match) for (const descriptor of descriptors) versions.set(descriptor, match[1]);
    }
  }
  return versions;
}

function pnpmDirectVersions(lock, importer) {
  // Standard pnpm v9 importer entries use a nested specifier/version pair.
  // Non-registry and unsupported layouts remain covered by manifest range checks.
  const versions = new Map();
  let active = false;
  let section = false;
  let name = null;
  let specifier = null;
  let importers = false;
  const key = value => value.trim().replace(/^['"]|['"]$/g, '');
  for (const line of lock.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      importers = line.trim() === 'importers:';
      active = false;
      section = false;
      continue;
    }
    if (!importers) continue;
    const project = /^ {2}(\S.*):\s*$/.exec(line);
    if (project) {
      active = key(project[1]) === importer;
      section = false;
      continue;
    }
    if (!active) continue;
    if (/^ {4}\S/.test(line)) {
      section = /^ {4}(?:dependencies|devDependencies|optionalDependencies):\s*$/.test(line);
      continue;
    }
    if (!section) continue;
    const dependency = /^ {6}(\S.*):\s*$/.exec(line);
    if (dependency) {
      name = key(dependency[1]);
      specifier = null;
      continue;
    }
    const spec = /^ {8}specifier:\s*(.+)$/.exec(line);
    if (spec) specifier = key(spec[1]);
    const version = /^ {8}version:\s*(.+)$/.exec(line);
    if (version && name && specifier !== null) {
      const expected = key(version[1]).split('(')[0];
      if (semver.valid(expected)) versions.set(`${name}@${specifier}`, expected);
    }
  }
  return versions;
}

function readPackage(directory, name, boundary) {
  if (!/^(@[\w.-]+\/)?[\w.-]+$/.test(name) || name.split('/').some(part => part === '.' || part === '..')) {
    return null;
  }

  for (let folder = directory; inside(boundary, folder); folder = dirname(folder)) {
    if (basename(folder) !== 'node_modules') {
      const file = join(folder, 'node_modules', name, 'package.json');
      if (existsSync(file)) {
        const path = realpathSync(file);
        return { path, manifest: JSON.parse(readFileSync(path, 'utf8')) };
      }
    }
    if (folder === boundary || folder === dirname(folder)) break;
  }
  return null;
}

function inside(root, folder) {
  const path = relative(root, folder);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

function inspectGraph(directory, root, versions, directVersionsOnly = false) {
  const project = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const visited = new Set();
  const problems = new Set();
  const queue = [{ folder: directory, manifest: project, label: '.', direct: true }];

  for (const { folder, manifest, label, direct } of queue) {
    // External links are checked as direct installations without auditing their separate dependency trees.
    if (!inside(root, folder)) continue;
    const required = { ...(direct ? manifest.devDependencies : {}), ...manifest.dependencies };
    for (const [name, range] of Object.entries({ ...required, ...manifest.optionalDependencies })) {
      const optional = Object.hasOwn(manifest.optionalDependencies ?? {}, name);
      const installed = readPackage(folder, name, root);
      if (!installed) {
        if (!optional) problems.add(`missing dependency: ${label} → ${name}`);
        continue;
      }

      const version = installed.manifest.version;
      const expected = (!directVersionsOnly || direct) && (versions?.get(`${name}@${range}`) ?? versions?.get(`${name}@npm:${range}`));
      if (expected && expected !== version) {
        problems.add(`lockfile mismatch: ${label} → ${name} (installed ${version ?? 'unknown'}, expected ${expected})`);
      } else if (typeof range === 'string' && semver.validRange(range) && !semver.satisfies(version, range)) {
        problems.add(`version mismatch: ${label} → ${name} (installed ${version ?? 'unknown'}, declared ${range})`);
      }
      if (!visited.has(installed.path)) {
        visited.add(installed.path);
        queue.push({ folder: dirname(installed.path), manifest: installed.manifest, label: name, direct: false });
      }
    }
  }
  return { installed: visited.size, problems: [...problems].sort() };
}

export function inspectInstalled(directory, lockRoot, manager) {
  const root = resolve(lockRoot);
  const filename = manager === 'pnpm' ? 'pnpm-lock.yaml' : 'yarn.lock';
  const lock = readFileSync(join(root, filename), 'utf8');
  if (manager === 'yarn' && ['.pnp.cjs', '.pnp.js'].some(file => existsSync(join(root, file)))) {
    throw new Error('Yarn Plug’n’Play is not supported. This check needs the node_modules linker.');
  }
  if (!existsSync(join(directory, 'node_modules')) && !existsSync(join(root, 'node_modules'))) {
    throw new Error('No node_modules installation found.');
  }

  if (manager === 'yarn') {
    const versions = yarnVersions(lock);
    if (!versions.size && lock.split(/\r?\n/).some(line =>
      /^\S.*:\s*$/.test(line) && !/^(?:#|__metadata:)/.test(line))) {
      throw new Error('No supported package versions could be read from yarn.lock.');
    }
    return inspectGraph(directory, root, versions);
  }

  const installedLock = join(root, 'node_modules', '.pnpm', 'lock.yaml');
  const importer = relative(root, directory).split(sep).join("/") || ".";
  const inventory = inspectGraph(directory, root, pnpmDirectVersions(lock, importer), true);
  if (!existsSync(installedLock)) {
    return { ...inventory, incomplete: 'pnpm installation lock not found in node_modules/.pnpm. A custom store or hoisted layout may be in use.' };
  }
  const normalized = value => value.replace(/\r\n/g, '\n').trim();
  if (normalized(lock) !== normalized(readFileSync(installedLock, 'utf8'))) {
    inventory.problems.push('pnpm-lock.yaml differs from the lock recorded in node_modules/.pnpm.');
  }
  return inventory;
}
