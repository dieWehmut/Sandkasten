#!/usr/bin/env bash
# Keep WSL execution independent of the Windows PATH, SDK and package manager.
set -euo pipefail
umask 077
scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
state="$scripts/../../../.sandkasten/android-live"
mkdir -p "$state"
cd "$state"
node_bin="${NODE_BIN:-$(command -v node || true)}"
if [[ -z "$node_bin" || "$node_bin" == /mnt/* ]]; then
  node_bin="$HOME/.nvm/versions/node/v22.18.0/bin/node"
fi
export PATH="/usr/local/bin:/usr/bin:/bin"
gateway="$scripts/live-gateway.mjs"
pid="$(cat gateway.pid 2>/dev/null || true)"
running() {
  [[ "$pid" =~ ^[0-9]+$ && -r "/proc/$pid/cmdline" ]] && grep -Fzxq "$gateway" "/proc/$pid/cmdline"
}
ready() {
  running && curl --noproxy '*' --fail --silent --max-time 1 http://127.0.0.1:18082/healthz | grep -Fq "\"pid\":$pid}"
}
stop_gateway() {
  if running; then
    kill -TERM "$pid"
    for _ in {1..50}; do running || return 0; sleep 0.1; done
    echo "Test gateway did not stop" >&2
    exit 1
  fi
}
case "${1:-start}" in
  stop) stop_gateway; exit ;;
  restart) stop_gateway ;;
  status) ready && echo "Android live ready (PID $pid)" && exit 0; echo "Android live offline"; exit 1 ;;
  check) ready || { echo 'Start the test gateway first' >&2; exit 1; }; exec "$node_bin" "$scripts/check-live-gateway.mjs" ;;
  start) ;;
  *) echo "Usage: $0 start|status|check|restart|stop" >&2; exit 2 ;;
esac
if ! running; then
  nohup setsid "$node_bin" "$gateway" </dev/null >gateway.log 2>&1 &
  pid=$!
  echo "$pid" >gateway.pid
fi
for _ in {1..50}; do
  if ready; then echo "Android live ready on http://127.0.0.1:18082 (PID $pid)"; exit 0; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 0.1
done
cat gateway.log >&2
exit 1
