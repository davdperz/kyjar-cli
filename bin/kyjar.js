#!/usr/bin/env node
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { inspectDependencies, printDependencies } from '../lib/dependencies.js';
import { inspectDoctor, printDoctor } from '../lib/doctor.js';
import { findExecutables, pathEntries, projectVenvs, readVenv } from '../lib/environment.js';
import { inspectRuntime, makeSnapshot, toolNames } from '../lib/runtime.js';

import { inspectHealth, printHealth, inspectSystem, printSystem } from '../lib/health.js';
import { captureProject, readSnapshot, compareProjects } from '../lib/project-snapshot.js';
import { inspectSecurity, printSecurity } from '../lib/security-audit.js';

const help = `KYJAR · Inspect development environments

  kyjar doctor [--dir <directory>]     Check Node, Python and Docker project requirements
  kyjar snapshot [--dir <directory>] [-o <file>]
                                      Capture tool versions (and optional project fingerprints)
  kyjar diff <snapshot.json> [--dir <directory>]
                                      Compare a capture with this machine or project
  kyjar path [tool ...]                Inspect PATH order and executable candidates
  kyjar env [--dir <directory>]        Inspect Python virtual environments
  kyjar deps [--dir <directory>] [--venv <directory>]
                                      Audit installed dependencies for a project
  kyjar check [--dir <directory>]      Run doctor, dependency and PATH checks together
  kyjar system [--dir <directory>]     Show CPU, memory and filesystem capacity
  kyjar audit [--dir <directory>] [--venv <directory>] [--production]
                                      Query npm / pip-audit for known vulnerabilities (online)
  kyjar --version                      Print the CLI version

  Add --json to diagnostic commands for machine-readable output.
`;

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || ['help', '--help', '-h'].includes(command)) {
    process.stdout.write(help);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    const manifest = new URL('../package.json', import.meta.url);
    console.log(JSON.parse(readFileSync(manifest, 'utf8')).version);
    return 0;
  }

  let options;
  switch (command) {
    case 'doctor':
    case 'env':
    case 'check':
    case 'system':
      options = { dir: { type: 'string' } };
      break;
    case 'deps':
      options = { dir: { type: 'string' }, venv: { type: 'string' } };
      break;
    case 'audit':
      options = { dir: { type: 'string' }, venv: { type: 'string' }, production: { type: 'boolean' } };
      break;
    case 'snapshot':
      options = { dir: { type: 'string' }, output: { type: 'string', short: 'o' } };
      break;
    case 'diff':
      options = { dir: { type: 'string' } };
      break;
    case 'path':
      options = {};
      break;
    default:
      throw new Error(`Unknown command "${command}". Run kyjar --help.`);
  }

  const { values, positionals } = parseArgs({
    args,
    options: {
      ...options,
      help: { type: 'boolean', short: 'h' },
      ...(command !== 'snapshot' ? { json: { type: 'boolean' } } : {}),
    },
    allowPositionals: command === 'diff' || command === 'path',
  });
  if (values.help) {
    process.stdout.write(help);
    return 0;
  }

  const directory = values.dir ?? process.cwd();
  if (values.dir !== undefined || ['doctor', 'env', 'deps', 'check', 'system', 'audit'].includes(command)) {
    if (!statSync(directory).isDirectory()) throw new Error(`Not a directory: ${directory}`);
  }

  if (command === 'path') {
    const entries = pathEntries();
    const tools = positionals.length ? positionals : ['node', 'npm', 'python', 'python3', 'pip', 'pip3'];
    const executables = Object.fromEntries(tools.map(tool => {
      if (!/^[\w][\w.+-]*$/.test(tool)) throw new Error(`Expected an executable name: ${tool}`);
      return [tool, findExecutables(tool, entries)];
    }));
    const suggestions = [];
    if (entries.some(entry => entry.duplicate)) {
      suggestions.push(process.env.SHELL?.endsWith('/zsh')
        ? 'For zsh, add typeset -U path PATH after your PATH setup in ~/.zshrc.'
        : 'Remove repeated entries from your shell startup configuration while keeping their first occurrence.');
    }
    if (entries.some(entry => !entry.exists)) {
      suggestions.push('Review unavailable paths in your shell configuration. Some may belong to tools or drives that are temporarily unavailable.');
    }
    if (values.json) {
      printJson({ entries, executables, suggestions });
      return 0;
    }
    console.log('PATH, in search order');
    for (const [index, entry] of entries.entries()) {
      const notes = [entry.duplicate && 'duplicate', !entry.exists && 'unavailable'].filter(Boolean);
      console.log(`  ${index + 1}. ${entry.path}${notes.length ? ` (${notes.join(', ')})` : ''}`);
    }

    console.log('\nExecutable candidates');
    for (const [tool, matches] of Object.entries(executables)) {
      console.log(`  ${tool}${matches.length ? '' : ' · missing from PATH'}`);
      for (const [index, { file, target }] of matches.entries()) {
        console.log(`    ${index === 0 ? 'FIRST' : 'LATER'}  ${file}${file === target ? '' : ` → ${target}`}`);
      }
    }
    for (const suggestion of suggestions) console.log(`  Next: ${suggestion}`);
    return 0;
  }

  if (command === 'env') {
    const python = findExecutables('python')[0]?.file ?? findExecutables('python3')[0]?.file ?? null;
    const virtualEnv = process.env.VIRTUAL_ENV || null;
    const active = virtualEnv ? readVenv(virtualEnv) : null;
    const environments = projectVenvs(directory);
    if (values.json) {
      printJson({ python, virtualEnv, active, environments });
      return 0;
    }
    console.log(`Python on PATH: ${python ?? 'missing'}`);
    if (active) {
      console.log(`VIRTUAL_ENV: ${active.root}`);
    } else {
      console.log(virtualEnv ? 'VIRTUAL_ENV does not point to a recognized environment.' : 'VIRTUAL_ENV is unset.');
    }
    for (const { root, version, available, active } of environments) {
      console.log(`  ${root} · Python ${version ?? 'unknown'}${active ? ' · active' : ''}${available ? '' : ' · interpreter unavailable'}`);
    }
    if (environments.length === 0) console.log('No .venv or venv found in this directory.');
    return 0;
  }

  if (command === 'deps') {
    const report = inspectDependencies(directory, values.venv);
    if (values.json) printJson(report);
    else printDependencies(report);
    return report.exitCode;
  }

  if (command === 'doctor') {
    const report = inspectDoctor(directory);
    if (values.json) printJson(report);
    else printDoctor(report);
    return report.exitCode;
  }

  if (command === 'check') {
    const report = inspectHealth(directory);
    if (values.json) printJson(report);
    else printHealth(report);
    return report.exitCode;
  }

  if (command === 'system') {
    const report = inspectSystem(directory);
    if (values.json) printJson(report);
    else printSystem(report);
    return 0;
  }

  if (command === 'audit') {
    const report = inspectSecurity(directory, values.venv, values.production);
    if (values.json) printJson(report);
    else printSecurity(report);
    return report.exitCode;
  }

  if (command === 'snapshot') {
    const json = JSON.stringify(values.dir !== undefined ? captureProject(directory) : makeSnapshot(inspectRuntime()), null, 2) + '\n';
    if (values.output !== undefined) {
      writeFileSync(values.output, json, { flag: 'wx' });
      console.log(`Saved ${values.output}`);
    } else {
      process.stdout.write(json);
    }
    return 0;
  }

  if (positionals.length !== 1) throw new Error('Usage: kyjar diff <snapshot.json>');
  const reference = readSnapshot(readFileSync(positionals[0], 'utf8'));
  const current = reference.schema === 2 ? captureProject(directory) : makeSnapshot(inspectRuntime());
  const changes = reference.schema === 2 ? compareProjects(reference.project, current.project) : [];
  const tools = Object.fromEntries(toolNames.map(tool => {
    const before = reference.tools[tool];
    const after = current.tools[tool];
    return [tool, { before, after, changed: before !== after }];
  }));
  const exitCode = Number(changes.length > 0 || Object.values(tools).some(tool => tool.changed));
  if (values.json) {
    printJson({
      reference: { platform: reference.platform, arch: reference.arch },
      current: { platform: current.platform, arch: current.arch },
      tools,
      changes,
      exitCode,
    });
  } else {
    console.log(`Platform  ${reference.platform}/${reference.arch} → ${current.platform}/${current.arch}`);
    for (const change of changes) console.log(`  DIFF  ${change.location} · ${change.kind}`);
    for (const [tool, { before, after, changed }] of Object.entries(tools)) {
      console.log(`  ${changed ? 'DIFF' : 'SAME'}  ${tool.padEnd(5)} ${before ?? 'unavailable'} → ${after ?? 'unavailable'}`);
    }
  }
  return exitCode;
}

try {
  process.exitCode = main();
} catch (error) {
  if (process.argv.slice(3).includes('--json')) printJson({ error: error.message, exitCode: 2 });
  else console.error(`kyjar: ${error.message}`);
  process.exitCode = 2;
}
