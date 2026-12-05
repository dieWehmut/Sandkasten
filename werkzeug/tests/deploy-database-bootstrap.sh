#!/usr/bin/env bash
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

export SANDKASTEN_SOURCE_ONLY=1
# shellcheck source=../deploy.sh
source "$ROOT/werkzeug/deploy.sh"

pg_super() { printf '1\n'; }
psql() {
  printf '%s\n' "$*" >>"$TMP_DIR/psql.log"
  return "${TEST_PSQL_STATUS:-0}"
}

if ! ensure_postgres >"$TMP_DIR/success.out" 2>"$TMP_DIR/success.err"; then
  cat "$TMP_DIR/success.err" >&2
  printf 'database bootstrap should succeed\n' >&2
  exit 1
fi
schema_command="$(tail -n 1 "$TMP_DIR/psql.log")"
[[ "$schema_command" == *'ON_ERROR_STOP=1 -1 -f '* ]] || {
  printf 'schema bootstrap is not fail-fast and transactional\n' >&2
  exit 1
}

: >"$TMP_DIR/psql.log"
if (export TEST_PSQL_STATUS=1; ensure_postgres) >"$TMP_DIR/failure.out" 2>"$TMP_DIR/failure.err"; then
  printf 'database bootstrap swallowed a schema failure\n' >&2
  exit 1
fi
grep -Fq '数据库 schema 载入失败' "$TMP_DIR/failure.err" || {
  printf 'database bootstrap failure message is missing\n' >&2
  exit 1
}

printf 'deploy database bootstrap tests: ok\n'
