#!/bin/sh
# Optional guest launcher. This directory and the seed live on the read-only
# toolchain mount. Never link a job's writable files back to the seed.
export GOROOT=/usr/local/go
export GOMAXPROCS=2
seed=/usr/local/runtime/go-stdlib
cache=/workspace/.laeufer-cache
if [ "${1-}" = build ] && [ "${2-}" = -mod=vendor ] && [ "${3-}" = -trimpath ] &&
   [ "${GOCACHE-}" = "$cache" ] && [ -d "$cache" ] && [ ! -L "$cache" ] &&
   [ ! -e "$cache/00" ] && [ -r "$seed/.toolchain" ] &&
   IFS= read -r version <"$GOROOT/VERSION" &&
   IFS= read -r prepared <"$seed/.toolchain" && [ "$version" = "$prepared" ]; then
    # A fresh copy belongs to this compile only. A missing or outdated seed
    # simply leaves the normal, cold Go build path in place.
    /bin/cp -R --reflink=auto --no-preserve=mode,ownership -- \
        "$seed"/[0-9a-f][0-9a-f] "$cache/" 2>/dev/null || :
fi
exec "$GOROOT/bin/go" "$@"
