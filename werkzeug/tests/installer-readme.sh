#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
README="$ROOT_DIR/README.md"
INSTALLER="$ROOT_DIR/werkzeug/install.sh"
ENTRYPOINT="$ROOT_DIR/werkzeug/installer/entrypoint.sh"
UNINSTALLER="$ROOT_DIR/werkzeug/uninstall.sh"
CDN_PREFIX="https://cdn.jsdelivr.net/gh/dieWehmut/Sandkasten@main/"

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
assert_eq() {
  [[ "$1" == "$2" ]] || fail "$3 (expected '$2', got '$1')"
}
assert_file() {
  [[ -f "$1" ]] || fail "$2 (missing '$1')"
}

install_section="$(sed -n '/^### 免克隆一键部署/,/^### 本地开发栈/p' "$README")"
uninstall_section="$(sed -n '/^## 卸载/,/^## API/p' "$README")"

mapfile -t documented_install_flags < <(
  printf '%s\n' "$install_section" | grep -oE -- '--[a-z][a-z-]*' | sort -u
)
assert_eq "${documented_install_flags[*]}" \
  '--languages --mode --non-interactive' \
  'documented install flags'

mapfile -t documented_uninstall_flags < <(
  printf '%s\n' "$uninstall_section" | grep -oE -- '--[a-z][a-z-]*' | sort -u
)
assert_eq "${documented_uninstall_flags[*]}" \
  '--dry-run --purge' \
  'documented uninstall flags'

for flag in "${documented_install_flags[@]}"; do
  grep -Fq -- "$flag" "$ENTRYPOINT" || fail "install parser does not declare $flag"
done
for flag in "${documented_uninstall_flags[@]}"; do
  grep -Fq -- "$flag" "$UNINSTALLER" || fail "uninstall parser does not declare $flag"
done

assert_installer_invocation() {
  SANDKASTEN_INSTALLER_TEST=1 bash "$INSTALLER" "$@" >/dev/null || \
    fail "install parser rejected documented invocation: $*"
}

# These are the argument sets from the two documented one-command installs.
# The test hook exits after parse_args, before any privileged deployment step.
assert_installer_invocation \
  --mode cli --languages core --non-interactive
assert_installer_invocation \
  --mode webui --languages web --non-interactive

# Stop each uninstaller invocation with a sentinel before require_root and run_all.
# This exercises the real parser without deleting host state or requiring root.
assert_uninstaller_flag() {
  local flag="$1" output status
  local sentinel='--installer-readme-sentinel'
  set +e
  output="$(bash "$UNINSTALLER" "$flag" "$sentinel" 2>&1)"
  status=$?
  set -e
  [[ "$status" -ne 0 ]] || fail "uninstaller accepted sentinel after $flag"
  [[ "$output" == *"未知参数: $sentinel"* ]] || \
    fail "uninstall parser rejected documented flag $flag (output: $output)"
}

for flag in "${documented_uninstall_flags[@]}"; do
  assert_uninstaller_flag "$flag"
done

mapfile -t documented_cdn_urls < <(
  {
    printf '%s\n' "$install_section"
    printf '%s\n' "$uninstall_section"
  } | grep -oE -- 'https://cdn\.jsdelivr\.net/gh/dieWehmut/Sandkasten@main/[^[:space:]]+' | sort -u
)

assert_eq "${#documented_cdn_urls[@]}" 2 "documented CDN URL count"
documented_paths=()
for url in "${documented_cdn_urls[@]}"; do
  [[ "$url" == "$CDN_PREFIX"* ]] || fail "unexpected CDN URL: $url"
  relative_path="${url#"$CDN_PREFIX"}"
  assert_file "$ROOT_DIR/$relative_path" "documented CDN path does not exist"
  documented_paths+=("$relative_path")
done
assert_eq "${documented_paths[*]}" \
  'werkzeug/install.sh werkzeug/uninstall.sh' \
  'documented CDN paths'

printf 'installer README contract tests: ok\n'
