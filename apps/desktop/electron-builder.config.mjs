import path from 'node:path';
import { fileURLToPath } from 'node:url';

// This config lives in apps/desktop, so the app root is its own directory and
// the repository root is two levels up.
const appRoot = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(appRoot, '..', '..');

// 7-Zip 24 applies the ARM64 branch-converter filter to arm64 PE files by
// default, but the nsis7z plugin shipped with electron-builder predates that
// filter and silently skips such entries, producing installers without the
// application executable. Pin the classic BCJ filter so the payload stays
// readable for the plugin on every build host.
export const NSIS_ARCHIVE_FILTER = 'BCJ';
process.env.ELECTRON_BUILDER_7Z_FILTER ??= NSIS_ARCHIVE_FILTER;

// Windows runtime loading uses node-pty/lib and prebuilds/win32-<arch>. The
// excluded package files are build inputs, test artifacts, source maps,
// documentation, a Linux fallback binary, or binaries for other node-pty targets.
// Keep both Windows architectures so the existing x64 + arm64 target matrix and
// its shipped N-API prebuilds continue to work.
export const APP_FILE_PATTERNS = Object.freeze([
  'src/**/*',
  'package.json',
]);

export const WINDOWS_NODE_MODULE_EXCLUDES = Object.freeze([
  '!node_modules/node-addon-api/**/*',
  '!node_modules/node-pty/build/**/*',
  '!node_modules/node-pty/deps/**/*',
  '!node_modules/node-pty/node-addon-api/**/*',
  '!node_modules/node-pty/prebuilds/darwin-arm64/**/*',
  '!node_modules/node-pty/prebuilds/darwin-x64/**/*',
  '!node_modules/node-pty/scripts/**/*',
  '!node_modules/node-pty/src/**/*',
  '!node_modules/node-pty/third_party/**/*',
  '!node_modules/node-pty/**/*.map',
  '!node_modules/node-pty/**/*.test.js',
]);

// Linux loads build/Release/pty.node. Preserve its executable mode and discard
// the node-pty development tree and prebuilds for every other platform.
export const LINUX_NODE_MODULE_EXCLUDES = Object.freeze([
  '!README.md',
  '!tests/**/*',
  '!node_modules/node-addon-api/**/*',
  '!node_modules/node-pty/build/Debug/**/*',
  '!node_modules/node-pty/build/Release/node-addon-api/**/*',
  '!node_modules/node-pty/build/Release/obj.target/**/*',
  '!node_modules/node-pty/deps/**/*',
  '!node_modules/node-pty/node-addon-api/**/*',
  '!node_modules/node-pty/prebuilds/**/*',
  '!node_modules/node-pty/scripts/**/*',
  '!node_modules/node-pty/src/**/*',
  '!node_modules/node-pty/third_party/**/*',
  '!node_modules/node-pty/typings/**/*',
  '!node_modules/node-pty/binding.gyp',
  '!node_modules/node-pty/**/*.map',
  '!node_modules/node-pty/**/*.test.js',
]);

export default {
  appId: 'tech.diesw.sandkasten',
  productName: 'Sandkasten',
  // Keep host-native rebuilds for Linux and macOS. Windows overrides this for
  // both native and cross-hosted packaging to retain node-pty's N-API prebuilds.
  npmRebuild: process.platform !== 'win32',
  asarUnpack: ['node_modules/node-pty/**/*', 'src/terminal-worker.mjs'],
  directories: {
    output: path.join(repositoryRoot, 'tmp', 'desktop-dist'),
    buildResources: path.join(appRoot, 'build'),
  },
  files: [...APP_FILE_PATTERNS],
  extraResources: [
    {
      from: path.join(repositoryRoot, 'apps', 'web', 'dist'),
      to: 'web-dist',
    },
    {
      from: path.join(appRoot, 'build', 'icon.png'),
      to: 'icon.png',
    },
  ],
  win: {
    npmRebuild: false,
    files: [...APP_FILE_PATTERNS, ...WINDOWS_NODE_MODULE_EXCLUDES],
    icon: path.join(appRoot, 'build', 'icon.ico'),
    target: [
      { target: 'nsis', arch: ['x64', 'arm64'] },
    ],
  },
  mac: {
    target: ['dir'],
  },
  linux: {
    files: [...APP_FILE_PATTERNS, ...LINUX_NODE_MODULE_EXCLUDES],
    syncDesktopName: true,
    category: 'Development',
    artifactName: 'Sandkasten-${version}-${arch}.${ext}',
    target: [
      { target: 'AppImage', arch: ['x64'] },
      { target: 'deb', arch: ['x64'] },
    ],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Sandkasten',
    artifactName: 'Sandkasten-${version}-${arch}-Setup.${ext}',
  },
};
