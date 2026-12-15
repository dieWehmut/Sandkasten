import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { getPath7za } from 'app-builder-lib/out/toolsets/7zip.js';

import { defaultInstallerPath, defaultInstallerPaths } from '../src/installer-path.mjs';

const desktopRoot = path.resolve(import.meta.dirname, '..');
const verifierSource = path.join(desktopRoot, 'scripts', 'verify-installer.mjs');

async function createVerifierWorkspace() {
  const root = await mkdtemp(path.join(tmpdir(), 'sandkasten-verify-installer-'));
  const workspaceDesktopRoot = path.join(root, 'apps', 'desktop');
  await mkdir(path.join(workspaceDesktopRoot, 'scripts'), { recursive: true });
  await mkdir(path.join(workspaceDesktopRoot, 'src'), { recursive: true });
  await copyFile(verifierSource, path.join(workspaceDesktopRoot, 'scripts', 'verify-installer.mjs'));
  await copyFile(
    path.join(desktopRoot, 'src', 'installer-path.mjs'),
    path.join(workspaceDesktopRoot, 'src', 'installer-path.mjs'),
  );
  await copyFile(
    path.join(desktopRoot, 'src', 'installer-payload.mjs'),
    path.join(workspaceDesktopRoot, 'src', 'installer-payload.mjs'),
  );
  await copyFile(path.join(desktopRoot, 'package.json'), path.join(workspaceDesktopRoot, 'package.json'));
  await symlink(path.join(desktopRoot, 'node_modules'), path.join(workspaceDesktopRoot, 'node_modules'), 'dir');
  const { version } = JSON.parse(await readFile(path.join(workspaceDesktopRoot, 'package.json'), 'utf8'));
  return { root, version, verifier: path.join(workspaceDesktopRoot, 'scripts', 'verify-installer.mjs') };
}

async function createInstaller(installer, sevenZip) {
  const contents = await mkdtemp(path.join(tmpdir(), 'sandkasten-installer-contents-'));
  try {
    await mkdir(path.join(contents, 'resources', 'web-dist'), { recursive: true });
    await writeFile(path.join(contents, 'Sandkasten.exe'), 'executable');
    await writeFile(path.join(contents, 'resources', 'app.asar'), 'asar');
    await writeFile(path.join(contents, 'resources', 'web-dist', 'index.html'), '<!doctype html>');
    const payload = path.join(contents, 'payload.7z');
    const archived = spawnSync(sevenZip, ['a', '-t7z', payload, '.'], { cwd: contents, encoding: 'utf8' });
    assert.equal(archived.status, 0, archived.stderr || archived.stdout);
    await mkdir(path.dirname(installer), { recursive: true });
    await copyFile(payload, installer);
  } finally {
    await rm(contents, { recursive: true, force: true });
  }
}

function runVerifier(verifier, args = []) {
  return spawnSync(process.execPath, [verifier, ...args], { encoding: 'utf8' });
}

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

test('verifies both default Windows installers without arguments', async (context) => {
  const workspace = await createVerifierWorkspace();
  context.after(() => rm(workspace.root, { recursive: true, force: true }));
  const sevenZip = await getPath7za();
  const installers = defaultInstallerPaths(workspace.root, workspace.version);
  for (const installer of installers) await createInstaller(installer, sevenZip);

  const result = runVerifier(workspace.verifier);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr.includes('ERR_INVALID_ARG_TYPE'), false);
  for (const installer of installers) assert.match(result.stdout, new RegExp(`verify-installer: ok .*${path.basename(installer)}`));
});

test('reports both missing default Windows installers without arguments', async (context) => {
  const workspace = await createVerifierWorkspace();
  context.after(() => rm(workspace.root, { recursive: true, force: true }));
  const installers = defaultInstallerPaths(workspace.root, workspace.version);

  const result = runVerifier(workspace.verifier);

  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes('ERR_INVALID_ARG_TYPE'), false);
  for (const installer of installers) assert.ok(result.stderr.includes(`missing installer: ${installer}`));
});

test('verifies only the installer selected with --file', async (context) => {
  const workspace = await createVerifierWorkspace();
  context.after(() => rm(workspace.root, { recursive: true, force: true }));
  const sevenZip = await getPath7za();
  const installers = defaultInstallerPaths(workspace.root, workspace.version);
  await createInstaller(installers[1], sevenZip);

  const result = runVerifier(workspace.verifier, ['--file', installers[1]]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`verify-installer: ok .*${path.basename(installers[1])}`));
  assert.equal(result.stderr.includes(installers[0]), false);
});
