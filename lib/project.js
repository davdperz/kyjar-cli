import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export const managers = ['npm', 'pnpm', 'yarn'];

const lockfiles = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
};

function readOptional(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export function readProject(directory) {
  const start = resolve(directory);
  const requirements = [];
  let packageManager;
  let inferredManagers = [];
  let found = false;
  const seen = new Set();

  function addRequirement(tool, setting, range, path) {
    if (range === undefined || seen.has(setting)) return;
    if (typeof range !== 'string' || !range.trim()) {
      throw new Error(`${relative(start, path)} has an invalid ${setting}`);
    }
    seen.add(setting);
    requirements.push({ tool, range: range.trim(), source: `${relative(start, path)} (${setting})` });
  }

  for (let folder = start; ; folder = dirname(folder)) {
    const manifestPath = join(folder, 'package.json');
    const manifest = readOptional(manifestPath);
    if (manifest !== undefined) {
      found = true;
      let pkg;
      try {
        pkg = JSON.parse(manifest);
      } catch {
        throw new Error(`Invalid JSON in ${relative(start, manifestPath)}`);
      }
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
        throw new Error(`Expected an object in ${relative(start, manifestPath)}`);
      }

      addRequirement('node', 'engines.node', pkg.engines?.node, manifestPath);
      for (const manager of managers) {
        addRequirement(manager, `engines.${manager}`, pkg.engines?.[manager], manifestPath);
      }
      if (packageManager === undefined && pkg.packageManager !== undefined) {
        const match = typeof pkg.packageManager === 'string'
          && /^(npm|pnpm|yarn)@([^\s+]+)(?:\+[^\s]+)?$/.exec(pkg.packageManager);
        if (!match) {
          throw new Error(`Unsupported packageManager in ${relative(start, manifestPath)}. Use npm, pnpm or yarn with a version.`);
        }
        packageManager = match[1];
        addRequirement(packageManager, 'packageManager', match[2], manifestPath);
      }
    }

    for (const setting of ['.nvmrc', '.node-version']) {
      if (seen.has(setting)) continue;
      const path = join(folder, setting);
      const content = readOptional(path);
      if (content === undefined) continue;
      found = true;
      const version = content.split('\n').map(line => line.split('#')[0].trim()).find(Boolean);
      addRequirement('node', setting, version ?? '', path);
    }

    if (inferredManagers.length === 0) {
      inferredManagers = managers.filter(manager =>
        lockfiles[manager].some(file => existsSync(join(folder, file))));
      found ||= inferredManagers.length > 0;
    }

    if (existsSync(join(folder, '.git')) || dirname(folder) === folder) break;
  }

  return { found, requirements, packageManager, inferredManagers };
}
