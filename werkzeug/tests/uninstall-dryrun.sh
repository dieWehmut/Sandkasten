#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UNINSTALL="$ROOT_DIR/werkzeug/uninstall.sh"
WEBUI_MODULE="$ROOT_DIR/werkzeug/installer/webui.sh"
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sandkasten-uninstall-dryrun.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
assert_eq() {
  [[ "$1" == "$2" ]] || fail "$3 (expected '$2', got '$1')"
}
assert_contains() {
  [[ "$1" == *"$2"* ]] || fail "$3 (missing '$2' in '$1')"
}
assert_present() {
  [[ -e "$1" || -L "$1" ]] || fail "$2 was removed: $1"
}

snapshot_fixture() {
  local fixture="$1"
  (
    cd "$fixture"
    find . -mindepth 1 -printf '%P\t%y\t%l\n' | LC_ALL=C sort
    find . -type f -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' file; do
      sha256sum -- "$file"
    done
  )
}

fake_bin="$TMP_DIR/fake-bin"
mkdir -p "$fake_bin"
cat > "$fake_bin/_probe-command" <<'PROBE'
#!/usr/bin/env bash
set -Eeuo pipefail
name="${0##*/}"
printf '%s' "$name" >> "$SANDKASTEN_UNINSTALL_PROBE_LOG"
for arg in "$@"; do
  printf '\t%s' "$arg" >> "$SANDKASTEN_UNINSTALL_PROBE_LOG"
done
printf '\n' >> "$SANDKASTEN_UNINSTALL_PROBE_LOG"
exit 0
PROBE
chmod +x "$fake_bin/_probe-command"
for command_name in \
  systemctl runuser sudo su npm psql dropdb dropuser userdel groupdel \
  nginx certbot rm id getent; do
  ln -s _probe-command "$fake_bin/$command_name"
done

prepare_uninstall_copy() {
  local source="$1" destination="$2" probe_root="$3"
  local line root_gate_replacements=0
  local replaced_bin=false replaced_etc=false replaced_state=false
  local replaced_opt=false replaced_systemd=false replaced_modules=false

  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      'BIN_DIR="/usr/local/bin"')
        printf 'BIN_DIR="%s/usr/local/bin"\n' "$probe_root"
        replaced_bin=true
        continue
        ;;
      'ETC_DIR="/etc/sandkasten"')
        printf 'ETC_DIR="%s/etc/sandkasten"\n' "$probe_root"
        replaced_etc=true
        continue
        ;;
      'STATE_DIR="/var/lib/sandkasten"')
        printf 'STATE_DIR="%s/var/lib/sandkasten"\n' "$probe_root"
        replaced_state=true
        continue
        ;;
      'OPT_DIR="/opt/sandkasten"')
        printf 'OPT_DIR="%s/opt/sandkasten"\n' "$probe_root"
        replaced_opt=true
        continue
        ;;
      'SYSTEMD_DIR="/etc/systemd/system"')
        printf 'SYSTEMD_DIR="%s/etc/systemd/system"\n' "$probe_root"
        replaced_systemd=true
        continue
        ;;
      'NODE_MODULES="/usr/local/lib/node_modules"')
        printf 'NODE_MODULES="%s/usr/local/lib/node_modules"\n' "$probe_root"
        replaced_modules=true
        continue
        ;;
      *'[[ "${EUID:-$(id -u)}" -eq 0 ]] || die '*)
        printf '  : # root gate bypassed only in this temporary test copy\n'
        root_gate_replacements=$((root_gate_replacements + 1))
        continue
        ;;
    esac

    line="${line//\/usr\/local\/go/$probe_root/usr/local/go}"
    line="${line//\/opt\//$probe_root/opt/}"
    line="${line//\/root\/sandkasten/$probe_root/root/sandkasten}"
    printf '%s\n' "$line"
  done < "$source" > "$destination"

  assert_eq "$root_gate_replacements" 1 "root gate replacement count"
  [[ "$replaced_bin" == true ]] || fail 'BIN_DIR assignment changed unexpectedly'
  [[ "$replaced_etc" == true ]] || fail 'ETC_DIR assignment changed unexpectedly'
  [[ "$replaced_state" == true ]] || fail 'STATE_DIR assignment changed unexpectedly'
  [[ "$replaced_opt" == true ]] || fail 'OPT_DIR assignment changed unexpectedly'
  [[ "$replaced_systemd" == true ]] || fail 'SYSTEMD_DIR assignment changed unexpectedly'
  [[ "$replaced_modules" == true ]] || fail 'NODE_MODULES assignment changed unexpectedly'
  chmod +x "$destination"
}

prepare_fixture() {
  local fixture="$1" mode="$2"
  mkdir -p \
    "$fixture/werkzeug" \
    "$fixture/usr/local/bin" \
    "$fixture/usr/local/lib/node_modules/sass" \
    "$fixture/usr/local/lib/node_modules/keep-me" \
    "$fixture/usr/local/go/bin" \
    "$fixture/etc/sandkasten" \
    "$fixture/var/lib/sandkasten/api" \
    "$fixture/etc/systemd/system/multi-user.target.wants" \
    "$fixture/opt/sandkasten" \
    "$fixture/opt/zig-x86_64-linux-test" \
    "$fixture/opt/pixi" \
    "$fixture/home/.cargo" \
    "$fixture/home/.rustup" \
    "$fixture/home/.cache/go-build" \
    "$fixture/home/go" \
    "$fixture/home/.pixi" \
    "$fixture/laeufer/target" \
    "$fixture/nginx" \
    "$fixture/webui"

  prepare_uninstall_copy "$UNINSTALL" "$fixture/werkzeug/uninstall.sh" "$fixture"
  if [[ "$mode" == checkout ]]; then
    mkdir -p "$fixture/werkzeug/installer"
    cp "$WEBUI_MODULE" "$fixture/werkzeug/installer/webui.sh"
  fi

  printf 'api\n' > "$fixture/etc/sandkasten/api.env"
  printf 'state\n' > "$fixture/var/lib/sandkasten/api/state"
  printf 'service\n' > "$fixture/etc/systemd/system/sandkasten-api.service"
  ln -s ../sandkasten-api.service \
    "$fixture/etc/systemd/system/multi-user.target.wants/sandkasten-api.service"
  printf 'api\n' > "$fixture/usr/local/bin/sandkasten-api"
  printf 'go\n' > "$fixture/usr/local/go/bin/go"
  printf 'toolchain\n' > "$fixture/opt/zig-x86_64-linux-test/zig"
  printf 'npm package\n' > "$fixture/usr/local/lib/node_modules/sass/package.json"
  printf 'unrelated package\n' > "$fixture/usr/local/lib/node_modules/keep-me/package.json"
  printf 'cache\n' > "$fixture/home/.cargo/cache"
  printf 'cache\n' > "$fixture/home/.rustup/cache"
  printf 'cache\n' > "$fixture/home/.cache/go-build/cache"
  printf 'cache\n' > "$fixture/home/go/cache"
  printf 'cache\n' > "$fixture/home/.pixi/cache"
  printf 'target\n' > "$fixture/laeufer/target/artifact"
  printf '# sandkasten-webui-managed\nserver_name example.invalid;\n' \
    > "$fixture/nginx/sandkasten.conf"
  ln -s "$fixture/nginx/sandkasten.conf" "$fixture/nginx/enabled.conf"
  printf 'managed-by=sandkasten\n' > "$fixture/webui/.sandkasten-webui-managed"
  printf 'keep webui data\n' > "$fixture/webui/user-data.txt"
}

assert_probe_log() {
  local log="$1" label="$2" name args saw_systemctl=false saw_runuser=false saw_id=false
  while IFS=$'\t' read -r name args; do
    case "$name" in
      systemctl)
        [[ "$args" == list-unit-files* ]] || fail "$label ran mutating systemctl: $args"
        saw_systemctl=true
        ;;
      runuser)
        [[ "$args" == *$'\tpsql\t-tAc\tSELECT '* ]] || \
          fail "$label ran non-read-only database command through runuser: $args"
        saw_runuser=true
        ;;
      id)
        [[ "$args" == 'sandkasten-api' ]] || fail "$label ran unexpected id query: $args"
        saw_id=true
        ;;
      *)
        fail "$label invoked forbidden command: $name $args"
        ;;
    esac
  done < "$log"
  [[ "$saw_systemctl" == true ]] || fail "$label did not reach the residual systemd scan"
  [[ "$saw_runuser" == true ]] || fail "$label did not reach the read-only database scan"
  [[ "$saw_id" == true ]] || fail "$label did not reach the service account check"
}

run_case() {
  local label="$1" fixture="$2" mode="$3"
  shift 3
  local log="$TMP_DIR/$label.log"
  local output="$TMP_DIR/$label.out"
  local before after output_content
  local status

  before="$(snapshot_fixture "$fixture")"
  : > "$log"
  set +e
  HOME="$fixture/home" \
  PATH="$fake_bin:$PATH" \
  SANDKASTEN_UNINSTALL_PROBE_LOG="$log" \
  SANDKASTEN_WEBUI_DIR="$fixture/webui" \
  NGINX_SITE_AVAIL="$fixture/nginx/sandkasten.conf" \
  NGINX_SITE_ENABLED="$fixture/nginx/enabled.conf" \
    bash "$fixture/werkzeug/uninstall.sh" "$@" > "$output" 2>&1
  status=$?
  set -e
  after="$(snapshot_fixture "$fixture")"

  assert_eq "$status" 0 "$label dry-run status"
  assert_eq "$after" "$before" "$label fixture tree and file contents"
  output_content="$(<"$output")"
  assert_contains "$output_content" 'DRY-RUN 模式' "$label dry-run banner"
  assert_contains "$output_content" 'DRY-RUN 结束,未做任何改动' "$label completion banner"
  assert_contains "$output_content" '[dry-run] 将执行 dropdb sandkasten; dropuser sandkasten' "$label database preview"
  assert_contains "$output_content" '[dry-run] 将 npm remove -g:' "$label npm preview"
  assert_contains "$output_content" '[dry-run] 将 certbot delete --cert-name example.invalid' "$label certificate preview"
  assert_contains "$output_content" '[dry-run] 将 userdel sandkasten-api; groupdel sandkasten-api' "$label account preview"
  if [[ "$mode" == checkout ]]; then
    assert_contains "$output_content" 'remove managed Nginx config' "$label checkout Nginx cleanup path"
    assert_contains "$output_content" 'remove WebUI assets' "$label checkout WebUI cleanup path"
  else
    assert_contains "$output_content" '[dry-run] 将删除:' "$label standalone cleanup path"
  fi
  assert_probe_log "$log" "$label"

  assert_present "$fixture/etc/sandkasten/api.env" "$label config"
  assert_present "$fixture/var/lib/sandkasten/api/state" "$label state"
  assert_present "$fixture/etc/systemd/system/sandkasten-api.service" "$label systemd unit"
  assert_present "$fixture/etc/systemd/system/multi-user.target.wants/sandkasten-api.service" "$label systemd wants link"
  assert_present "$fixture/usr/local/bin/sandkasten-api" "$label API binary"
  assert_present "$fixture/usr/local/go/bin/go" "$label Go toolchain"
  assert_present "$fixture/opt/zig-x86_64-linux-test/zig" "$label language toolchain"
  assert_present "$fixture/usr/local/lib/node_modules/sass/package.json" "$label npm package"
  assert_present "$fixture/usr/local/lib/node_modules/keep-me/package.json" "$label unrelated npm package"
  assert_present "$fixture/home/.cargo/cache" "$label Cargo cache"
  assert_present "$fixture/home/.rustup/cache" "$label rustup cache"
  assert_present "$fixture/laeufer/target/artifact" "$label Rust target"
  assert_present "$fixture/nginx/sandkasten.conf" "$label Nginx site"
  assert_present "$fixture/nginx/enabled.conf" "$label Nginx enable link"
  assert_present "$fixture/webui/.sandkasten-webui-managed" "$label WebUI marker"
  assert_present "$fixture/webui/user-data.txt" "$label WebUI data"
}

standalone="$TMP_DIR/standalone"
checkout="$TMP_DIR/checkout"
prepare_fixture "$standalone" standalone
prepare_fixture "$checkout" checkout
run_case standalone "$standalone" standalone --purge --dry-run
run_case checkout "$checkout" checkout --dry-run --purge

printf 'uninstall purge dry-run safety tests: ok\n'
