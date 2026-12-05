import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import config, { APP_FILE_PATTERNS, NSIS_ARCHIVE_FILTER, WINDOWS_NODE_MODULE_EXCLUDES } from '../electron-builder.config.mjs';

test('the Windows target builds an assisted NSIS installer for both architectures', () => {
  assert.deepEqual(config.win.target, [{ target: 'nsis', arch: ['x64', 'arm64'] }]);
});

test('the installer creates desktop and start menu shortcuts', () => {
  assert.equal(config.nsis.createDesktopShortcut, true);
  assert.equal(config.nsis.createStartMenuShortcut, true);
  assert.equal(config.nsis.shortcutName, 'Sandkasten');
  assert.equal(config.nsis.oneClick, false);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(config.nsis.artifactName, 'Sandkasten-${version}-${arch}-Setup.${ext}');
});

test('pins a 7-Zip filter the bundled NSIS plugin can decompress', () => {
  assert.equal(NSIS_ARCHIVE_FILTER, 'BCJ');
  assert.equal(process.env.ELECTRON_BUILDER_7Z_FILTER, 'BCJ');
});

test('bundles the web distribution next to the packaged app', () => {
  assert.equal(config.extraResources.length, 2);
  assert.equal(config.extraResources[0].to, 'web-dist');
  assert.match(config.extraResources[0].from, /apps[\\/]web[\\/]dist$/);
  assert.equal(config.extraResources[1].to, 'icon.png');
  assert.match(config.extraResources[1].from, /apps[\\/]desktop[\\/]build[\\/]icon\.png$/);
});

test('Windows packaging removes node_modules build residue while retaining runtime files', () => {
  const normalizeGlob = (value) => value.split('/').join(path.sep);
  const isExcluded = (relative) => WINDOWS_NODE_MODULE_EXCLUDES.some((pattern) =>
    path.matchesGlob(normalizeGlob(relative), normalizeGlob(pattern.slice(1))),
  );
  const retained = [
    'node_modules/node-pty/lib/index.js',
    'node_modules/node-pty/lib/windowsPtyAgent.js',
    'node_modules/node-pty/lib/windowsTerminal.js',
    'node_modules/node-pty/lib/conpty_console_list_agent.js',
    'node_modules/node-pty/lib/worker/conoutSocketWorker.js',
    'node_modules/node-pty/prebuilds/win32-arm64/pty.node',
    'node_modules/node-pty/prebuilds/win32-x64/conpty.node',
    'node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node_modules/node-pty/prebuilds/win32-x64/winpty.dll',
    'node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
  ];
  const excluded = [
    'node_modules/node-addon-api/napi.h',
    'node_modules/node-pty/build/Release/pty.node',
    'node_modules/node-pty/deps/winpty/src/winpty.gyp',
    'node_modules/node-pty/node-addon-api/node_addon_api.Makefile',
    'node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
    'node_modules/node-pty/scripts/prebuild.js',
    'node_modules/node-pty/src/windowsPtyAgent.ts',
    'node_modules/node-pty/third_party/conpty/1.23.251008001/win10-x64/OpenConsole.exe',
    'node_modules/node-pty/lib/index.js.map',
    'node_modules/node-pty/lib/windowsTerminal.test.js',
  ];
  for (const relative of retained) assert.equal(isExcluded(relative), false, `${relative} is required at runtime`);
  for (const relative of excluded) assert.equal(isExcluded(relative), true, `${relative} should not ship`);
  assert.deepEqual(config.files, APP_FILE_PATTERNS);
  assert.deepEqual(config.win.files, [...APP_FILE_PATTERNS, ...WINDOWS_NODE_MODULE_EXCLUDES]);
});

test('native PTY modules and helper executables remain outside asar', () => {
  assert.ok(config.asarUnpack.includes('node_modules/node-pty/**/*'));
  assert.ok(config.asarUnpack.includes('src/terminal-worker.mjs'), 'native Workers must start from a real unpacked path');
  if (process.platform === 'win32') assert.equal(config.npmRebuild, false, 'use shipped N-API x64 and ARM64 binaries instead of rebuilding for the host');
});
