import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

const windows = process.platform === 'win32';

function isType(path, predicate) {
  try {
    return predicate(statSync(path));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) return false;
    throw error;
  }
}

export function pathEntries() {
  const variable = process.env.PATH;
  const seen = new Set();
  return (variable ? variable.split(delimiter) : []).map(raw => {
    const path = resolve(raw.replace(/^"(.*)"$/, '$1') || '.');
    const key = windows ? path.toLowerCase() : path;
    const duplicate = seen.has(key);
    seen.add(key);
    return { path, duplicate, exists: isType(path, stat => stat.isDirectory()) };
  });
}

export function findExecutables(tool, entries = pathEntries()) {
  const extensions = windows
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean)
    : [''];
  const matches = [];
  for (const { path, duplicate, exists } of entries) {
    if (duplicate || !exists) continue;
    for (const extension of extensions) {
      const file = join(path, tool + extension);
      if (!isType(file, stat => stat.isFile())) continue;
      try {
        accessSync(file, windows ? constants.F_OK : constants.X_OK);
        matches.push({ file, target: realpathSync(file) });
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
      }
    }
  }
  return matches;
}

export function readVenv(path) {
  const root = resolve(path);
  const config = join(root, 'pyvenv.cfg');
  if (!isType(config, stat => stat.isFile())) return null;
  const configText = readFileSync(config, 'utf8');
  const version = /^version\s*=\s*(.+)$/im.exec(configText)?.[1]?.trim();
  const python = join(root, windows ? 'Scripts/python.exe' : 'bin/python');
  return {
    root,
    version,
    python,
    available: isType(python, stat => stat.isFile()),
    active: Boolean(process.env.VIRTUAL_ENV
      && isType(resolve(process.env.VIRTUAL_ENV), stat => stat.isDirectory())
      && realpathSync(process.env.VIRTUAL_ENV) === realpathSync(root)),
  };
}

export function projectVenvs(directory) {
  return ['.venv', 'venv'].map(name => readVenv(join(directory, name))).filter(Boolean);
}
