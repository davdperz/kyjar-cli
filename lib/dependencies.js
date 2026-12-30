import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findExecutables, projectVenvs, readVenv } from './environment.js';
import { inspectInstalled } from './installed-audit.js';
import { inspectNpmLock } from './npm-audit.js';

export const pythonScript = fileURLToPath(new URL('./python-audit.py', import.meta.url));

export function runJson(command, args, options, timeout = 15000) {
  const result = spawnSync(command, args, { ...options, encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') throw new Error(`The dependency inventory exceeded ${timeout / 1000} seconds`);
    throw result.error;
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    const detail = result.stderr?.trim();
    throw new Error(detail || 'Could not read the dependency inventory');
  }
}

function npmProblems(directory, filename) {
  const inventory = inspectNpmLock(directory, filename);
  if (inventory) return inventory;

  const [npm] = findExecutables('npm');
  if (!npm) throw new Error('npm is missing from PATH');
  const args = ['ls', '--all', '--json', '--offline', '--ignore-scripts', '--no-update-notifier'];
  const wrapper = process.platform === 'win32' && /\.(cmd|bat)$/i.test(npm.file);
  const result = runJson(
    wrapper ? (process.env.ComSpec || 'cmd.exe') : npm.file,
    wrapper ? ['/d', '/c', `npm${npm.file.slice(-4)}`, ...args] : args,
    { cwd: directory, env: { ...process.env, npm_config_update_notifier: 'false' } },
  );
  if (result.error && result.error.code !== 'ELSPROBLEMS') throw new Error(result.error.summary ?? result.error.code);
  return { installed: null, problems: [...new Set(result.problems ?? [])] };
}

function dependencyLock(directory) {
  const hasManifest = existsSync(join(directory, 'package.json'));
  if (!hasManifest) return null;
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  const declaredManager = /^(npm|pnpm|yarn)@/.exec(manifest.packageManager ?? '')?.[1];
  for (let folder = directory; ; folder = dirname(folder)) {
    const locks = [
      ['npm', ['npm-shrinkwrap.json', 'package-lock.json']],
      ['pnpm', ['pnpm-lock.yaml']],
      ['yarn', ['yarn.lock']],
    ].flatMap(([manager, files]) => {
      // The npm inventory uses lock paths relative to its own package root.
      if ((manager === 'npm' && folder !== directory) || (declaredManager && manager !== declaredManager)) return [];
      const filename = files.find(file => existsSync(join(folder, file)));
      return filename ? [{ manager, filename, root: folder }] : [];
    });
    if (locks.length) return locks;
    if (existsSync(join(folder, '.git')) || folder === dirname(folder)) return null;
  }
}

export function inspectDependencies(directory, explicitVenv) {
  directory = resolve(directory);
  const audits = [];
  const locks = dependencyLock(directory);
  if (locks?.length > 1) {
    audits.push({ kind: 'JavaScript', error: 'Multiple package-manager lockfiles found. Declare packageManager in package.json.' });
  } else if (locks?.length) {
    const [{ manager, filename, root }] = locks;
    try {
      const inventory = manager === 'npm' ? npmProblems(directory, filename) : inspectInstalled(directory, root, manager);
      const commands = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --immutable (modern) or yarn install --frozen-lockfile (Classic)' };
      audits.push({
        kind: manager,
        lockfile: filename,
        ...inventory,
        suggestion: inventory.problems.length ? `Review the findings, then reinstall from the lockfile with ${commands[manager]}.` : null,
      });
    } catch (error) {
      audits.push({ kind: manager, lockfile: filename, error: error.message });
    }
  }

  const [venv] = explicitVenv ? [readVenv(explicitVenv)] : projectVenvs(directory);
  if (explicitVenv && !venv) throw new Error(`No Python virtual environment found at ${explicitVenv}`);
  const hasPython = venv || existsSync(join(directory, 'pyproject.toml')) || readdirSync(directory).some(file => /^requirements.*\.txt$/.test(file));
  if (hasPython) {
    try {
      if (!venv?.available) throw new Error('No usable project .venv or venv found. Supply --venv for a different location.');
      const result = runJson(venv.python, ['-I', '-S', pythonScript, directory, venv.root], { cwd: directory }, 45000);
      audits.push({
        kind: 'Python',
        environment: venv.root,
        installed: result.installed,
        sources: result.sources,
        candidates: result.complete ? result.candidates : [],
        incomplete: result.complete ? undefined : 'Could not establish the full declared list. No removal candidates reported.',
        suggestion: result.complete && result.candidates.length
          ? 'Check whether the project imports the candidates before removing any package.'
          : null,
      });
    } catch (error) {
      audits.push({ kind: 'Python', error: error.message });
    }
  }

  const incomplete = !audits.length || audits.some(audit => audit.error || audit.incomplete);
  const findings = audits.reduce((total, audit) => total + (audit.problems?.length ?? audit.candidates?.length ?? 0), 0);
  return { directory, audits, findings, exitCode: incomplete ? 2 : Number(findings > 0) };
}

export function printDependencies(report) {
  if (!report.audits.length) {
    console.log('No supported JavaScript lockfile or Python project environment found in this directory.');
  }
  for (const audit of report.audits) {
    console.log(`${audit.kind} dependencies`);
    if (audit.error) {
      console.log(`  Could not complete ${audit.kind} audit: ${audit.error}`);
      continue;
    }
    if (audit.kind === 'Python') {
      console.log(`  ${audit.installed} installed distributions in ${audit.environment}`);
      for (const { name, version } of audit.candidates) console.log(`  REVIEW  ${name} ${version}`);
      if (!audit.incomplete && !audit.candidates.length) console.log('  No undeclared top-level packages found.');
    } else {
      if (audit.installed !== null) console.log(`  Inspected ${audit.installed} local package directories against ${audit.lockfile}.`);
      for (const problem of audit.problems) console.log(`  ${problem}`);
      if (!audit.incomplete && !audit.problems.length) console.log('  No discrepancies found.');
    }
    if (audit.incomplete) console.log(`  ${audit.incomplete}`);
    if (audit.suggestion) console.log(`  Next: ${audit.suggestion}`);
  }
}
