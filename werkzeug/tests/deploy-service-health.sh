#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
BIN_DIR="$TMP_DIR/bin"
EVENTS="$TMP_DIR/events"
mkdir -p "$BIN_DIR"

cat >"$BIN_DIR/systemctl" <<'SYSTEMCTL'
#!/usr/bin/env bash
set -Eeuo pipefail
printf '%s\n' "$*" >>"$SYSTEMCTL_EVENTS"
case "$1" in
  restart) exit "${SYSTEMCTL_RESTART_STATUS:-0}" ;;
  is-active)
    service="${@: -1}"
    case "$service" in
      sandkasten-api.service) exit "${SANDKASTEN_API_ACTIVE_STATUS:-0}" ;;
      sandkasten-laeufer.service) exit "${SANDKASTEN_RUNNER_ACTIVE_STATUS:-0}" ;;
      *) exit 2 ;;
    esac
    ;;
  status) exit 0 ;;
  *) exit 2 ;;
esac
SYSTEMCTL
chmod +x "$BIN_DIR/systemctl"
export PATH="$BIN_DIR:$PATH"
export SYSTEMCTL_EVENTS="$EVENTS"

fail() {
  printf 'deploy service health test failed: %s\n' "$1" >&2
  exit 1
}

reset_events() {
  : >"$EVENTS"
}

# Source only the deployer definitions; the source-only boundary prevents host
# changes while exercising the real restart helper and reconfigure call path.
SANDKASTEN_SOURCE_ONLY=1 source "$ROOT/werkzeug/deploy.sh"
choose_mirror() { :; }
select_languages() { :; }
install_selected_toolchains() { :; }
prepare_runner_rootfs() { :; }
write_env_files() { :; }

reset_events
if ! (
  export SANDKASTEN_SERVICE_START_TIMEOUT_SECONDS=0
  export SYSTEMCTL_RESTART_STATUS=0
  export SANDKASTEN_API_ACTIVE_STATUS=0
  export SANDKASTEN_RUNNER_ACTIVE_STATUS=0
  reconfigure_languages
) >"$TMP_DIR/success.out" 2>"$TMP_DIR/success.err"; then
  cat "$TMP_DIR/success.err" >&2
  fail 'successful restart should pass'
fi
grep -Fq '语言配置已更新并重启服务。' "$TMP_DIR/success.out" ||
  fail 'success message missing after active verification'
grep -Fq 'restart sandkasten-api.service sandkasten-laeufer.service' "$EVENTS" ||
  fail 'combined restart was not invoked'
grep -Fq 'is-active --quiet sandkasten-api.service' "$EVENTS" ||
  fail 'API active verification was not invoked'
grep -Fq 'is-active --quiet sandkasten-laeufer.service' "$EVENTS" ||
  fail 'runner active verification was not invoked'

reset_events
if (
  export SANDKASTEN_SERVICE_START_TIMEOUT_SECONDS=0
  export SYSTEMCTL_RESTART_STATUS=1
  reconfigure_languages
) >"$TMP_DIR/restart-failure.out" 2>"$TMP_DIR/restart-failure.err"; then
  fail 'restart failure was swallowed'
fi
grep -Fq 'service restart failed' "$TMP_DIR/restart-failure.err" ||
  fail 'restart failure message missing'
if grep -Fq '语言配置已更新并重启服务。' "$TMP_DIR/restart-failure.out"; then
  fail 'success was printed after restart failure'
fi

reset_events
if (
  export SANDKASTEN_SERVICE_START_TIMEOUT_SECONDS=0
  export SYSTEMCTL_RESTART_STATUS=0
  export SANDKASTEN_API_ACTIVE_STATUS=0
  export SANDKASTEN_RUNNER_ACTIVE_STATUS=1
  reconfigure_languages
) >"$TMP_DIR/inactive.out" 2>"$TMP_DIR/inactive.err"; then
  fail 'inactive runner was accepted'
fi
grep -Fq 'services did not become active within 0s' "$TMP_DIR/inactive.err" ||
  fail 'inactive-service failure message missing'
if grep -Fq '语言配置已更新并重启服务。' "$TMP_DIR/inactive.out"; then
  fail 'success was printed while a service was inactive'
fi

printf 'deploy service health tests: ok\n'
