import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { Arch, Packager, Platform } from 'app-builder-lib';
import { getConfig, validateConfiguration } from 'app-builder-lib/out/util/config/config.js';

import config, {
  APP_FILE_PATTERNS,
  LINUX_NODE_MODULE_EXCLUDES,
  NSIS_ARCHIVE_FILTER,
  WINDOWS_NODE_MODULE_EXCLUDES,
} from '../electron-builder.config.mjs';

const packageManifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('the Linux package command builds both distributable formats', () => {
  assert.match(packageManifest.scripts['package:linux'], /electron-builder --linux AppImage deb --x64/);
  assert.deepEqual(config.linux.target, [
    { target: 'AppImage', arch: ['x64'] },
    { target: 'deb', arch: ['x64'] },
  ]);
  assert.equal(config.linux.category, 'Development');
});

test('Debian packaging supplies the required homepage and maintainer', () => {
  assert.equal(packageManifest.homepage, 'https://github.com/dieWehmut/Sandkasten');
  assert.match(packageManifest.author, /^dieWehmut <[^@<>]+@[^@<>]+>$/);
});

test('the desktop entry matches the Linux application id', () => {
  assert.equal(packageManifest.desktopName, 'sandkasten.desktop');
  assert.equal(config.linux.syncDesktopName, true);
});

test('Linux packaging excludes development files', () => {
  const normalizeGlob = (value) => value.split('/').join(path.sep);
  const isExcluded = (relative) => LINUX_NODE_MODULE_EXCLUDES.some((pattern) =>
    path.matchesGlob(normalizeGlob(relative), normalizeGlob(pattern.slice(1))),
  );
  const retained = [
    'node_modules/node-pty/lib/index.js',
    'node_modules/node-pty/lib/unixTerminal.js',
    'node_modules/node-pty/build/Release/pty.node',
    'node_modules/node-pty/package.json',
  ];
  const excluded = [
    'README.md',
    'tests/packaging.test.mjs',
    'node_modules/node-addon-api/index.js',
    'node_modules/node-pty/build/Release/obj.target/pty/src/unixTerminal.o',
    'node_modules/node-pty/deps/winpty/Makefile',
    'node_modules/node-pty/prebuilds/win32-x64/pty.node',
    'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
    'node_modules/node-pty/scripts/prebuild.js',
    'node_modules/node-pty/src/unixTerminal.ts',
    'node_modules/node-pty/third_party/conpty/1.23.251008001/win10-x64/OpenConsole.exe',
    'node_modules/node-pty/lib/index.js.map',
    'node_modules/node-pty/lib/unixTerminal.test.js',
  ];
  for (const relative of retained) assert.equal(isExcluded(relative), false, `${relative} is required at runtime`);
  for (const relative of excluded) assert.equal(isExcluded(relative), true, `${relative} should not ship`);
  assert.deepEqual(config.linux.files, [...APP_FILE_PATTERNS, ...LINUX_NODE_MODULE_EXCLUDES]);
});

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
});

test('the Windows package command skips rebuilds through electron-builder on both architectures', async () => {
  const appDirectory = fileURLToPath(new URL('../', import.meta.url));
  const args = packageManifest.scripts['package:win'].split(' ');
  assert.ok(args.includes('--win'));
  const configPath = path.join(appDirectory, args[args.indexOf('--config') + 1]);
  const effectiveConfig = await getConfig(appDirectory, configPath);
  await validateConfiguration(effectiveConfig, { isEnabled: false });
  assert.equal(effectiveConfig.npmRebuild, false);
  const packager = {
    config: effectiveConfig,
    framework: { isNpmRebuildRequired: true },
    options: {},
    get appInfo() {
      assert.fail('The Windows package command reached the dependency rebuild path');
    },
  };
  for (const arch of [Arch.x64, Arch.arm64]) {
    await Packager.prototype.installAppDependencies.call(packager, Platform.WINDOWS, arch);
  }
});

test('Linux and macOS preserve host-native module rebuilds', () => {
  assert.equal(config.npmRebuild, process.platform !== 'win32');
  assert.equal(config.linux.npmRebuild, undefined, 'Linux inherits the host-native rebuild setting');
  assert.equal(config.mac.npmRebuild, undefined, 'macOS inherits the host-native rebuild setting');
});
