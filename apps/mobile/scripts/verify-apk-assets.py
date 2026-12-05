#!/usr/bin/env python3
"""Verify the WebUI packaged in an APK against the freshly built distribution."""

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


if len(sys.argv) != 3:
    raise SystemExit("Usage: verify-apk-assets.py DIST_DIRECTORY APK")

distribution = Path(sys.argv[1])
apk = Path(sys.argv[2])
prefix = "assets/public/"
generated_files = {"cordova.js", "cordova_plugins.js"}

if not distribution.is_dir():
    raise SystemExit(f"WebUI distribution is missing: {distribution}")
if not apk.is_file():
    raise SystemExit(f"APK is missing: {apk}")

with ZipFile(apk) as archive:
    packaged = {
        entry.filename[len(prefix):]: archive.read(entry)
        for entry in archive.infolist()
        if entry.filename.startswith(prefix) and not entry.is_dir()
    }
    expected = {
        path.relative_to(distribution).as_posix(): path
        for path in distribution.rglob("*")
        if path.is_file()
    }

    if set(packaged) != set(expected) | generated_files:
        missing = sorted(set(expected) - set(packaged))
        unexpected = sorted(set(packaged) - set(expected) - generated_files)
        raise SystemExit(
            f"APK WebUI file set differs from dist; missing={missing}, unexpected={unexpected}"
        )

    for name, path in expected.items():
        if packaged[name] != path.read_bytes():
            raise SystemExit(f"APK contains stale WebUI asset: {name}")

    for generated_file in generated_files:
        if packaged[generated_file] != b"":
            raise SystemExit(f"Unexpected Capacitor compatibility stub: {generated_file}")

    if "index.html" not in expected:
        raise SystemExit("WebUI distribution must contain index.html")

    index = packaged["index.html"].decode("utf-8")
    references = re.findall(r"""(?:src|href)=["']([^"']+)["']""", index)
    for reference in references:
        resource = PurePosixPath(reference.removeprefix("./"))
        if resource.is_absolute() or ".." in resource.parts or resource.as_posix() not in packaged:
            raise SystemExit(f"APK index.html references a missing or external asset: {reference}")

apksigner = None
if android_home := os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT"):
    def build_version(path: Path) -> tuple[int, ...]:
        return tuple(int(part) for part in path.parent.name.split("."))

    candidates = sorted((Path(android_home) / "build-tools").glob("*/apksigner"), key=build_version)
    if candidates:
        apksigner = candidates[-1]
if apksigner is None:
    raise SystemExit("ANDROID_HOME must locate an Android SDK with apksigner")

result = subprocess.run(
    [str(apksigner), "verify", "--verbose", "--print-certs", str(apk)],
    check=False,
    capture_output=True,
    text=True,
)
if result.returncode != 0 or not re.search(r"Verified using v[1-4](?:\.1)? scheme.*: true", result.stdout):
    raise SystemExit(f"APK signature verification failed:\n{result.stdout}\n{result.stderr}")

evidence = {
    "apk": str(apk),
    "bytes": apk.stat().st_size,
    "sha256": hashlib.sha256(apk.read_bytes()).hexdigest(),
    "verifiedWebFiles": sorted(expected),
    "signature": result.stdout.splitlines()[:5],
}
print(json.dumps(evidence, indent=2))
Path(str(apk) + ".assets.json").write_text(json.dumps(evidence, indent=2) + "\n")
