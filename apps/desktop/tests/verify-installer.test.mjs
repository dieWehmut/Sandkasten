import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { defaultInstallerPath } from '../src/installer-path.mjs';

test('derives the default setup executable from the desktop package version', () => {
  assert.equal(
    defaultInstallerPath(path.resolve('/srv/sandkasten'), '0.2.0'),
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.2.0-Setup.exe'),
  );
});
