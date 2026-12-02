#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="${SANDKASTEN_QUALITY_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
export PATH="/usr/local/go/bin:$PATH:/usr/local/bin:/usr/bin:/bin"
failures=0

run_or_fail() {
  local label="$1"
  shift
  printf '==> %s\n' "$label"
  if ! "$@"; then
    printf 'FAILED: %s\n' "$label" >&2
    failures=$((failures + 1))
  fi
}

missing() {
  local tool="$1"
  local hint="$2"
  printf 'MISSING: %s\n%s\n' "$tool" "$hint" >&2
  failures=$((failures + 1))
}

missing_check() {
  local path="$1"
  printf 'MISSING: %s\n' "$path" >&2
  failures=$((failures + 1))
}

if [[ -f "$ROOT/schnittstelle/go.mod" ]]; then
  if command -v go >/dev/null 2>&1; then
    run_or_fail "Go API tests" bash -c "cd \"\$1\" && go test ./..." bash "$ROOT/schnittstelle"
  else
    missing go "Install Go 1.25+ or run this script in the API builder image."
  fi
fi

if [[ -f "$ROOT/laeufer/Cargo.toml" ]]; then
  if command -v cargo >/dev/null 2>&1; then
    run_or_fail "Rust runner tests" bash -c "cd \"\$1\" && cargo test --all" bash "$ROOT/laeufer"
  else
    missing cargo "Install the Rust toolchain or run this script in the runner builder image."
  fi
fi

if [[ -f "$ROOT/werkzeug/tests/run-installer-suites.sh" ]]; then
  run_or_fail "Installer suites" bash "$ROOT/werkzeug/tests/run-installer-suites.sh"
else
  missing_check "$ROOT/werkzeug/tests/run-installer-suites.sh"
fi

if [[ -f "$ROOT/scripts/dependency-audit-gate.mjs" ]]; then
  if command -v node >/dev/null 2>&1; then
    run_or_fail "Dependency audit gate script tests" node --test "$ROOT/scripts/tests/dependency-audit-gate.test.mjs"
  else
    missing node "Install Node.js 22.18+ to test the production dependency audit gate."
  fi
  if command -v npm >/dev/null 2>&1; then
    run_or_fail "Production dependency audit (Web, Desktop, Mobile)" node "$ROOT/scripts/dependency-audit-gate.mjs"
  else
    missing npm "Install Node.js 22.18+ to audit production dependencies."
  fi
else
  missing_check "$ROOT/scripts/dependency-audit-gate.mjs"
fi

if [[ -f "$ROOT/apps/web/package.json" ]]; then
  if command -v npm >/dev/null 2>&1; then
    run_or_fail "WebUI dependency install" bash -c 'cd "$1" && npm ci' bash "$ROOT/apps/web"
    run_or_fail "WebUI unit tests" bash -c 'cd "$1" && npm test' bash "$ROOT/apps/web"
    run_or_fail "WebUI type diagnostics" bash -c 'cd "$1" && npm run typecheck' bash "$ROOT/apps/web"
    run_or_fail "WebUI production build" bash -c 'cd "$1" && npm run build' bash "$ROOT/apps/web"
  else
    missing npm "Install the pinned Node.js major used by the Pages workflow."
  fi

  if [[ -f "$ROOT/scripts/webui-build-test.sh" ]]; then
    run_or_fail "WebUI distribution freshness" bash "$ROOT/scripts/webui-build-test.sh"
  else
    missing_check "$ROOT/scripts/webui-build-test.sh"
  fi

  if [[ -f "$ROOT/scripts/pages-artifact-test.sh" ]]; then
    run_or_fail "WebUI Pages artifact contract" bash "$ROOT/scripts/pages-artifact-test.sh" --test
  else
    missing_check "$ROOT/scripts/pages-artifact-test.sh"
  fi
fi

if [[ -f "$ROOT/scripts/apps-layout-test.sh" ]]; then
  run_or_fail "Apps layout contract" bash "$ROOT/scripts/apps-layout-test.sh"
else
  missing_check "$ROOT/scripts/apps-layout-test.sh"
fi

if [[ -f "$ROOT/apps/cli/package.json" ]]; then
  if command -v node >/dev/null 2>&1; then
    run_or_fail "CLI tests" bash -c 'cd "$1" && node --test tests/*.test.mjs' bash "$ROOT/apps/cli"
  else
    missing node "Install the pinned Node.js major used by the CLI."
  fi
fi

if [[ -f "$ROOT/apps/desktop/package.json" ]]; then
  if command -v node >/dev/null 2>&1; then
    run_or_fail "Desktop shell tests" bash -c 'cd "$1" && node --test tests/*.test.mjs' bash "$ROOT/apps/desktop"
  else
    missing node "Install the pinned Node.js major used by the desktop shell."
  fi
fi

if [[ -f "$ROOT/apps/mobile/package.json" ]]; then
  if command -v npm >/dev/null 2>&1; then
    run_or_fail "Mobile dependency install" bash -c 'cd "$1" && npm ci' bash "$ROOT/apps/mobile"
    run_or_fail "Mobile remote control tests" bash -c 'cd "$1" && npm test' bash "$ROOT/apps/mobile"
    run_or_fail "Mobile typecheck and production build" bash -c 'cd "$1" && npm run build' bash "$ROOT/apps/mobile"
  else
    missing npm "Install Node.js 22.18+ to build the Android client's web assets."
  fi
fi

if [[ -d "$ROOT/pruefung/integration" ]]; then
  if find "$ROOT/pruefung/integration" -type f | grep -q .; then
    printf 'Integration fixtures are present under pruefung/integration; no standalone integration runner is defined yet.\n'
  fi
fi

if [[ "$failures" -gt 0 ]]; then
  printf 'test run finished with %d failure(s)\n' "$failures" >&2
  exit 1
fi

printf 'test run complete\n'
