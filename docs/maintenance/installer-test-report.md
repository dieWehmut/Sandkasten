# Installer test report

Run date: 2026-12-01 (Asia/Shanghai)

## Environment

- Host: WSL2, Linux 6.18.33.2-microsoft-standard-WSL2, x86_64
- Shell: GNU Bash 5.1.16
- User: `han` (`uid=1000`)
- Working tree: `test/installer-smoke`, based on `main` at `80ebc8e`
- Heavy-command wrapper: `/tmp/sk-heavy`, a pass-through `exec "$@"`
- Privilege availability: `sudo -n true` exited 1 with `sudo: a password is required`

Every suite was invoked as:

```bash
/tmp/sk-heavy bash werkzeug/tests/<suite>.sh
```

The tests used temporary directories, local fixture repositories, dry-run paths, and
fake `npm`, `nginx`, and `systemctl` commands. The WebUI installation suite exercised a
fake `npm ci` contract; it did not invoke the real package manager. No real Sandkasten
installation, Nginx change, service reload, or network bootstrap was performed.

## Results

| Suite | Privilege | Root required | Result | Exit |
| --- | --- | --- | --- | --- |
| `installer.sh` | Unprivileged | No | Pass | 0 |
| `installer-bootstrap.sh` | Unprivileged | No | Pass | 0 |
| `script-layout.sh` | Unprivileged | No | Pass | 0 |
| `webui-install.sh` | Unprivileged | No | Pass | 0 |
| `webui-mode.sh` | Unprivileged | No | Pass | 0 |
| `webui-domain.sh` | Unprivileged | No | Pass | 0 |
| `uninstall-webui.sh` | Unprivileged | No | Pass | 0 |

No suite contained a root-only case in this checkout. There were therefore no
root-required cases to mark as skipped and no root permission failure to classify.

The successful terminal output from each suite was:

```text
installer parser tests: ok
installer bootstrap tests: ok
script layout tests: ok
webui deployment tests: ok
webui mode integration tests: ok
webui domain template tests: ok
uninstall WebUI safety tests: ok
```

The suites also emitted expected diagnostics while asserting rejection paths, including
invalid language selections, unsafe WebUI paths, unmanaged owner markers, unmanaged
Nginx files and links, and missing distribution files. None changed the exit status.

## Observations

- `installer.sh` validates CLI/WebUI parsing, language presets and ranges, and the
  legacy entrypoint source boundary.
- `installer-bootstrap.sh` validates standalone bootstrap behavior against a local
  `file://` fixture and rejects unsafe archive members.
- `script-layout.sh` checks tracked executable bits, wrappers, targets, and layout
  contracts.
- `webui-install.sh` validates distribution safety, staging, dry-run behavior, and the
  quality-gate command contract with fake executables.
- `webui-mode.sh` exercises mode dispatch, Nginx ownership, and install/uninstall
  sequencing with fake service commands.
- `webui-domain.sh` renders CLI and WebUI server templates and rejects unsafe inputs.
- `uninstall-webui.sh` verifies protected-path checks and owner-marker-aware removal in
  temporary directories.

No test or installer script change was required from this run.
