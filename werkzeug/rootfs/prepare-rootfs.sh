#!/usr/bin/env bash
# Provision the read-only guest rootfs used by laeufer's strict sandbox.
#
# The sandbox pivots into LAEUFER_ROOTFS and executes toolchains from the guest
# filesystem, so an empty directory cannot run jobs. This script copies the
# runtime trees from a prepared source root (the deployed host or the runner
# container image), precreates the bind-mount points required by setup_rootfs(),
# and stamps the target so repeated container starts skip the copy.
set -Eeuo pipefail

SCRIPT_VERSION="1"

usage() {
  cat <<'EOF'
Usage: prepare-rootfs.sh --target DIR [--source ROOT] [--force]

Copies the toolchain and runtime library trees from ROOT (default: /) into the
DIR guest rootfs, precreates /workspace, /tmp, /proc, /dev and
/.sandkasten-empty, and sets the rootfs directory to root:root 0755. The target
must be an absolute path below a dedicated Sandkasten or service directory.

Options:
  --source ROOT  Source filesystem root, default /
  --target DIR   Target rootfs directory (required)
  --force        Re-copy even when the source stamp is unchanged
  -h, --help     Show this help
EOF
}

die() {
  printf 'prepare-rootfs: %s\n' "$*" >&2
  exit 1
}

SOURCE_ROOT="/"
TARGET_ROOTFS=""
FORCE=0

while (($# > 0)); do
  case "$1" in
    --source|-s)
      (($# >= 2)) || die '--source requires a directory'
      SOURCE_ROOT="$2"
      shift 2
      ;;
    --source=*)
      SOURCE_ROOT="${1#*=}"
      shift
      ;;
    --target|-t)
      (($# >= 2)) || die '--target requires a directory'
      TARGET_ROOTFS="$2"
      shift 2
      ;;
    --target=*)
      TARGET_ROOTFS="${1#*=}"
      shift
      ;;
    --force|-f)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'prepare-rootfs: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

[[ -n "$TARGET_ROOTFS" ]] || { usage >&2; die '--target is required'; }
[[ "$SOURCE_ROOT" == /* ]] || die '--source must be an absolute path'
[[ "$TARGET_ROOTFS" == /* ]] || die '--target must be an absolute path'
[[ "${EUID:-$(id -u)}" -eq 0 ]] || die 'must run as root to create a root-owned rootfs'

source_root="$(realpath -e -- "$SOURCE_ROOT")"
[[ -d "$source_root" ]] || die "source root is not a directory: $SOURCE_ROOT"
source_prefix="${source_root%/}"

target="$(realpath -m -- "$TARGET_ROOTFS")"
case "$target" in
  /|/bin|/sbin|/lib|/lib32|/lib64|/libx32|/usr|/usr/local|/etc|/opt|/opt/sandkasten|/var|/var/lib|/var/lib/sandkasten|/var/lib/sandkasten/laeufer|/tmp|/home|/root)
    die "refusing unsafe rootfs target: $target"
    ;;
esac
[[ "$target" != "$source_root" ]] || die "rootfs target must differ from source: $target"

src_path() {
  printf '%s/%s' "$source_prefix" "$1"
}

target_rel=""
case "$target" in
  "$source_prefix"/*) target_rel="${target#"$source_prefix"/}" ;;
esac

trees=()
for tree in bin sbin lib lib32 lib64 libx32 usr etc opt; do
  if [[ -e "$(src_path "$tree")" || -L "$(src_path "$tree")" ]]; then
    trees+=("$tree")
  fi
done
((${#trees[@]} > 0)) || die "source root has no runtime trees: $source_root"

stamp_value() {
  local bin_dir opt_dir dpkg_status go_version
  bin_dir="$(src_path usr/local/bin)"
  opt_dir="$(src_path opt)"
  dpkg_status="$(src_path var/lib/dpkg/status)"
  go_version="$(src_path usr/local/go/VERSION)"
  {
    printf 'sandkasten-rootfs-schema=%s\n' "$SCRIPT_VERSION"
    if [[ -d "$bin_dir" ]]; then
      find "$bin_dir" -mindepth 1 -maxdepth 1 \
        -printf 'bin %f %y %s %T@ %l\n' 2>/dev/null | LC_ALL=C sort
    fi
    if [[ -d "$opt_dir" ]]; then
      find "$opt_dir" -mindepth 1 -maxdepth 2 \
        ! -path "$(src_path opt/sandkasten/src)" \
        ! -path "$(src_path opt/sandkasten/webui)" \
        ! -path "$target" \
        -printf 'opt %p %y %s %T@ %l\n' 2>/dev/null | LC_ALL=C sort
    fi
    if [[ -f "$dpkg_status" ]]; then
      sha256sum -- "$dpkg_status"
    fi
    if [[ -r "$go_version" ]]; then
      head -n 1 "$go_version" | sed 's/^/go /'
    fi
  } | sha256sum | awk '{print $1}'
}

rootfs_ready() {
  local root="$1"
  [[ -d "$root/workspace" && -d "$root/tmp" && -d "$root/proc" &&
     -d "$root/dev" && -d "$root/.sandkasten-empty" &&
     -f "$root/.sandkasten-rootfs.stamp" ]] || return 1
  [[ -x "$root/bin/bash" || -x "$root/usr/bin/bash" ]] || return 1
  [[ -d "$root/usr" || -d "$root/bin" ]] || return 1
  return 0
}

stamp="$(stamp_value)"
stamp_file="$target/.sandkasten-rootfs.stamp"
if [[ "$FORCE" -eq 0 && -d "$target" ]] &&
  [[ "$(cat "$stamp_file" 2>/dev/null || true)" == "$stamp" ]] &&
  rootfs_ready "$target"; then
  printf 'prepare-rootfs: rootfs is up to date: %s\n' "$target"
  exit 0
fi

printf 'prepare-rootfs: provisioning %s from %s\n' "$target" "$source_root" >&2
mkdir -p -- "$target"
find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +

excludes=(
  etc/shadow etc/shadow- etc/gshadow etc/gshadow-
  etc/sandkasten etc/ssh etc/ssl/private etc/letsencrypt etc/acme.sh
  etc/nginx etc/apache2 etc/caddy etc/systemd etc/init.d
  etc/postgresql etc/postgresql-common etc/mysql etc/redis etc/redis.conf
  etc/sudoers etc/sudoers.d
  etc/cron.d etc/cron.daily etc/cron.hourly etc/cron.weekly etc/cron.monthly
  etc/apt/auth.conf etc/apt/auth.conf.d
  etc/security/opasswd etc/ppp etc/wireguard etc/openvpn
  etc/fstab etc/mtab etc/machine-id
  lib/modules usr/lib/modules
  usr/local/bin/laeufer usr/local/bin/sandkasten-api
  usr/local/lib/sandkasten
  opt/sandkasten/src opt/sandkasten/webui opt/sandkasten/rootfs
  opt/sandkasten/laeufer
)

tar_args=(--create --file=- --numeric-owner --anchored)
for pattern in "${excludes[@]}"; do
  tar_args+=("--exclude=$pattern")
done
if [[ -n "$target_rel" ]]; then
  tar_args+=("--exclude=$target_rel" "--exclude=$target_rel/*")
fi

tar "${tar_args[@]}" -C "$source_root" -- "${trees[@]}" |
  tar --extract --file=- --numeric-owner --no-same-owner -C "$target"

install -d -o 0 -g 0 -m 0755 -- \
  "$target" \
  "$target/workspace" \
  "$target/tmp" \
  "$target/proc" \
  "$target/dev" \
  "$target/.sandkasten-empty"
printf '%s\n' "$stamp" > "$stamp_file"
chown 0:0 -- "$stamp_file"
chmod 0644 -- "$stamp_file"

if [[ ! -x "$target/bin/bash" && ! -x "$target/usr/bin/bash" ]]; then
  die "provisioned rootfs is missing /bin/bash; check the source root"
fi
if [[ ! -x "$target/usr/local/go/bin/go" ]]; then
  printf 'prepare-rootfs: warning: /usr/local/go/bin/go not found in %s\n' "$target" >&2
fi
printf 'prepare-rootfs: ready: %s\n' "$target"
