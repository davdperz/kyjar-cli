# KYJAR CLI

A free, open-source command-line toolkit for diagnosing local development environments. Find version mismatches, inspect your PATH and virtual environments, compare project configurations, and review installed dependencies from one terminal.

Runs locally by default. No account or KYJAR server is required. The optional security audit queries the configured package registries.

## Install

Requires Node.js 20 or newer. Python 3.11+ is required for Python dependency checks. Docker and package managers are optional, depending on your project.

Download `kyjar-cli-0.5.0.tgz` from [GitHub Releases](https://github.com/Davidpa2005/kyjar-cli/releases), then run:

```sh
npm install -g ./kyjar-cli-0.5.0.tgz
kyjar --version
kyjar check
```

The archive includes its runtime dependency, so installation from the archive does not require fetching additional packages. To remove it, run `npm uninstall -g kyjar-cli`.

### Build from source

```sh
git clone https://github.com/Davidpa2005/kyjar-cli.git
cd kyjar-cli
npm ci
npm test
npm pack
npm install -g ./kyjar-cli-0.5.0.tgz
```

## Commands

| Command | Purpose |
| --- | --- |
| `kyjar check` | Run project toolchain, dependency and PATH checks together. |
| `kyjar doctor` | Check required Node, Python and Docker Compose tools in a project and its immediate subprojects. |
| `kyjar path [tools...]` | Inspect PATH search order, duplicates, inaccessible directories and executable candidates. |
| `kyjar env` | Inspect active Python and local virtual environments. |
| `kyjar deps` | Compare locally installed dependencies with the project's configuration. |
| `kyjar audit` | Request known vulnerability reports from npm or pip-audit (online). |
| `kyjar system` | Report logical CPU count, memory, filesystem capacity and uptime when available. |
| `kyjar snapshot` | Capture Node and package-manager versions, optionally including project fingerprints. |
| `kyjar diff <file>` | Compare the current environment or project with a capture. |

Use `--dir <directory>` with project commands to select another directory, and `--json` with diagnostics and diff to obtain structured results. Paths and installed package names may appear in diagnostic output; review before sharing it.

## Examples

```sh
kyjar check --dir ./my-project
kyjar path node npm python3 pip3 docker
kyjar env --dir ./backend
kyjar deps --dir ./frontend
kyjar deps --dir ./backend --venv ./backend/.venv
kyjar system --json
```

Doctor checks Node declarations in `package.json`, `.nvmrc` and `.node-version`, including inherited settings up to the Git boundary. It reads numeric SemVer requirements and identifies the package manager from its declaration or lockfile. It probes tools from PATH away from project-specific package-manager selectors. Python checks use a local virtual environment when present, check numeric `.python-version` pins and common numeric PEP 440 specifiers in `pyproject.toml`. Docker checks report CLI and Compose availability; they do not require a running daemon.

### Dependency inspection

- **npm:** checks v2/v3 lockfile entries against installed package directories, versions, package manifests and direct required runtime dependencies. Older lockfiles use an offline `npm ls` fallback.
- **pnpm:** checks dependencies reachable through `node_modules`, registry versions in standard v9 importer entries and the copy of the lockfile associated with the default virtual store. A missing store lock is reported as incomplete.
- **Yarn:** checks reachable packages and matched registry resolutions in Classic and modern lockfiles using the node_modules linker. Plug’n’Play is reported as incomplete.
- **Python:** reads package metadata directly from a selected virtual environment without processing its startup hooks. Supports static PEP 621 declarations, dependency groups and plain named requirements files. Unsupported or dynamic declarations are reported as incomplete. Undeclared top-level packages are review candidates.

These diagnostics do not remove dependencies, install tools, edit shell configuration or prove that packages are unused in source code. Review candidates before changing your environment. Complex workspaces, alternative stores and dependency protocols may need manual review.

### Security audit (optional)

```sh
kyjar audit --dir ./frontend
kyjar audit --dir ./frontend --production
kyjar audit --dir ./backend --venv ./backend/.venv
```

For npm, the audit uses `npm audit --json`; production mode excludes development dependencies. For Python, install [pip-audit](https://github.com/pypa/pip-audit) separately and ensure its executable is on PATH. KYJAR passes the selected environment's site-packages directories to it. Security providers receive dependency metadata and require network access. An unavailable provider, skipped packages or unsupported manager results in an incomplete audit. Audit findings reflect the provider's known advisories, not a complete security assessment.

### Reproduce a development environment

```sh
kyjar snapshot -o ci.json
kyjar diff ci.json
kyjar snapshot --dir ./my-project -o project.json
kyjar diff project.json --dir ./my-project
```

Without a directory, the snapshot retains the original schema 1 with Node and package-manager versions. With a directory, schema 2 also records project-relative folder names, SHA-256 fingerprints of known configuration and dependency files, plus observed Python and Docker versions. It excludes file contents and environment variables; review relative names before sharing. Only recorded tool or project changes affect the diff exit status. The output option refuses to overwrite an existing file.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Completed without detected findings. |
| 1 | Findings or differences were detected. |
| 2 | Invalid input, an error, or an incomplete check. |

PATH and environment inspection return 0 when their inventory completes; the combined check treats duplicate PATH entries as findings.

## Contributing

Issues and pull requests are welcome. Use the existing Node.js test runner and include a focused regression test for behavior changes. Run `npm ci` and `npm test` before submitting a change.

## License

MIT. See [LICENSE](LICENSE). Third-party bundled code retains its own license.
