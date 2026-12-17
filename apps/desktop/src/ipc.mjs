// IPC surface between the sandboxed renderer and the main process. Every
// handler validates its arguments and every filesystem call is confined to the
// folder the user opened through the native dialog.
import { pathToFileURL } from 'node:url';

import { buildMenuTemplate } from './menu.mjs';
import { WINDOW_CHROME_THEMES } from './navigation.mjs';
import {
  createWorkspaceFile,
  createWorkspaceFolder,
  deleteWorkspaceFile,
  listWorkspaceTree,
  readWorkspaceFile,
  resolveWorkspaceEntry,
  writeWorkspaceFile,
} from './workspace.mjs';
import { searchWorkspaceFiles } from './workspace-search.mjs';
import { commitWorkspaceChanges, readWorkspaceStatus, stageWorkspaceChanges } from './source-control.mjs';

export const IPC_CHANNELS = {
  workspaceOpenFolder: 'sandkasten:workspace:open-folder',
  workspaceRoot: 'sandkasten:workspace:root',
  workspaceList: 'sandkasten:workspace:list',
  workspaceRead: 'sandkasten:workspace:read',
  workspaceWrite: 'sandkasten:workspace:write',
  workspaceCreate: 'sandkasten:workspace:create',
  workspaceCreateFolder: 'sandkasten:workspace:create-folder',
  workspaceRemove: 'sandkasten:workspace:remove',
  workspaceSearch: 'sandkasten:workspace:search',
  remoteList: 'sandkasten:remote:list',
  remoteRemember: 'sandkasten:remote:remember',
  remoteForget: 'sandkasten:remote:forget',
  remoteOpen: 'sandkasten:remote:open',
  workspaceStatus: 'sandkasten:workspace:status',
  workspaceStage: 'sandkasten:workspace:stage',
  workspaceCommit: 'sandkasten:workspace:commit',
  localDetect: 'sandkasten:local:detect',
  localRun: 'sandkasten:local:run',
  localStop: 'sandkasten:local:stop',
  isolatedDetect: 'sandkasten:isolated:detect',
  isolatedRun: 'sandkasten:isolated:run',
  isolatedStop: 'sandkasten:isolated:stop',
  chromeSetTheme: 'sandkasten:chrome:set-theme',
  chromeShowMenu: 'sandkasten:chrome:show-menu',
  previewShow: 'sandkasten:preview:show',
  previewRelease: 'sandkasten:preview:release',
  apiEndpointSet: 'sandkasten:api:set-endpoint',
  terminalProfiles: 'sandkasten:terminal:profiles',
  terminalCreate: 'sandkasten:terminal:create',
  terminalAttach: 'sandkasten:terminal:attach',
  terminalWrite: 'sandkasten:terminal:write',
  terminalResize: 'sandkasten:terminal:resize',
  terminalClose: 'sandkasten:terminal:close',
  terminalSetFocused: 'sandkasten:terminal:set-focused',
  terminalData: 'sandkasten:terminal:data',
  terminalExit: 'sandkasten:terminal:exit',
  menu: 'sandkasten:menu',
};

function assertString(value, label, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.trim() === '')) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

// File operations use the identity captured when the folder was opened. The
// plain root path remains available for display and for consumers that resolve
// the path themselves, but it cannot be used as a filesystem capability here.
function requireCanonicalRoot(session) {
  const root = session.canonicalRoot;
  if (!root) throw new Error('Open a workspace folder before using the local workspace.');
  return root;
}

async function resolveRunnerPath(root, relativePath, options) {
  return resolveWorkspaceEntry(root, relativePath, options).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
    throw error;
  });
}

export async function resolveInitialWorkspace(session, environment = process.env) {
  const requested = environment.SANDKASTEN_WORKSPACE_ROOT;
  if (typeof requested === 'string' && requested.trim() !== '') {
    return session.setRoot(requested.trim());
  }
  return session.restore();
}

export function registerWindowChromeIpc({ ipcMain, Menu, getWindowForContents, bundledIndex, platform = process.platform }) {
  const bundledUrl = pathToFileURL(bundledIndex).href;
  const trustedWindow = (event) => {
    const sender = event?.sender;
    const window = sender && getWindowForContents(sender);
    let frameUrl;
    try {
      const url = new URL(event?.senderFrame?.url);
      url.hash = '';
      frameUrl = url.href;
    } catch {
      // Malformed or missing frame URLs are never trusted.
    }
    if (!window || window.isDestroyed() || window.webContents !== sender
        || event?.senderFrame !== sender.mainFrame || frameUrl !== bundledUrl) {
      throw new Error('Window chrome requires a trusted application frame.');
    }
    return window;
  };

  ipcMain.handle(IPC_CHANNELS.chromeSetTheme, async (event, theme) => {
    const window = trustedWindow(event);
    if (theme !== 'light' && theme !== 'dark') throw new Error('Invalid window chrome theme.');
    const overlay = WINDOW_CHROME_THEMES[theme];
    if (platform !== 'darwin') window.setTitleBarOverlay({ ...overlay });
    window.setBackgroundColor(overlay.color);
  });

  ipcMain.handle(IPC_CHANNELS.chromeShowMenu, async (event, request) => {
    const window = trustedWindow(event);
    if (!request || typeof request !== 'object' || Array.isArray(request)
        || !['file', 'edit', 'view', 'help'].includes(request.id)) {
      throw new Error('Invalid window menu.');
    }
    if (request.locale !== 'en' && request.locale !== 'zh-CN') throw new Error('Invalid menu locale.');
    const zoom = window.webContents.getZoomFactor();
    const [width, height] = window.getContentSize();
    if (![request.x, request.y].every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
        || request.x * zoom > width || request.y * zoom > height) {
      throw new Error('Invalid menu anchor.');
    }
    const template = buildMenuTemplate({
      locale: request.locale,
      platform,
      send: (command) => {
        if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.menu, command);
      },
    });
    const submenu = template.find((entry) => entry.id === request.id).submenu;
    const menu = Menu.buildFromTemplate(submenu);
    await new Promise((resolve) => menu.popup({
      window,
      frame: event.senderFrame,
      x: Math.min(width - 1, Math.round(request.x * zoom)),
      y: Math.min(height - 1, Math.round(request.y * zoom)),
      callback: resolve,
    }));
  });
}

export function registerDesktopIpc({ ipcMain, dialog, runner, isolated, session, getWindow, preview, apiEndpoint }) {
  ipcMain.handle(IPC_CHANNELS.workspaceOpenFolder, async () => {
    const options = {
      title: 'Open workspace folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    const window = getWindow?.();
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths?.length) return null;
    return session.setRoot(result.filePaths[0]);
  });

  ipcMain.handle(IPC_CHANNELS.workspaceRoot, async () => session.current());

  ipcMain.handle(IPC_CHANNELS.workspaceList, async (_event, options) => {
    if (!session.root) return [];
    // Only the one switch crosses the bridge: the renderer asks the main process to
    // hide git-ignored entries, and gets them marked instead when it does not.
    const { tree } = await listWorkspaceTree(requireCanonicalRoot(session), {
      excludeGitIgnore: options?.excludeGitIgnore === true,
    });
    return tree;
  });

  ipcMain.handle(IPC_CHANNELS.workspaceRead, async (_event, relativePath) => (
    readWorkspaceFile(requireCanonicalRoot(session), assertString(relativePath, 'path'))
  ));

  ipcMain.handle(IPC_CHANNELS.workspaceWrite, async (_event, relativePath, content) => (
    writeWorkspaceFile(requireCanonicalRoot(session), assertString(relativePath, 'path'), assertString(content, 'content', { allowEmpty: true }))
  ));

  ipcMain.handle(IPC_CHANNELS.workspaceCreate, async (_event, relativePath, content = '') => (
    createWorkspaceFile(requireCanonicalRoot(session), assertString(relativePath, 'path'), assertString(content, 'content', { allowEmpty: true }))
  ));

  ipcMain.handle(IPC_CHANNELS.workspaceCreateFolder, async (_event, relativePath) => (
    createWorkspaceFolder(requireCanonicalRoot(session), assertString(relativePath, 'path'))
  ));

  ipcMain.handle(IPC_CHANNELS.workspaceRemove, async (_event, relativePath) => (
    deleteWorkspaceFile(requireCanonicalRoot(session), assertString(relativePath, 'path'))
  ));

  // The renderer names the query and whether it wants case sensitivity; the
  // main process owns the walk, the bounds, and the ignored directories.
  ipcMain.handle(IPC_CHANNELS.workspaceSearch, async (_event, request) => (
    searchWorkspaceFiles(requireCanonicalRoot(session), assertString(request?.query, 'query'), {
      caseSensitive: request?.caseSensitive === true,
    })
  ));

  // Git access for the opened folder. The renderer names files inside the root
  // and types a commit subject; every git argv is fixed here, so nothing the
  // renderer sends can become a flag, a ref, or a shell string.
  ipcMain.handle(IPC_CHANNELS.workspaceStatus, async () => readWorkspaceStatus(requireCanonicalRoot(session)));

  ipcMain.handle(IPC_CHANNELS.workspaceStage, async (_event, request) => {
    await stageWorkspaceChanges(requireCanonicalRoot(session), request?.paths);
    return readWorkspaceStatus(requireCanonicalRoot(session));
  });

  ipcMain.handle(IPC_CHANNELS.workspaceCommit, async (_event, request) => {
    await commitWorkspaceChanges(requireCanonicalRoot(session), request?.message);
    return readWorkspaceStatus(requireCanonicalRoot(session));
  });

  ipcMain.handle(IPC_CHANNELS.localDetect, async () => runner.detect());

  ipcMain.handle(IPC_CHANNELS.localRun, async (_event, request) => {
    if (!request || typeof request !== 'object') throw new Error('a local run request is required');
    const jobId = assertString(request.jobId, 'jobId');
    const relativePath = assertString(request.path, 'path');
    const language = assertString(request.language, 'language');
    const binding = requireCanonicalRoot(session);
    const resolved = await resolveRunnerPath(binding, relativePath);
    return runner.run({
      jobId,
      path: resolved.normalized,
      language,
      timeoutMs: request.timeoutMs,
    }, { root: binding });
  });

  ipcMain.handle(IPC_CHANNELS.localStop, async (_event, jobId) => runner.stop(assertString(jobId, 'jobId')));

  ipcMain.handle(IPC_CHANNELS.isolatedDetect, async () => (
    isolated ? isolated.detect() : { available: false, distro: '', pidIsolated: false, networkBlocked: false }
  ));

  ipcMain.handle(IPC_CHANNELS.isolatedRun, async (_event, request) => {
    if (!isolated) throw new Error('Isolated execution is not available in this build.');
    if (!request || typeof request !== 'object') throw new Error('an isolated run request is required');
    const jobId = assertString(request.jobId, 'jobId');
    const relativePath = assertString(request.path, 'path');
    const language = assertString(request.language, 'language');
    const command = assertString(request.command, 'command');
    const binding = requireCanonicalRoot(session);
    const resolved = await resolveRunnerPath(binding, relativePath, { allowMissing: true });
    return isolated.run({
      jobId,
      path: resolved.normalized,
      absolutePath: resolved.absolute,
      workingDirectory: resolved.workingDirectory,
      language,
      command,
      args: Array.isArray(request.args) ? request.args.map((argument) => String(argument)) : ['{file}'],
      timeoutMs: request.timeoutMs,
    }, { root: resolved.canonicalRoot });
  });

  ipcMain.handle(IPC_CHANNELS.isolatedStop, async (_event, jobId) => (
    isolated ? isolated.stop(assertString(jobId, 'jobId')) : false
  ));

  // Previews are generated in the renderer but served by the main process from
  // a dedicated scheme so they never inherit the workbench CSP.
  ipcMain.handle(IPC_CHANNELS.previewShow, async (_event, html) => {
    if (!preview) throw new Error('The desktop preview transport is unavailable.');
    if (typeof html !== 'string') throw new Error('preview HTML must be a string');
    return preview.show(html);
  });

  ipcMain.handle(IPC_CHANNELS.previewRelease, async (_event, url) => {
    if (!preview) return false;
    if (typeof url !== 'string') throw new Error('preview URL must be a string');
    return preview.release(url);
  });

  // The endpoint override lives in renderer storage; the main process mirrors
  // it so the CSP and staged meta tag can allow the configured API origin.
  ipcMain.handle(IPC_CHANNELS.apiEndpointSet, async (_event, value) => {
    if (!apiEndpoint) throw new Error('API endpoint updates are unavailable.');
    if (typeof value !== 'string') throw new Error('the API endpoint must be a string');
    return apiEndpoint.set(value);
  });

  return IPC_CHANNELS;
}
