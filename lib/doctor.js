import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import semver from 'semver';
import { findExecutables, projectVenvs, readVenv } from './environment.js';
import { pythonScript, runJson } from './dependencies.js';
import { readProject } from './project.js';
import { checkRequirements, inspectRuntime } from './runtime.js';

const nodeFiles = ['package.json', '.nvmrc', '.node-version', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];
const pythonFiles = ['pyproject.toml', '.python-version', 'requirements.txt', '.venv/pyvenv.cfg', 'venv/pyvenv.cfg'];
const composeFiles = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

function hasAny(directory, files) {
  return files.some(file => existsSync(join(directory, file)));
}

function probe(file, args) {
  if (!file) return null;
  const result = spawnSync(file, args, { encoding: 'utf8', timeout: 5000, windowsHide: true });
  return result.status === 0 ? (result.stdout || result.stderr).trim() : null;
}

function pythonSpecifiers(value) {
  const constraints = value.replace(/^\s*\((.*)\)\s*$/, '$1').split(',');
  const comparators = [];
  for (const constraint of constraints) {
    const parsed = /^(~=|===|==|!=|<=|>=|<|>)\s*(\d+(?:\.\d+){0,2})(\.\*)?$/.exec(constraint.trim());
    if (!parsed) return null;
    const [, op, numeric, wildcard] = parsed;
    const parts = numeric.split('.').map(Number);
    const padded = [...parts, 0, 0].slice(0, 3).join('.');
    if (wildcard) {
      if (!['==', '!='].includes(op) || parts.length > 2) return null;
      comparators.push({ range: `=${numeric}.x`, invert: op === '!=' });
    } else if (op === '~=') {
      if (parts.length === 1) return null;
      const upper = parts.length === 2 ? `${parts[0] + 1}.0.0` : `${parts[0]}.${parts[1] + 1}.0`;
      comparators.push({ range: `>=${padded} <${upper}` });
    } else if (op === '===') {
      comparators.push({ exact: numeric });
    } else {
      comparators.push({ range: `${['==', '!='].includes(op) ? '=' : op}${padded}`, invert: op === '!=' });
    }
  }
  return comparators;
}

function inspectPython(directory) {
  const venvs = projectVenvs(directory);
  const local = venvs.find(venv => venv.active) ?? venvs[0];
  const active = process.env.VIRTUAL_ENV && readVenv(process.env.VIRTUAL_ENV);
  const available = findExecutables('python3')[0] ?? findExecutables('python')[0];
  const interpreter = local?.python ?? active?.python ?? available?.file ?? null;
  const reported = probe(interpreter, ['--version']);
  const version = /^Python\s+(\S+)/.exec(reported ?? '')?.[1] ?? null;
  const checks = [{
    tool: 'python',
    passed: Boolean(version),
    message: version ? `Python ${version} · ${interpreter}` : 'Python interpreter unavailable.',
  }];
  if (local && !local.active) {
    checks[0].suggestion = `Activate the project environment when you need its packages: ${local.root}`;
  }
  if (!version) return { interpreter, version, venvs, checks };

  let source = '.python-version';
  try {
    const pin = join(directory, source);
    if (existsSync(pin)) {
      const expected = readFileSync(pin, 'utf8').trim();
      const supported = /^\d+(?:\.\d+){0,2}$/.test(expected);
      checks.push({
        tool: 'python',
        passed: supported && (expected === version || version.startsWith(`${expected}.`)),
        message: supported ? `Python ${version} · expected ${expected} from ${source}` : `Cannot verify ${source}: use a numeric Python version.`,
      });
    }
    source = 'pyproject.toml';
    if (existsSync(join(directory, source))) {
      const { requiresPython } = runJson(interpreter, ['-I', '-S', pythonScript, directory, '--requires-python'], { cwd: directory });
      if (requiresPython !== undefined && requiresPython !== null) {
        const constraints = typeof requiresPython === 'string' && pythonSpecifiers(requiresPython);
        const comparable = semver.valid(version) && !semver.prerelease(version);
        checks.push({
          tool: 'python',
          passed: Boolean(constraints && comparable && constraints.every(({ range, invert, exact }) =>
            exact ? version === exact : semver.satisfies(version, range) !== Boolean(invert))),
          message: constraints && comparable
            ? `Python ${version} · expected ${requiresPython} from pyproject.toml`
            : 'Cannot verify requires-python: this check supports numeric Python versions and common PEP 440 specifiers.',
        });
      }
    }
  } catch (error) {
    checks.push({ tool: 'python', passed: false, message: `Could not check ${source}: ${error.message}` });
  }
  return { interpreter, version, venvs, checks };
}

function inspectDocker(directory) {
  const files = composeFiles.filter(file => existsSync(join(directory, file)));
  const [docker] = findExecutables('docker');
  const version = probe(docker?.file, ['--version']);
  const compose = probe(docker?.file, ['compose', 'version', '--short']);
  const checks = [
    { tool: 'docker', passed: Boolean(version), message: version || 'Docker CLI unavailable.' },
    { tool: 'docker-compose', passed: Boolean(compose), message: compose ? `Docker Compose ${compose} · ${files.join(', ')}` : 'Docker Compose unavailable.' },
  ];
  return { files, version, compose, checks };
}

export function inspectDoctor(directory) {
  directory = resolve(directory);
  const tools = inspectRuntime();
  const children = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.'))
    .map(entry => join(directory, entry.name)).sort();
  const projects = [];
  for (const folder of [directory, ...children]) {
    const node = folder === directory || hasAny(folder, nodeFiles) ? readProject(folder) : null;
    const python = (hasAny(folder, pythonFiles) || readdirSync(folder).some(file => /^requirements.*\.txt$/.test(file))) ? inspectPython(folder) : null;
    const docker = hasAny(folder, composeFiles) ? inspectDocker(folder) : null;
    if (!node?.found && !python && !docker) continue;
    const checks = [
      ...(node?.found ? checkRequirements(node, tools).map(check => ({ ...check, tool: 'node-toolchain' })) : []),
      ...(python?.checks ?? []),
      ...(docker?.checks ?? []),
    ];
    projects.push({ directory: relative(directory, folder) || '.', node: node?.found ? node : null, python, docker, checks });
  }
  const exitCode = Number(projects.some(project => project.checks.some(check => !check.passed)));
  return { directory, tools, projects, exitCode };
}

export function printDoctor(report) {
  console.log('Active tools');
  for (const [tool, details] of Object.entries(report.tools)) {
    const version = details.version ?? (details.state === 'missing' ? 'missing' : 'version unavailable');
    console.log(`  ${tool.padEnd(5)} ${version}${details.path ? `  ${details.path}` : ''}`);
  }
  console.log('\nProject checks');
  if (!report.projects.length) {
    console.log('  No supported project configuration found.');
  }
  for (const project of report.projects) {
    if (project.directory !== '.' || report.projects.length > 1) console.log(`  ${project.directory}`);
    if (!project.checks.length) console.log('  No supported version requirements found.');
    for (const { passed, message, suggestion } of project.checks) {
      console.log(`  ${passed ? 'OK' : 'FAIL'}  ${message}`);
      if (suggestion) console.log(`    Next: ${suggestion}`);
    }
  }
}
