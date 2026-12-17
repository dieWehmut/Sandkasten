import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { IPC_CHANNELS, registerDesktopIpc, resolveInitialWorkspace } from '../src/ipc.mjs';
import { createWorkspaceSession } from '../src/workspace.mjs';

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

function fakeIpcMain() {
  const handlers = new Map();
  return {
    handlers,
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    invoke(channel, ...args) {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`no handler registered for ${channel}`);
      return handler({ senderFrame: {} }, ...args);
    },
  };
}

async function harness(t, { runner = {}, isolated } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-ipc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'main.py'), 'print("ipc")\n');
  const ipcMain = fakeIpcMain();
  const session = createWorkspaceSession();
  const localRunner = {
    detect: async () => [{ language: 'python', label: 'Python', command: 'python', available: true, extensions: ['.py'] }],
    run: async (request) => ({ jobId: request.jobId, status: 'JOB_STATUS_SUCCEEDED', language: request.language, stdout: 'ipc\n', stderr: '' }),
    stop: async (jobId) => jobId === 'job-1',
    ...runner,
  };
  registerDesktopIpc({
    ipcMain,
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    runner: localRunner,
    isolated,
    session,
    getWindow: () => undefined,
  });
  return { root, ipcMain, session, localRunner };
}

test('workspace IPC requires an opened folder and confines every path', async (t) => {
  const { root, ipcMain, session } = await harness(t);

  assert.deepEqual(await ipcMain.invoke(IPC_CHANNELS.workspaceList), [], 'a closed workspace lists no files');
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'main.py'), /open a workspace folder/i);

  await session.setRoot(root);
  const tree = await ipcMain.invoke(IPC_CHANNELS.workspaceList);
  assert.deepEqual(tree.map((node) => node.path), ['main.py']);
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'main.py'), 'print("ipc")\n');

  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, '../secret.txt'), /workspace/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, ''), /non-empty string/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceWrite, 'main.py', 42), /content must be a non-empty string|content must be a string/i);

  await ipcMain.invoke(IPC_CHANNELS.workspaceWrite, 'main.py', 'print("written")\n');
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'main.py'), 'print("written")\n');
  await ipcMain.invoke(IPC_CHANNELS.workspaceCreate, 'extra.py', 'print("extra")\n');
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'extra.py'), 'print("extra")\n');
  await ipcMain.invoke(IPC_CHANNELS.workspaceRemove, 'extra.py');
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'extra.py'), /not found/);

  // Search runs in the main process, so the renderer only sends the query and
  // the case flag; the walk and its bounds never leave this side.
  await ipcMain.invoke(IPC_CHANNELS.workspaceCreateFolder, 'pkg');
  await ipcMain.invoke(IPC_CHANNELS.workspaceCreate, 'pkg/extra.py', 'print("needle")\n');
  const found = await ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: 'needle' });
  assert.deepEqual(found.files.map((file) => file.path), ['pkg/extra.py']);
  assert.equal(found.fileCount, 1);
  assert.equal(found.matchCount, 1);
  assert.equal((await ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: 'NEEDLE' })).fileCount, 1);
  assert.equal((await ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: 'NEEDLE', caseSensitive: true })).fileCount, 0);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: '  ' }), /query/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceSearch, {}), /query/i);
});

test('workspace IPC rejects file operations after the opened root is rebound', async (t) => {
  const isolated = {
    detect: async () => ({ available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true }),
    run: async () => { throw new Error('isolated runner must not be reached after a rebound'); },
    stop: async () => false,
  };
  const { root, ipcMain, session } = await harness(t, { isolated });
  const moved = `${root}-original`;
  const outside = `${root}-outside`;
  t.after(() => rm(moved, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(outside);
  await writeFile(path.join(outside, 'secret.txt'), 'outside secret');
  await writeFile(path.join(outside, 'removable.txt'), 'outside removable');
  await session.setRoot(root);

  await rename(root, moved);
  if (!(await createTestSymlink(t, outside, root, process.platform === 'win32' ? 'junction' : 'dir'))) return;

  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'secret.txt'), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceWrite, 'secret.txt', 'overwritten'), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceCreate, 'created.txt', 'created'), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceCreateFolder, 'created-folder'), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRemove, 'removable.txt'), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceList), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: 'secret' }), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceStatus), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceStage, { paths: ['removable.txt'] }), /workspace root changed/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceCommit, { message: 'blocked' }), /workspace root changed/i);
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-rebound', path: 'main.py', language: 'python' }),
    /workspace root changed/i,
  );
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-rebound', path: 'main.py', language: 'python', command: 'python3' }),
    /workspace root changed/i,
  );

  assert.equal(await readFile(path.join(outside, 'secret.txt'), 'utf8'), 'outside secret');
  assert.equal(await readFile(path.join(outside, 'removable.txt'), 'utf8'), 'outside removable');
  assert.deepEqual((await readdir(outside)).sort(), ['removable.txt', 'secret.txt']);
});

test('workspace IPC refuses symlink file and directory escapes for list, search, git, and runners', async (t) => {
  const seen = [];
  const isolated = {
    detect: async () => ({ available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true }),
    run: async (request) => { seen.push(request); return { jobId: request.jobId, status: 'JOB_STATUS_SUCCEEDED' }; },
    stop: async () => false,
  };
  const { root, ipcMain, session } = await harness(t, { isolated });
  const outside = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-ipc-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(path.join(outside, 'secret.txt'), 'outside needle\n');
  if (!(await createTestSymlink(t, path.join(outside, 'secret.txt'), path.join(root, 'linked-secret.txt'), 'file'))) return;
  if (!(await createTestSymlink(t, outside, path.join(root, 'linked-dir'), process.platform === 'win32' ? 'junction' : 'dir'))) return;
  await session.setRoot(root);

  assert.deepEqual((await ipcMain.invoke(IPC_CHANNELS.workspaceList)).map((node) => node.path), ['main.py']);
  const searched = await ipcMain.invoke(IPC_CHANNELS.workspaceSearch, { query: 'needle' });
  assert.equal(searched.fileCount, 0);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceRead, 'linked-secret.txt'), /symbolic link/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceStage, { paths: ['linked-secret.txt'] }), /symbolic link/i);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceStage, { paths: ['linked-dir/secret.txt'] }), /symbolic link/i);
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-link', path: 'linked-secret.txt', language: 'python' }),
    /symbolic link/i,
  );
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-link-dir', path: 'linked-dir/secret.txt', language: 'python' }),
    /symbolic link/i,
  );
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-link', path: 'linked-secret.txt', language: 'python', command: 'python3' }),
    /symbolic link/i,
  );
  await assert.rejects(
    () => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-link-dir', path: 'linked-dir/secret.txt', language: 'python', command: 'python3' }),
    /symbolic link/i,
  );
  assert.deepEqual(seen, [], 'no runner may receive a symlinked path');
});

test('source control IPC reports the repository and refuses anything outside the root', async (t) => {
  const { root, ipcMain, session } = await harness(t);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const git = (args) => run('git', ['-c', 'user.email=ipc@example.com', '-c', 'user.name=IPC Test', ...args], { cwd: root });
  await git(['init', '--initial-branch=main']);
  // `workspaceCommit` commits through the app, which passes no identity, and a
  // CI runner has no machine-wide one. Pin it on the fixture repository.
  await git(['config', 'user.email', 'ipc@example.com']);
  await git(['config', 'user.name', 'IPC Test']);
  await git(['add', '.']);
  await git(['commit', '-m', 'first commit']);
  await writeFile(path.join(root, 'main.py'), 'print("changed")\n');
  await session.setRoot(root);

  const status = await ipcMain.invoke(IPC_CHANNELS.workspaceStatus);
  assert.equal(status.isRepository, true);
  assert.equal(status.branch, 'main');
  assert.deepEqual(status.changes.map((change) => [change.path, change.status]), [['main.py', 'modified']]);
  assert.deepEqual(status.history.map((entry) => entry.subject), ['first commit']);

  // Staging returns the refreshed status, and a path outside the folder is refused.
  const staged = await ipcMain.invoke(IPC_CHANNELS.workspaceStage, { paths: ['main.py'] });
  assert.equal(staged.stagedCount, 1);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceStage, { paths: ['../escape.py'] }), /workspace/i);

  const committed = await ipcMain.invoke(IPC_CHANNELS.workspaceCommit, { message: 'second commit' });
  assert.equal(committed.stagedCount, 0);
  assert.deepEqual(committed.history.map((entry) => entry.subject), ['second commit', 'first commit']);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.workspaceCommit, { message: '  ' }), /commit message/i);
});

test('the folder dialog opens exactly one directory and reports cancellation', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-ipc-open-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  async function invokeWithDialog(dialogResult) {
    const ipcMain = fakeIpcMain();
    const session = createWorkspaceSession();
    let seenOptions;
    registerDesktopIpc({
      ipcMain,
      dialog: {
        async showOpenDialog(...args) {
          seenOptions = args.at(-1);
          return dialogResult;
        },
      },
      runner: { detect: async () => [], run: async () => ({}), stop: async () => false },
      session,
      getWindow: () => undefined,
    });
    return { result: await ipcMain.invoke(IPC_CHANNELS.workspaceOpenFolder), session, ipcMain, options: () => seenOptions };
  }

  const canceled = await invokeWithDialog({ canceled: true, filePaths: [] });
  assert.equal(canceled.result, null, 'a canceled dialog keeps the workspace closed');
  assert.equal(canceled.session.root, undefined);

  const selected = await invokeWithDialog({ canceled: false, filePaths: [root] });
  assert.deepEqual(selected.options().properties, ['openDirectory', 'createDirectory']);
  assert.equal(selected.result.path, path.resolve(root));
  assert.equal(selected.result.name, path.basename(root));
  assert.equal((await selected.ipcMain.invoke(IPC_CHANNELS.workspaceRoot)).path, path.resolve(root));

  const empty = await invokeWithDialog({ canceled: false, filePaths: [] });
  assert.equal(empty.result, null);
});

test('local execution IPC validates its request and forwards to the runner', async (t) => {
  const { root, ipcMain, session } = await harness(t);
  const detected = await ipcMain.invoke(IPC_CHANNELS.localDetect);
  assert.equal(detected[0].language, 'python');

  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-1', path: 'main.py', language: 'python' }), /open a workspace folder/i);
  await session.setRoot(root);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.localRun, null), /local run request/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: '', path: 'main.py', language: 'python' }), /jobId/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-1', path: 'main.py', language: '' }), /language/);

  const result = await ipcMain.invoke(IPC_CHANNELS.localRun, { jobId: 'job-1', path: 'main.py', language: 'python' });
  assert.equal(result.stdout, 'ipc\n');
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.localStop, 'job-1'), true);
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.localStop, 'job-2'), false);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.localStop, ''), /jobId/);
});

test('isolated execution resolves the path inside the root and forwards the request', async (t) => {
  const seen = [];
  const isolated = {
    detect: async () => ({ available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true }),
    run: async (request, context) => {
      seen.push({ request, context });
      return { jobId: request.jobId, status: 'JOB_STATUS_SUCCEEDED', language: request.language, stdout: 'sandboxed\n', stderr: '' };
    },
    stop: async (jobId) => jobId === 'job-9',
  };
  const { root, ipcMain, session } = await harness(t, { isolated });

  assert.deepEqual(
    await ipcMain.invoke(IPC_CHANNELS.isolatedDetect),
    { available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true },
  );

  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-9', path: 'main.py', language: 'python', command: 'python3' }), /open a workspace folder/i);
  await session.setRoot(root);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, null), /isolated run request/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: '', path: 'main.py', language: 'python', command: 'python3' }), /jobId/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-9', path: 'main.py', language: 'python' }), /command/);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-9', path: '../escape.py', language: 'python', command: 'python3' }), /workspace/i);

  const result = await ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-9', path: 'main.py', language: 'python', command: 'python3' });
  assert.equal(result.stdout, 'sandboxed\n');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].request.absolutePath, path.join(path.resolve(root), 'main.py'));
  assert.deepEqual(seen[0].request.args, ['{file}'], 'a missing arg list defaults to the file placeholder');
  assert.equal(seen[0].context.root, path.resolve(root));

  assert.equal(await ipcMain.invoke(IPC_CHANNELS.isolatedStop, 'job-9'), true);
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.isolatedStop, 'other'), false);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedStop, ''), /jobId/);
});

test('a build without an isolated runner reports it as unavailable instead of failing', async (t) => {
  const { ipcMain } = await harness(t);
  assert.deepEqual(
    await ipcMain.invoke(IPC_CHANNELS.isolatedDetect),
    { available: false, distro: '', pidIsolated: false, networkBlocked: false },
  );
  assert.equal(await ipcMain.invoke(IPC_CHANNELS.isolatedStop, 'job-1'), false);
  await assert.rejects(() => ipcMain.invoke(IPC_CHANNELS.isolatedRun, { jobId: 'job-1', path: 'main.py', language: 'python', command: 'python3' }), /not available in this build/i);
});

test('the initial workspace honours the environment override before the stored folder', async (t) => {
  const first = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-initial-'));
  const second = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-initial-'));
  const store = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-initial-store-'));
  t.after(() => rm(first, { recursive: true, force: true }));
  t.after(() => rm(second, { recursive: true, force: true }));
  t.after(() => rm(store, { recursive: true, force: true }));
  const session = createWorkspaceSession({ storeFile: path.join(store, 'workspace.json') });
  await session.setRoot(first);

  assert.equal((await resolveInitialWorkspace(session, {}))?.path, path.resolve(first));
  assert.equal((await resolveInitialWorkspace(session, { SANDKASTEN_WORKSPACE_ROOT: second }))?.path, path.resolve(second));
  await assert.rejects(
    () => resolveInitialWorkspace(session, { SANDKASTEN_WORKSPACE_ROOT: path.join(os.tmpdir(), 'sandkasten-missing-9') }),
    /not found/,
  );
});

test('preview and endpoint IPC forward narrow validated requests to main-process services', async () => {
  const handlers = new Map();
  const calls = [];
  registerDesktopIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    dialog: {},
    runner: {},
    session: {},
    preview: {
      show: (html) => { calls.push(['show', html]); return 'sandkasten-preview://preview/token-1'; },
      release: (url) => { calls.push(['release', url]); return true; },
    },
    apiEndpoint: {
      set: async (value) => {
        calls.push(['endpoint', value]);
        return { changed: true, apiBaseUrl: 'https://team.example.com' };
      },
    },
  });
  const invoke = (channel, ...args) => handlers.get(channel)({ senderFrame: {} }, ...args);
  assert.equal(await invoke(IPC_CHANNELS.previewShow, '<h1>Preview</h1>'), 'sandkasten-preview://preview/token-1');
  assert.equal(await invoke(IPC_CHANNELS.previewRelease, 'sandkasten-preview://preview/token-1'), true);
  assert.deepEqual(await invoke(IPC_CHANNELS.apiEndpointSet, 'https://team.example.com'), {
    changed: true,
    apiBaseUrl: 'https://team.example.com',
  });
  assert.deepEqual(calls, [
    ['show', '<h1>Preview</h1>'],
    ['release', 'sandkasten-preview://preview/token-1'],
    ['endpoint', 'https://team.example.com'],
  ]);
  await assert.rejects(() => invoke(IPC_CHANNELS.previewShow, 42), /string/);
  await assert.rejects(() => invoke(IPC_CHANNELS.previewRelease, null), /string/);
  await assert.rejects(() => invoke(IPC_CHANNELS.apiEndpointSet, null), /string/);

  const unavailable = new Map();
  registerDesktopIpc({
    ipcMain: { handle: (channel, handler) => unavailable.set(channel, handler) },
    dialog: {}, runner: {}, session: {},
  });
  const invokeUnavailable = (channel, ...args) => unavailable.get(channel)({ senderFrame: {} }, ...args);
  await assert.rejects(() => invokeUnavailable(IPC_CHANNELS.previewShow, '<h1>x</h1>'), /unavailable/i);
  assert.equal(await invokeUnavailable(IPC_CHANNELS.previewRelease, 'sandkasten-preview://preview/token-1'), false);
  await assert.rejects(() => invokeUnavailable(IPC_CHANNELS.apiEndpointSet, ''), /unavailable/i);
});
