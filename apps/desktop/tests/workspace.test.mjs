import assert from 'node:assert/strict';
import { lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createWorkspaceFile,
  createWorkspaceFolder,
  createWorkspaceSession,
  deleteWorkspaceFile,
  listWorkspaceTree,
  normalizeRelativePath,
  readWorkspaceFile,
  resolveInsideRoot,
  resolveWorkspaceEntry,
  verifyWorkspaceRoot,
  writeWorkspaceFile,
} from '../src/workspace.mjs';

async function temporaryDirectory(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

async function createTestSymlink(t, target, link, type) {
  try {
    await symlink(target, link, type);
    return true;
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error?.code)) {
      t.skip(`creating symlinks requires additional Windows privileges: ${error.code}`);
      return false;
    }
    throw error;
  }
}

test('workspace paths stay inside the opened folder', () => {
  const root = path.resolve('/srv/workspace');
  assert.equal(resolveInsideRoot(root, 'main.py'), path.join(root, 'main.py'));
  assert.equal(resolveInsideRoot(root, 'pkg/util.py'), path.join(root, 'pkg', 'util.py'));
  assert.equal(resolveInsideRoot(root, 'pkg\\util.py'), path.join(root, 'pkg', 'util.py'));
  assert.equal(resolveInsideRoot(root, '..notes'), path.join(root, '..notes'));

  for (const candidate of [
    '../escape.py',
    'pkg/../../escape.py',
    '/etc/passwd',
    'C:/Windows/system32/cmd.exe',
    '',
    '   ',
    'nul\0byte.py',
  ]) {
    assert.throws(() => resolveInsideRoot(root, candidate), /workspace/i, `${candidate} must be rejected`);
  }
});

test('relative paths are normalized without losing segments', () => {
  assert.equal(normalizeRelativePath('./pkg/./util.py'), 'pkg/util.py');
  assert.equal(normalizeRelativePath('pkg//util.py'), 'pkg/util.py');
  assert.equal(normalizeRelativePath('pkg\\util.py'), 'pkg/util.py');
});

test('the workspace tree skips heavy directories and lists directories first', async (t) => {
  const root = await temporaryDirectory('sandkasten-tree-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'pkg'), { recursive: true });
  await mkdir(path.join(root, 'node_modules', 'left-pad'), { recursive: true });
  await mkdir(path.join(root, '.git'), { recursive: true });
  await writeFile(path.join(root, 'zeta.py'), 'print(1)\n');
  await writeFile(path.join(root, 'alpha.py'), 'print(2)\n');
  await writeFile(path.join(root, 'pkg', 'util.py'), 'print(3)\n');
  await writeFile(path.join(root, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');

  const { tree, truncated } = await listWorkspaceTree(root);
  assert.equal(truncated, false);
  assert.deepEqual(tree.map((node) => node.name), ['pkg', 'alpha.py', 'zeta.py']);
  assert.deepEqual(tree[0].children.map((node) => node.path), ['pkg/util.py']);
});

test('file operations round-trip inside the workspace', async (t) => {
  const root = await temporaryDirectory('sandkasten-files-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'main.py'), 'a deliberately longer initial value\n');

  assert.equal(await readWorkspaceFile(root, 'main.py'), 'a deliberately longer initial value\n');
  await writeWorkspaceFile(root, 'main.py', 'short\n');
  assert.equal(await readFile(path.join(root, 'main.py'), 'utf8'), 'short\n');

  await createWorkspaceFile(root, 'nested/new.py', 'print("new")\n');
  assert.equal(await readWorkspaceFile(root, 'nested/new.py'), 'print("new")\n');
  await assert.rejects(() => createWorkspaceFile(root, 'nested/new.py', ''), /already exists/);

  await deleteWorkspaceFile(root, 'nested/new.py');
  await assert.rejects(() => readWorkspaceFile(root, 'nested/new.py'), /not found/);
  await assert.rejects(() => writeWorkspaceFile(root, 'missing.py', 'x'), /not found/);
  await assert.rejects(() => readWorkspaceFile(root, '../outside.py'), /workspace/i);
});

test('folders are created inside the workspace and appear in the tree', async (t) => {
  const root = await temporaryDirectory('sandkasten-folders-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'main.py'), 'print(hello)\n');

  assert.deepEqual(await createWorkspaceFolder(root, 'pkg/deep'), { path: 'pkg/deep' });
  assert.equal((await readWorkspaceFile(root, 'main.py')).length > 0, true);
  await createWorkspaceFile(root, 'pkg/deep/util.py', 'print(util)\n');

  const { tree } = await listWorkspaceTree(root);
  assert.deepEqual(tree.map((node) => `${node.type}:${node.path}`), ['directory:pkg', 'file:main.py']);
  assert.deepEqual(tree[0].children.map((node) => `${node.type}:${node.path}`), ['directory:pkg/deep']);

  // Creating an existing folder or a name that collides with a file is refused
  // instead of quietly succeeding, and paths still cannot escape the root.
  await assert.rejects(() => createWorkspaceFolder(root, 'pkg/deep'), /already exists/);
  await assert.rejects(() => createWorkspaceFolder(root, 'main.py'), /already exists/);
  await assert.rejects(() => createWorkspaceFolder(root, '../outside'), /workspace/i);
  await assert.rejects(() => createWorkspaceFolder(root, 'a/b/c/d/e/f/g'), /depth/i);
});

test('file writes are bounded by the workspace size limit', async (t) => {
  const root = await temporaryDirectory('sandkasten-size-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'big.py'), '');
  await assert.rejects(() => writeWorkspaceFile(root, 'big.py', 'x'.repeat(2 * 1024 * 1024 + 1)), /2 MiB/);
});

test('file operations reject symbolic-link leaves without changing their targets', async (t) => {
  const root = await temporaryDirectory('sandkasten-link-root-');
  const outside = await temporaryDirectory('sandkasten-link-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const secret = path.join(outside, 'secret.txt');
  const link = path.join(root, 'linked-secret.txt');
  await writeFile(secret, 'outside secret');
  await writeFile(path.join(root, 'local.txt'), 'local content');
  if (!(await createTestSymlink(t, secret, link, 'file'))) return;

  await assert.rejects(() => readWorkspaceFile(root, 'linked-secret.txt'), /symbolic link/i);
  await assert.rejects(() => writeWorkspaceFile(root, 'linked-secret.txt', 'overwritten'), /symbolic link/i);
  await assert.rejects(() => createWorkspaceFile(root, 'linked-secret.txt', 'created'), /symbolic link/i);
  await assert.rejects(() => deleteWorkspaceFile(root, 'linked-secret.txt'), /symbolic link/i);

  assert.equal(await readFile(secret, 'utf8'), 'outside secret');
  assert.equal((await lstat(link)).isSymbolicLink(), true, 'a rejected link is left in place');
  assert.equal(await readWorkspaceFile(root, 'local.txt'), 'local content');
});

test('file and folder operations reject directory symlinks that escape the workspace', async (t) => {
  const root = await temporaryDirectory('sandkasten-dir-link-root-');
  const outside = await temporaryDirectory('sandkasten-dir-link-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret');
  if (!(await createTestSymlink(
    t,
    outside,
    path.join(root, 'linked-directory'),
    process.platform === 'win32' ? 'junction' : 'dir',
  ))) return;

  await assert.rejects(() => readWorkspaceFile(root, 'linked-directory/secret.txt'), /symbolic link/i);
  await assert.rejects(() => writeWorkspaceFile(root, 'linked-directory/secret.txt', 'overwritten'), /symbolic link/i);
  await assert.rejects(() => createWorkspaceFile(root, 'linked-directory/new.txt', 'created'), /symbolic link/i);
  await assert.rejects(() => createWorkspaceFolder(root, 'linked-directory/nested/folder'), /symbolic link/i);
  await assert.rejects(() => deleteWorkspaceFile(root, 'linked-directory/secret.txt'), /symbolic link/i);

  assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside secret');
  assert.deepEqual(await readdir(outside), ['secret.txt'], 'no files or folders are created outside the workspace');
});

test('a bound workspace rejects a root replaced by a directory symlink', async (t) => {
  const parent = await temporaryDirectory('sandkasten-root-rebind-');
  const root = path.join(parent, 'workspace');
  const moved = path.join(parent, 'workspace-original');
  const outside = path.join(parent, 'outside');
  t.after(() => rm(parent, { recursive: true, force: true }));
  await mkdir(root);
  await mkdir(outside);
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret');
  await writeFile(path.join(outside, 'removable.txt'), 'outside removable');

  const session = createWorkspaceSession();
  await session.setRoot(root);
  const boundRoot = session.canonicalRoot;
  assert.ok(boundRoot, 'opening a workspace must retain its canonical root identity');

  await rename(root, moved);
  if (!(await createTestSymlink(t, outside, root, process.platform === 'win32' ? 'junction' : 'dir'))) return;

  await assert.rejects(() => readWorkspaceFile(boundRoot, 'secret.txt'), /workspace root changed/i);
  await assert.rejects(() => writeWorkspaceFile(boundRoot, 'secret.txt', 'overwritten'), /workspace root changed/i);
  await assert.rejects(() => createWorkspaceFile(boundRoot, 'created.txt', 'created'), /workspace root changed/i);
  await assert.rejects(() => createWorkspaceFolder(boundRoot, 'created-folder'), /workspace root changed/i);
  await assert.rejects(() => deleteWorkspaceFile(boundRoot, 'removable.txt'), /workspace root changed/i);
  await assert.rejects(() => listWorkspaceTree(boundRoot), /workspace root changed/i);
  await assert.rejects(() => resolveWorkspaceEntry(boundRoot, 'secret.txt'), /workspace root changed/i);
  await assert.rejects(() => verifyWorkspaceRoot(boundRoot), /workspace root changed/i);

  assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside secret');
  assert.equal(await readFile(path.join(outside, 'removable.txt'), 'utf8'), 'outside removable');
  assert.deepEqual((await readdir(outside)).sort(), ['removable.txt', 'secret.txt']);
});

test('a bound workspace rejects a different directory at the opened root path', async (t) => {
  const parent = await temporaryDirectory('sandkasten-root-identity-');
  const root = path.join(parent, 'workspace');
  const moved = path.join(parent, 'workspace-original');
  t.after(() => rm(parent, { recursive: true, force: true }));
  await mkdir(root);

  const session = createWorkspaceSession();
  await session.setRoot(root);
  const boundRoot = session.canonicalRoot;

  await rename(root, moved);
  await mkdir(root);
  await writeFile(path.join(root, 'replacement.txt'), 'replacement');

  await assert.rejects(() => readWorkspaceFile(boundRoot, 'replacement.txt'), /workspace root changed/i);
  await assert.rejects(() => writeWorkspaceFile(boundRoot, 'replacement.txt', 'overwritten'), /workspace root changed/i);
  await assert.rejects(() => deleteWorkspaceFile(boundRoot, 'replacement.txt'), /workspace root changed/i);
  assert.equal(await readFile(path.join(root, 'replacement.txt'), 'utf8'), 'replacement');
});

test('a bound workspace still performs normal operations inside its canonical root', async (t) => {
  const root = await temporaryDirectory('sandkasten-bound-root-');
  t.after(() => rm(root, { recursive: true, force: true }));

  const session = createWorkspaceSession();
  await session.setRoot(root);
  const boundRoot = session.canonicalRoot;

  await createWorkspaceFolder(boundRoot, 'pkg');
  await createWorkspaceFile(boundRoot, 'pkg/main.py', 'print("one")\n');
  assert.equal(await readWorkspaceFile(boundRoot, 'pkg/main.py'), 'print("one")\n');
  await writeWorkspaceFile(boundRoot, 'pkg/main.py', 'print("two")\n');
  assert.equal(await readWorkspaceFile(boundRoot, 'pkg/main.py'), 'print("two")\n');
  const entry = await resolveWorkspaceEntry(boundRoot, 'pkg/main.py');
  assert.equal(entry.absolute, path.join(session.root, 'pkg', 'main.py'));
  assert.equal(entry.workingDirectory, path.join(session.root, 'pkg'));
  assert.equal(entry.normalized, 'pkg/main.py');
  await deleteWorkspaceFile(boundRoot, 'pkg/main.py');
  assert.equal(await lstat(path.join(root, 'pkg/main.py')).catch(() => null), null);
});

test('workspace entry resolution rejects symlinks and supports allowed missing tails', async (t) => {
  const root = await temporaryDirectory('sandkasten-entry-root-');
  const outside = await temporaryDirectory('sandkasten-entry-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(path.join(root, 'pkg'));
  await writeFile(path.join(root, 'pkg', 'main.py'), 'print(1)\n');
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret');
  if (!(await createTestSymlink(t, path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'), 'file'))) return;
  if (!(await createTestSymlink(t, outside, path.join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir'))) return;

  const existing = await resolveWorkspaceEntry(root, './pkg//main.py');
  assert.equal(existing.absolute, path.join(root, 'pkg', 'main.py'));
  assert.equal(existing.workingDirectory, path.join(root, 'pkg'));
  assert.equal(existing.normalized, 'pkg/main.py');

  const missing = await resolveWorkspaceEntry(root, 'future/dir/file.py', { allowMissing: true });
  assert.equal(missing.absolute, path.join(root, 'future', 'dir', 'file.py'));
  assert.equal(missing.workingDirectory, path.join(root, 'future', 'dir'));
  await assert.rejects(() => resolveWorkspaceEntry(root, 'future/dir/file.py'), (error) => error?.code === 'ENOENT');

  await assert.rejects(() => resolveWorkspaceEntry(root, 'linked.txt'), /symbolic link/i);
  await assert.rejects(() => resolveWorkspaceEntry(root, 'linked-dir/secret.txt'), /symbolic link/i);
  await assert.rejects(() => resolveWorkspaceEntry(root, 'linked-dir/new/file.py', { allowMissing: true }), /symbolic link/i);
  await assert.rejects(() => resolveWorkspaceEntry(root, '../escape.py'), /workspace/i);
  await assert.rejects(() => verifyWorkspaceRoot('   '), /open a workspace folder/i);
});

test('the workspace tree skips symlinked files and directories that point outside', async (t) => {
  const root = await temporaryDirectory('sandkasten-tree-link-root-');
  const outside = await temporaryDirectory('sandkasten-tree-link-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(root, 'local.txt'), 'local\n');
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret\n');
  await mkdir(path.join(outside, 'nested'));
  await writeFile(path.join(outside, 'nested', 'inside.txt'), 'outside nested\n');
  if (!(await createTestSymlink(t, path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'), 'file'))) return;
  if (!(await createTestSymlink(t, outside, path.join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir'))) return;

  const { tree } = await listWorkspaceTree(root);
  assert.deepEqual(tree.map((node) => node.path), ['local.txt']);
  await assert.rejects(() => listWorkspaceTree(path.join(root, 'local.txt')), /not found/i);
});

test('a folder whose post-create recheck fails is removed again without touching a link target', async (t) => {
  const root = await temporaryDirectory('sandkasten-cleanup-root-');
  const outside = await temporaryDirectory('sandkasten-cleanup-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret');
  const probe = path.join(root, 'probe-link');
  if (!(await createTestSymlink(t, outside, probe, process.platform === 'win32' ? 'junction' : 'dir'))) return;
  await rm(probe, { recursive: true, force: true });

  const target = path.join(root, 'created');
  const require = createRequire(import.meta.url);
  const fsPromises = require('node:fs/promises');
  const originalMkdir = fsPromises.mkdir;
  let swapped = false;
  fsPromises.mkdir = async (...args) => {
    const result = await originalMkdir(...args);
    if (!swapped && path.resolve(String(args[0])) === path.resolve(target)) {
      swapped = true;
      await fsPromises.rm(target, { recursive: true, force: true });
      await fsPromises.symlink(outside, target, process.platform === 'win32' ? 'junction' : 'dir');
    }
    return result;
  };
  syncBuiltinESMExports();
  t.after(() => {
    fsPromises.mkdir = originalMkdir;
    syncBuiltinESMExports();
  });

  await assert.rejects(() => createWorkspaceFolder(root, 'created'), /symbolic link/i);
  assert.equal(swapped, true, 'the post-create recheck must have been reached');
  assert.equal(await lstat(target).catch(() => null), null, 'the failed folder cleanup must not leave the entry behind');
  assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside secret');
});

test('a workspace session remembers and restores the opened folder', async (t) => {
  const root = await temporaryDirectory('sandkasten-session-');
  const storeRoot = await temporaryDirectory('sandkasten-store-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(storeRoot, { recursive: true, force: true }));
  const storeFile = path.join(storeRoot, 'workspace.json');

  const session = createWorkspaceSession({ storeFile });
  assert.equal(session.current(), null);
  assert.equal(await session.restore(), null);
  const opened = await session.setRoot(root);
  assert.equal(opened.path, path.resolve(root));
  assert.equal(opened.name, path.basename(root));

  const reopened = createWorkspaceSession({ storeFile });
  assert.equal((await reopened.restore())?.path, path.resolve(root));
  assert.equal(await reopened.clear(), null);
  assert.equal(await createWorkspaceSession({ storeFile }).restore(), null);
});

test('a missing folder is rejected instead of silently cleared', async () => {
  const session = createWorkspaceSession();
  await assert.rejects(() => session.setRoot(path.join(os.tmpdir(), 'sandkasten-does-not-exist-42')), /not found/);
});
