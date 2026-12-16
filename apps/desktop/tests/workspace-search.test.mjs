import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createWorkspaceSession } from '../src/workspace.mjs';
import { searchWorkspaceFiles } from '../src/workspace-search.mjs';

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

test('search walks the open folder, ignores heavy directories, and reports line matches', async (t) => {
  const root = await temporaryDirectory('sandkasten-search-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'pkg'));
  await mkdir(path.join(root, 'node_modules'));
  await writeFile(path.join(root, 'main.py'), 'print("alpha")\nprint("beta")\n');
  await writeFile(path.join(root, 'pkg', 'util.py'), 'def alpha():\n    return alpha\n');
  await writeFile(path.join(root, 'node_modules', 'dep.js'), 'const alpha = 1;\n');
  await writeFile(path.join(root, 'notes.txt'), 'alpha\n');
  await writeFile(path.join(root, 'binary.bin'), Buffer.from([0x00, 0x61, 0x6c, 0x70, 0x68, 0x61, 0x00]));

  const result = await searchWorkspaceFiles(root, 'alpha');
  // One entry per matching line, ordered by path, with the line and its text.
  assert.deepEqual(result.files.map((file) => file.path), ['main.py', 'notes.txt', 'pkg/util.py']);
  assert.deepEqual(result.files.map((file) => file.name), ['main.py', 'notes.txt', 'util.py']);
  assert.deepEqual(result.files.map((file) => file.matches.length), [1, 1, 2]);
  assert.deepEqual(result.files[0].matches, [{ line: 1, text: 'print("alpha")' }]);
  assert.deepEqual(result.files[2].matches, [
    { line: 1, text: 'def alpha():' },
    { line: 2, text: 'return alpha' },
  ]);
  // Ignored directories are never searched, and a NUL byte marks a binary file.
  assert.equal(result.files.some((file) => file.path.startsWith('node_modules/')), false);
  assert.equal(result.files.some((file) => file.path === 'binary.bin'), false);
  assert.equal(result.truncated, false);
  assert.equal(result.fileCount, 3);
  assert.equal(result.matchCount, 4);
});

test('search honours case sensitivity and bounds its result set loudly', async (t) => {
  const root = await temporaryDirectory('sandkasten-search-cap-');
  t.after(() => rm(root, { recursive: true, force: true }));
  for (let index = 0; index < 8; index += 1) {
    await writeFile(path.join(root, `file-${index}.py`), 'Needle\nneedle\n');
  }

  // One result per matching line, so the mixed-case file contributes two rows
  // to the insensitive search and one to the sensitive one.
  const insensitive = await searchWorkspaceFiles(root, 'needle');
  assert.equal(insensitive.fileCount, 8);
  assert.equal(insensitive.matchCount, 16);

  const sensitive = await searchWorkspaceFiles(root, 'Needle', { caseSensitive: true });
  assert.equal(sensitive.fileCount, 8);
  assert.equal(sensitive.matchCount, 8);

  const capped = await searchWorkspaceFiles(root, 'needle', { maxMatches: 3 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.matchCount, 3);
  assert.equal(capped.fileCount, 2);
});

test('search rejects an empty query and refuses a folder that is not open', async () => {
  await assert.rejects(() => searchWorkspaceFiles(os.tmpdir(), '   '), /search query/i);
  await assert.rejects(() => searchWorkspaceFiles(path.join(os.tmpdir(), 'sandkasten-missing-search-1'), 'x'), /not found/i);
});

test('search never follows symlinked files or directories out of the workspace', async (t) => {
  const root = await temporaryDirectory('sandkasten-search-link-root-');
  const outside = await temporaryDirectory('sandkasten-search-link-outside-');
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(root, 'local.txt'), 'needle local\n');
  await writeFile(path.join(outside, 'secret.txt'), 'needle outside\n');
  await mkdir(path.join(outside, 'nested'));
  await writeFile(path.join(outside, 'nested', 'inside.txt'), 'needle nested\n');
  if (!(await createTestSymlink(t, path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'), 'file'))) return;
  if (!(await createTestSymlink(t, outside, path.join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir'))) return;

  const result = await searchWorkspaceFiles(root, 'needle');
  assert.deepEqual(result.files.map((file) => file.path), ['local.txt']);
  assert.equal(result.matchCount, 1);
});

test('search rejects a bound workspace whose root was replaced by a symlink', async (t) => {
  const parent = await temporaryDirectory('sandkasten-search-rebind-');
  const root = path.join(parent, 'workspace');
  const moved = path.join(parent, 'workspace-original');
  const outside = path.join(parent, 'outside');
  t.after(() => rm(parent, { recursive: true, force: true }));
  await mkdir(root);
  await mkdir(outside);
  await writeFile(path.join(outside, 'secret.txt'), 'outside needle\n');
  const session = createWorkspaceSession();
  await session.setRoot(root);
  const boundRoot = session.canonicalRoot;

  await rename(root, moved);
  if (!(await createTestSymlink(t, outside, root, process.platform === 'win32' ? 'junction' : 'dir'))) return;

  await assert.rejects(() => searchWorkspaceFiles(boundRoot, 'needle'), /workspace root changed/i);
});
