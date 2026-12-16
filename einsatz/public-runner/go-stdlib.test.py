"""Check Go's own cache hits, clean fallbacks and per-job file separation."""

import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


HERE = Path(__file__).resolve().parent


class PrivateCache(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="sandkasten-go-")
        cls.addClassCleanup(cls.temp.cleanup)
        cls.base = Path(cls.temp.name)
        cls.goroot = Path(subprocess.check_output(["go", "env", "GOROOT"], text=True).strip())
        cls.seed = cls.base / "build" / "cache"
        cls.build = [HERE / "prepare-go-stdlib.sh", cls.goroot, cls.seed.parent]
        subprocess.run(cls.build, check=True)
        cls.first = next(cls.seed.glob("??/*-d"))
        cls.digest = hashlib.sha256(cls.first.read_bytes()).digest()

    def guest(self, label, name, version=None):
        job = self.base / label
        job.mkdir()
        cache = job / ".laeufer-cache"
        cache.mkdir()
        # Keep Go's telemetry child from outliving the disposable test HOME.
        telemetry = job / ".config" / "go" / "telemetry"
        telemetry.mkdir(parents=True)
        (telemetry / "mode").write_text("off\n")
        (job / "go.mod").write_text("module example.invalid/job\n\ngo 1.23\n")
        (job / "main.go").write_text(
            'package main\nimport("fmt";"strings")\n'
            'func main(){fmt.Println(strings.ToUpper("' + name + '"))}\n'
        )
        source = (HERE / "go-with-stdlib.sh").read_text()
        launcher = job / "launcher"
        seed = version or self.seed
        launcher.write_text(source.replace("/usr/local/go", str(self.goroot))
                            .replace("/usr/local/runtime/go-stdlib", str(seed))
                            .replace("/workspace", str(job)))
        launcher.chmod(0o755)
        env = dict(PATH="/usr/bin:/bin", HOME=str(job), GOENV="off", GOWORK="off",
                   GOCACHE=str(cache), CGO_ENABLED="0", GOFLAGS="-buildvcs=false",
                   GOTOOLCHAIN="local", GOPROXY="off", GOSUMDB="off")
        return job, cache, launcher, env

    def test_reuse(self):
        for name in ["first", "second"]:
            job, cache, launcher, env = self.guest(name, name)
            result = subprocess.run([launcher, "build", "-mod=vendor", "-trimpath", "-x",
                                     "-o", job / "program", "."], cwd=job, env=env,
                                    text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr[-1200:])
            self.assertNotIn(" -p fmt ", result.stderr)
            self.assertNotIn(" -p runtime ", result.stderr)
            self.assertIn(" -p main ", result.stderr)
            self.assertEqual(subprocess.check_output([job / "program"], text=True).strip(),
                             name.upper())
            copy = cache / self.first.relative_to(self.seed)
            self.assertFalse(copy.samefile(self.first))
            self.assertEqual(hashlib.sha256(copy.read_bytes()).digest(), self.digest)
            copy.write_bytes(b"private job writes here")
            self.assertEqual(hashlib.sha256(self.first.read_bytes()).digest(), self.digest)

    def test_no_existing_directory(self):
        self.assertNotEqual(subprocess.run(self.build, capture_output=True).returncode, 0)

    def test_version_mismatch_and_non_build_commands_skip_copy(self):
        incompatible = self.base / "wrong-version"
        incompatible.mkdir()
        (incompatible / ".toolchain").write_text("go0.0.1\n")
        (incompatible / "00").mkdir()
        (incompatible / "00" / "unexpected").write_text("must not copy")
        for label, seed in [("wrong", incompatible), ("missing", self.base / "none"),
                            ("command", self.seed)]:
            job, cache, launcher, env = self.guest(label, label, seed)
            if label == "command":
                subprocess.run([launcher, "version"], env=env, cwd=job,
                               check=True, capture_output=True)
            else:
                # -n lists the planned compiler calls without building the standard library.
                run = subprocess.run([launcher, "build", "-mod=vendor", "-trimpath", "-n", "."],
                                     env=env, cwd=job, check=True, capture_output=True, text=True)
                self.assertIn(" -p fmt ", run.stderr)
                self.assertFalse((cache / "00" / "unexpected").exists())
            self.assertFalse((cache / self.first.relative_to(self.seed)).exists())


if __name__ == "__main__":
    unittest.main()
