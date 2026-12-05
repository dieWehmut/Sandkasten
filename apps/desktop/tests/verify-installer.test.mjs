import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { defaultInstallerPath, defaultInstallerPaths } from '../src/installer-path.mjs';

test('derives architecture-qualified setup executable paths from the desktop package version', () => {
  assert.equal(
    defaultInstallerPath(path.resolve('/srv/sandkasten'), '0.2.0'),
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.2.0-x64-Setup.exe'),
  );
  assert.equal(
    defaultInstallerPath(path.resolve('/srv/sandkasten'), '0.2.0', 'arm64'),
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.2.0-arm64-Setup.exe'),
  );
});

test('plans both Windows installer architectures for the default release', () => {
  assert.deepEqual(defaultInstallerPaths(path.resolve('/srv/sandkasten'), '0.2.0'), [
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.2.0-x64-Setup.exe'),
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.2.0-arm64-Setup.exe'),
  ]);
});
