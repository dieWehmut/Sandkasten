#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
suites=(
  installer.sh
  installer-bootstrap.sh
  installer-readme.sh
  deploy-database-bootstrap.sh
  deploy-service-health.sh
  script-layout.sh
  webui-install.sh
  webui-mode.sh
  webui-domain.sh
  uninstall-webui.sh
  uninstall-dryrun.sh
)

failures=0
for suite in "${suites[@]}"; do
  suite_path="$ROOT_DIR/werkzeug/tests/$suite"
  if [[ ! -f "$suite_path" ]]; then
    printf 'MISSING installer suite: %s\n' "$suite_path" >&2
    failures=$((failures + 1))
    continue
  fi

  printf '==> Installer suite: %s\n' "$suite"
  if ! bash "$suite_path"; then
    printf 'FAILED installer suite: %s\n' "$suite" >&2
    failures=$((failures + 1))
  fi
done

if [[ "$failures" -gt 0 ]]; then
  printf 'installer suites finished with %d failure(s)\n' "$failures" >&2
  exit 1
fi

printf 'installer suites: ok (%d suites)\n' "${#suites[@]}"
