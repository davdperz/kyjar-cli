import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import semver from 'semver';
import { managers } from './project.js';

const windows = process.platform === 'win32';
export const toolNames = ['node', ...managers];

function executableOnPath(tool) {
  const extensions = windows ? ['.exe', '.cmd', '.bat'] : [''];
  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = resolve(folder.replace(/^"(.*)"$/, '$1'), tool + extension);
      try {
        accessSync(candidate, windows ? constants.F_OK : constants.X_OK);
        if (statSync(candidate).isFile()) return candidate;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
      }
    }
  }
  return null;
}

function readManager(tool, cwd) {
  const path = executableOnPath(tool);
  if (!path) return { version: null, path: null, state: 'missing' };

  const script = windows && /\.(cmd|bat)$/i.test(path);
  const result = spawnSync(
    script ? (process.env.ComSpec || 'cmd.exe') : path,
    script ? ['/d', '/c', `${tool}${path.slice(-4)}`, '--version'] : ['--version'],
    {
      cwd,
      env: {
        ...process.env,
        COREPACK_ENABLE_NETWORK: '0',
        COREPACK_ENABLE_AUTO_PIN: '0',
        YARN_ENABLE_NETWORK: '0',
        YARN_IGNORE_PATH: '1',
        npm_config_update_notifier: 'false',
      },
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 64 * 1024,
      windowsHide: true,
    },
  );

  const reported = result.stdout?.trim();
  const version = result.status === 0 && reported && semver.valid(reported, { includePrerelease: true });
  return { version: version ? reported.replace(/^v/, '') : null, path, state: version ? 'ok' : 'unavailable' };
}

export function inspectRuntime() {
  const cwd = mkdtempSync(join(tmpdir(), 'kyjar-probe-'));
  const tools = {
    node: { version: process.versions.node, path: process.execPath, state: 'ok' },
  };
  try {
    for (const manager of managers) tools[manager] = readManager(manager, cwd);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
  return tools;
}

export function makeSnapshot(tools) {
  return {
    schema: 1,
    platform: process.platform,
    arch: process.arch,
    tools: Object.fromEntries(toolNames.map(tool => [tool, tools[tool].version])),
  };
}

export function parseSnapshot(text) {
  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch {
    throw new Error('Invalid snapshot JSON');
  }

  if (snapshot?.schema !== 1 || typeof snapshot.platform !== 'string' || typeof snapshot.arch !== 'string') {
    throw new Error('Expected a KYJAR snapshot with schema 1');
  }
  if (!/^[a-z0-9_]{1,24}$/.test(snapshot.platform) || !/^[a-z0-9_]{1,24}$/.test(snapshot.arch)) {
    throw new Error('Invalid platform or architecture in snapshot');
  }
  for (const tool of toolNames) {
    const version = snapshot.tools?.[tool];
    if (version === null && tool !== 'node') continue;
    if (typeof version !== 'string' || !semver.valid(version)) {
      throw new Error(`Invalid ${tool} version in snapshot`);
    }
  }
  return snapshot;
}

export function checkRequirements(project, tools) {
  const results = [];
  const checked = new Set();
  for (const { tool, range, source } of project.requirements) {
    const current = tools[tool];
    checked.add(tool);
    const requirement = semver.validRange(range);
    if (!requirement) {
      results.push({ passed: false, message: `${tool}: cannot verify "${range}" from ${source}. Use a numeric version or SemVer range.` });
    } else if (current.version === null) {
      results.push({ passed: false, message: `${tool}: ${current.state === 'missing' ? 'missing from PATH' : 'version unavailable'}; expected ${range} from ${source}.` });
    } else {
      results.push({
        passed: semver.satisfies(current.version, requirement),
        message: `${tool} ${current.version} · expected ${range} from ${source}`,
      });
    }
  }

  if (!project.packageManager && project.inferredManagers.length > 1) {
    results.push({ passed: false, message: `Multiple package manager lockfiles found (${project.inferredManagers.join(', ')}). Set packageManager in package.json.` });
  }

  const [manager] = project.inferredManagers;
  if (!project.packageManager && project.inferredManagers.length === 1 && !checked.has(manager)) {
    results.push({
      passed: tools[manager].version !== null,
      message: `${manager}: ${tools[manager].version ?? 'version unavailable'} · required by the lockfile`,
    });
  }
  return results;
}
