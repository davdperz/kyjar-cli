import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/kyjar.js', import.meta.url));

function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'kyjar-test-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, PATH: '' },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

test('doctor checks inherited declarations and stops at the repository boundary', context => {
  const parent = fixture(context);
  const repo = join(parent, 'repo');
  const app = join(repo, 'app');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(app);
  writeFileSync(join(parent, '.nvmrc'), '1\n');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ engines: { node: '>=20' } }));
  writeFileSync(join(app, '.node-version'), `${process.versions.node}\n`);

  const compatible = run('doctor', '--dir', app);
  assert.equal(compatible.status, 0, compatible.stderr + compatible.stdout);
  assert.match(compatible.stdout, /OK.*engines\.node/);
  assert.match(compatible.stdout, /OK.*\.node-version/);
  assert.doesNotMatch(compatible.stdout, /\.nvmrc/);

  writeFileSync(join(app, '.node-version'), '99\n');
  const incompatible = run('doctor', '--dir', app);
  assert.equal(incompatible.status, 1, incompatible.stderr);
  assert.match(incompatible.stdout, /FAIL.*expected 99.*\.node-version/);
});

test('snapshot omits local paths and diff detects a version discrepancy', context => {
  const path = join(fixture(context), 'ci.json');
  const capture = run('snapshot', '-o', path);
  assert.equal(capture.status, 0, capture.stderr);
  const json = readFileSync(path, 'utf8');
  assert.ok(!json.includes(process.execPath));
  const snapshot = JSON.parse(json);
  assert.deepEqual(Object.keys(snapshot), ['schema', 'platform', 'arch', 'tools']);
  assert.deepEqual(snapshot.tools, { node: process.versions.node, npm: null, pnpm: null, yarn: null });
  assert.equal(run('diff', path).status, 0);
  assert.equal(run('snapshot', '-o', path).status, 2);

  snapshot.tools.node = '99.0.0';
  writeFileSync(path, JSON.stringify(snapshot));
  const comparison = run('diff', path);
  assert.equal(comparison.status, 1, comparison.stderr);
  assert.match(comparison.stdout, /DIFF.*node.*99\.0\.0/);

  delete snapshot.tools.pnpm;
  writeFileSync(path, JSON.stringify(snapshot));
  assert.equal(run('diff', path).status, 2);
});

test('doctor distinguishes a project pin from a missing manager', context => {
  const directory = fixture(context);
  mkdirSync(join(directory, '.git'));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    packageManager: 'pnpm@10.0.0+sha512.abc123',
  }));
  const result = run('doctor', '--dir', directory);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /FAIL.*pnpm: missing from PATH.*10\.0\.0.*packageManager/);
  assert.doesNotMatch(result.stdout, /abc123/);
});

test('path shows precedence, duplicate directories and unavailable directories', context => {
  const root = fixture(context);
  const first = join(root, 'first');
  const second = join(root, 'second');
  mkdirSync(first);
  mkdirSync(second);
  const windows = process.platform === 'win32';
  const suffix = windows ? '.exe' : '';
  const delimiter = windows ? ';' : ':';
  for (const folder of [first, second]) {
    writeFileSync(join(folder, 'kyjar-demo' + suffix), '', { mode: 0o755 });
  }
  const result = spawnSync(process.execPath, [cli, 'path', 'kyjar-demo'], {
    env: { ...process.env, PATH: [first, second, first, join(root, 'gone')].join(delimiter) },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /duplicate/);
  assert.match(result.stdout, /gone \(unavailable\)/);
  assert.match(result.stdout, /FIRST.*first.*kyjar-demo/);
  assert.match(result.stdout, /LATER.*second.*kyjar-demo/);
});

test('env distinguishes a venv directory from an available interpreter', context => {
  const root = fixture(context);
  const venv = join(root, '.venv');
  mkdirSync(venv);
  writeFileSync(join(venv, 'pyvenv.cfg'), 'version = 3.12.0\n');
  const result = run('env', '--dir', root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\.venv.*Python 3\.12\.0.*interpreter unavailable/);
});

test('deps audits a modern npm installation without invoking npm', context => {
  const root = fixture(context);
  const locked = join(root, 'node_modules', 'locked');
  const extra = join(locked, 'node_modules', '@test', 'extra 2');
  mkdirSync(extra, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    dependencies: { locked: '^1.0.0', absent: '1.0.0' },
    optionalDependencies: { skipped: '1.0.0' },
  }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3,
    packages: { 'node_modules/locked': { version: '1.1.0' } },
  }));
  writeFileSync(join(locked, 'package.json'), JSON.stringify({ name: 'locked', version: '1.0.0' }));

  const result = run('deps', '--dir', root);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.match(result.stdout, /Inspected 2 local package directories/);
  assert.match(result.stdout, /outside lockfile: node_modules\/locked\/node_modules\/@test\/extra 2/);
  assert.match(result.stdout, /lockfile mismatch: node_modules\/locked/);
  assert.match(result.stdout, /missing required dependency: absent/);
  assert.doesNotMatch(result.stdout, /skipped/);
});

test('doctor and check discover Node, Python and Compose projects together', context => {
  const root = fixture(context);
  const frontend = join(root, 'frontend');
  const backend = join(root, 'backend');
  mkdirSync(frontend);
  mkdirSync(backend);
  writeFileSync(join(frontend, 'package.json'), JSON.stringify({ engines: { node: '>=20' } }));
  writeFileSync(join(backend, '.python-version'), '3.14\n');
  writeFileSync(join(backend, 'requirements-dev.txt'), 'demo==1.0\n');
  writeFileSync(join(root, 'compose.yaml'), 'services: {}\n');
  const result = run('doctor', '--dir', root, '--json');
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, 1, result.stdout);
  assert.deepEqual(report.projects.map(project => project.directory), ['.', 'backend', 'frontend']);
  assert.deepEqual(report.projects[0].docker.files, ['compose.yaml']);
  assert.equal(report.projects[1].python.checks[0].passed, false);
  assert.equal(report.projects[2].checks[0].passed, true);
  const check = run('check', '--dir', root, '--json');
  assert.equal(check.status, 2, check.stdout);
  assert.equal(JSON.parse(check.stdout).dependencies.length, 2);
});

test('deps compares pnpm installation metadata and dependency versions', context => {
  const root = fixture(context);
  const pkg = join(root, 'node_modules', 'demo');
  const store = join(root, 'node_modules', '.pnpm');
  mkdirSync(pkg, { recursive: true });
  mkdirSync(store);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { demo: '^1.0.0' } }));
  const lock = "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      demo:\n        specifier: ^1.0.0\n        version: 1.2.0\n";
  writeFileSync(join(root, 'pnpm-lock.yaml'), lock);
  writeFileSync(join(store, 'lock.yaml'), lock);
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'demo', version: '1.2.0' }));
  const clean = run('deps', '--dir', root, '--json');
  assert.equal(clean.status, 0, clean.stdout);
  assert.equal(JSON.parse(clean.stdout).audits[0].installed, 1);
  writeFileSync(join(store, 'lock.yaml'), lock.replace('version: 1.2.0', 'version: 1.1.0'));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'demo', version: '1.1.0' }));
  const changed = run('deps', '--dir', root, '--json');
  assert.equal(changed.status, 1, changed.stdout);
  const problems = JSON.parse(changed.stdout).audits[0].problems;
  assert.ok(problems.some(problem => problem.includes('lockfile mismatch')));
  assert.ok(problems.some(problem => problem.includes('differs from the lock')));
});

test('deps recognizes classic and modern Yarn locks and reports Plug’n’Play as incomplete', context => {
  const root = fixture(context);
  const pkg = join(root, 'node_modules', '@example', 'demo');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { '@example/demo': '^1.0.0' } }));
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@example/demo', version: '1.1.0' }));
  const lock = join(root, 'yarn.lock');
  for (const content of [
    '# yarn lockfile v1\n\n"@example/demo@^1.0.0", "@example/demo@^1.2.0":\n  version "1.2.0"\n',
    '__metadata:\n  version: 8\n\n"@example/demo@npm:^1.0.0, @example/demo@npm:^1.2.0":\n  version: 1.2.0\n',
  ]) {
    writeFileSync(lock, content);
    const result = run('deps', '--dir', root);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stdout, /installed 1\.1\.0, expected 1\.2\.0/);
  }
  writeFileSync(join(root, '.pnp.cjs'), 'throw new Error("do not execute")\n');
  const result = run('deps', '--dir', root, '--json');
  assert.equal(result.status, 2, result.stdout);
  assert.match(JSON.parse(result.stdout).audits[0].error, /Plug’n’Play/);
});

test('project snapshots fingerprint configuration without copying secrets and diff detects changes', context => {
  const root = fixture(context);
  const frontend = join(root, 'frontend');
  mkdirSync(frontend);
  const manifest = join(frontend, 'package.json');
  writeFileSync(manifest, JSON.stringify({ engines: { node: '>=20' }, description: 'private value' }));
  writeFileSync(join(root, '.env'), 'TOKEN=secret-value');
  const file = join(root, 'snapshot.json');
  const captured = run('snapshot', '--dir', root, '-o', file);
  assert.equal(captured.status, 0, captured.stderr);
  const contents = readFileSync(file, 'utf8');
  assert.doesNotMatch(contents, /private value|secret-value|\.env/);
  assert.equal(JSON.parse(contents).schema, 2);
  assert.equal(run('diff', file, '--dir', root).status, 0);
  writeFileSync(manifest, JSON.stringify({ engines: { node: '>=21' } }));
  const changed = run('diff', file, '--dir', root, '--json');
  assert.equal(changed.status, 1);
  assert.deepEqual(JSON.parse(changed.stdout).changes, [{ location: 'frontend/package.json', kind: 'file changed' }]);
});

test('system produces capacity JSON and online audit reports missing tools', context => {
  const root = fixture(context);
  const system = run('system', '--dir', root, '--json');
  assert.equal(system.status, 0, system.stdout);
  assert.ok(JSON.parse(system.stdout).filesystem.totalBytes > 0);
  writeFileSync(join(root, 'package-lock.json'), '{}');
  const audit = run('audit', '--dir', root, '--json');
  assert.equal(audit.status, 2, audit.stdout);
  assert.match(JSON.parse(audit.stdout).audits[0].error, /npm is unavailable/);
});
