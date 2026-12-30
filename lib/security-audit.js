import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findExecutables, projectVenvs, readVenv } from './environment.js';

function invoke(tool, args, directory) {
  const [executable] = findExecutables(tool);
  if (!executable) throw new Error(`${tool} is unavailable on PATH.`);
  const wrapper = process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable.file);
  if (wrapper && tool !== 'npm') throw new Error('Use an executable installation of the audit tool.');
  const result = spawnSync(wrapper ? (process.env.ComSpec || 'cmd.exe') : executable.file,
    wrapper ? ['/d', '/c', `npm${executable.file.slice(-4)}`, ...args] : args, {
      cwd: directory, encoding: 'utf8', timeout: 90000, maxBuffer: 8 * 1024 * 1024,
      windowsHide: true, env: { ...process.env, npm_config_update_notifier: 'false' },
    });
  if (result.error) throw new Error(result.error.code === 'ETIMEDOUT' ? 'Audit timed out.' : result.error.message);
  let data;
  try { data = JSON.parse(result.stdout); } catch { throw new Error('Audit tool did not return valid JSON. Check network and tool availability.'); }
  if (![0, 1].includes(result.status) || data.error) throw new Error('Audit provider returned an error. Check network and tool availability.');
  return data;
}

export function inspectSecurity(directory, explicitVenv, production) {
  directory = resolve(directory);
  const audits = [];
  if (['package-lock.json', 'npm-shrinkwrap.json'].some(file => existsSync(join(directory, file)))) {
    try {
      const args = ['audit', '--json', '--ignore-scripts', '--no-update-notifier'];
      if (production) args.push('--omit=dev');
      const data = invoke('npm', args, directory);
      if (!data.metadata?.vulnerabilities || typeof data.metadata.vulnerabilities.total !== 'number') throw new Error('Unsupported npm audit response.');
      audits.push({ kind: 'npm', summary: data.metadata.vulnerabilities, vulnerabilities: data.vulnerabilities ?? {} });
    } catch (error) { audits.push({ kind: 'npm', error: error.message }); }
  } else if (['pnpm-lock.yaml', 'yarn.lock'].some(file => existsSync(join(directory, file)))) {
    audits.push({ kind: 'JavaScript', error: 'Online audit currently supports npm lockfiles.' });
  }
  const venv = explicitVenv ? readVenv(explicitVenv) : projectVenvs(directory)[0];
  if (explicitVenv || venv || existsSync(join(directory, 'pyproject.toml')) || existsSync(join(directory, 'requirements.txt'))) {
    try {
      if (!venv?.available) throw new Error('Select an existing Python environment with --venv.');
      // Ask the selected interpreter for library locations without importing site or .pth files.
      const probe = spawnSync(venv.python, ['-I', '-S', '-c', 'import sysconfig,json,sys; p=sysconfig.get_paths(vars={"base":sys.argv[1],"platbase":sys.argv[1]}); print(json.dumps([p["purelib"],p["platlib"]]))', venv.root], { encoding: 'utf8', timeout: 10000 });
      if (probe.status !== 0) throw new Error('Could not locate Python site-packages.');
      const paths = [...new Set(JSON.parse(probe.stdout))];
      const result = invoke('pip-audit', ['--format', 'json', '--progress-spinner', 'off', ...paths.flatMap(path => ['--path', path])], directory);
      if (!Array.isArray(result.dependencies)) throw new Error('Unsupported pip-audit response.');
      const vulnerabilities = result.dependencies.filter(pkg => pkg.vulns?.length);
      const skipped = result.dependencies.filter(pkg => pkg.skip_reason).map(pkg => ({ name: pkg.name, reason: pkg.skip_reason }));
      audits.push({ kind: 'Python', summary: { total: vulnerabilities.reduce((n, pkg) => n + pkg.vulns.length, 0) }, vulnerabilities, skipped });
    } catch (error) { audits.push({ kind: 'Python', error: error.message }); }
  }
  const exitCode = !audits.length || audits.some(audit => audit.error || audit.skipped?.length) ? 2 : Number(audits.some(audit => audit.summary.total > 0));
  return { directory, audits, exitCode };
}

export function printSecurity(report) {
  if (!report.audits.length) console.log('No supported dependency sources found.');
  for (const audit of report.audits) {
    console.log(`${audit.kind} security audit`);
    if (audit.error) { console.log(`  Incomplete: ${audit.error}`); continue; }
    console.log(`  ${audit.summary.total} advisory findings`);
    if (audit.kind === 'npm') {
      for (const [name, count] of Object.entries(audit.summary)) if (name !== 'total') console.log(`  ${name}: ${count}`);
      for (const [name, details] of Object.entries(audit.vulnerabilities)) console.log(`  ${name} · ${details.severity}`);
    } else {
      for (const pkg of audit.vulnerabilities) console.log(`  ${pkg.name} ${pkg.version}: ${pkg.vulns.map(vuln => vuln.id).join(', ')}`);
      if (audit.skipped.length) console.log(`  ${audit.skipped.length} dependencies could not be audited.`);
    }
  }
}
