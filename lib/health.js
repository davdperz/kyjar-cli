import { existsSync, readdirSync, statfsSync } from 'node:fs';
import { arch, cpus, freemem, platform, totalmem, uptime } from 'node:os';
import { join, resolve } from 'node:path';
import { inspectDoctor, printDoctor } from './doctor.js';
import { inspectDependencies, printDependencies } from './dependencies.js';
import { pathEntries } from './environment.js';

export function hasDependencies(directory) {
  return ['package.json', 'pyproject.toml', '.venv/pyvenv.cfg', 'venv/pyvenv.cfg'].some(
    file => existsSync(join(directory, file)),
  ) || readdirSync(directory).some(file => /^requirements.*\.txt$/.test(file));
}

export function inspectHealth(directory) {
  const doctor = inspectDoctor(directory);
  const dependencies = doctor.projects
    .map(project => resolve(directory, project.directory))
    .filter(hasDependencies)
    .map(folder => inspectDependencies(folder));
  const entries = pathEntries();
  const path = {
    total: entries.length,
    duplicates: entries.filter(entry => entry.duplicate).map(entry => entry.path),
    unavailable: entries.filter(entry => !entry.exists).map(entry => entry.path),
  };
  const exitCode = Math.max(doctor.exitCode, ...dependencies.map(report => report.exitCode), Number(path.duplicates.length > 0));
  return { directory: resolve(directory), doctor, dependencies, path, exitCode };
}

export function printHealth(report) {
  printDoctor(report.doctor);
  for (const dependencies of report.dependencies) {
    console.log(`\nDependencies · ${dependencies.directory}`);
    printDependencies(dependencies);
  }
  console.log(`\nPATH · ${report.path.total} entries, ${report.path.duplicates.length} repeated, ${report.path.unavailable.length} unavailable`);
  if (report.path.duplicates.length) console.log('  Run kyjar path to review repeated entries.');
  console.log(`\nResult: ${['checks passed', 'findings to review', 'some checks could not complete'][report.exitCode]}`);
}

function uptimeSeconds() {
  try { return Math.floor(uptime()); } catch { return null; }
}

export function inspectSystem(directory) {
  const disk = statfsSync(directory);
  const cpu = cpus();
  return {
    platform: platform(), architecture: arch(), logicalCpus: cpu.length,
    memory: { totalBytes: totalmem(), freeBytes: freemem() },
    filesystem: { totalBytes: disk.bsize * disk.blocks, availableBytes: disk.bsize * disk.bavail },
    uptimeSeconds: uptimeSeconds(),
  };
}

export function printSystem(report) {
  const gib = bytes => (bytes / 1024 ** 3).toFixed(2) + ' GiB';
  console.log(`System · ${report.platform}/${report.architecture}`);
  console.log(`  Logical CPUs: ${report.logicalCpus}`);
  console.log(`  Free memory: ${gib(report.memory.freeBytes)} / ${gib(report.memory.totalBytes)}`);
  console.log(`  Available filesystem space: ${gib(report.filesystem.availableBytes)} / ${gib(report.filesystem.totalBytes)}`);
  console.log(`  Uptime: ${report.uptimeSeconds === null ? 'unavailable' : Math.floor(report.uptimeSeconds / 3600) + ' h'}`);
}
