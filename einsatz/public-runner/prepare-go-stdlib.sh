#!/bin/sh
# Build only Go's standard packages with the runner's exact toolchain.
# Run this as an ordinary build user, outside all job directories.
set -eu

if [ "$#" -ne 2 ]; then
    echo 'usage: prepare-go-stdlib.sh /absolute/go/root /absolute/new/directory' >&2
    exit 2
fi
case "$1" in /*) ;; *) echo 'GOROOT must be absolute' >&2; exit 2 ;; esac
case "$2" in /*) ;; *) echo 'output must be absolute' >&2; exit 2 ;; esac
toolchain=$(realpath -e -- "$1")
test -x "$toolchain/bin/go"
test -s "$toolchain/VERSION"
umask 077
# Fail if the target already exists. Do not reuse files from a developer's cache.
mkdir -- "$2"
root=$(realpath -e -- "$2")
mkdir "$root/cache" "$root/empty" "$root/tmp"
cd "$root/empty"
mkdir -p .config/go/telemetry
printf 'off\n' >.config/go/telemetry/mode
printf '%s\n' 'module example.invalid/stdlib' 'go 1.23' >go.mod
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$root/empty" \
    TMPDIR="$root/tmp" GOROOT="$toolchain" GOCACHE="$root/cache" \
    GOMAXPROCS=2 GOENV=off GOWORK=off GOTOOLCHAIN=local GOFLAGS=-buildvcs=false \
    GOPROXY=off GOSUMDB=off CGO_ENABLED=0 \
    "$toolchain/bin/go" build -mod=vendor -trimpath \
    bufio bytes encoding/json fmt math math/big os sort strconv strings time unicode/utf8

# The exported tree contains only the content-addressed cache and a version.
# Refuse unexpected file types and large caches before publishing a seed.
if [ -n "$(find "$root/cache" ! -type f ! -type d -print -quit)" ]; then
    echo 'unexpected entry in Go cache' >&2
    exit 1
fi
test -d "$root/cache/00"
test -n "$(find "$root/cache" -type f -name '*-d' -print -quit)"
size=$(du -sk --apparent-size "$root/cache" | cut -f 1)
if [ "$size" -gt 98304 ]; then
    echo 'cache exceeds 96 MiB' >&2
    exit 1
fi
head -n 1 "$toolchain/VERSION" >"$root/cache/.toolchain"
printf 'Ready %s KiB, %s\n' "$size" "$(cat "$root/cache/.toolchain")"
