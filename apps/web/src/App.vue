<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import AppHeader from './components/AppHeader.vue';
import CommandPalette from './components/CommandPalette.vue';
import ApiEndpointDialog from './components/ApiEndpointDialog.vue';
import DiscardChangesDialog from './components/DiscardChangesDialog.vue';
import SetupWelcome from './components/SetupWelcome.vue';
import WorkbenchShell from './components/WorkbenchShell.vue';
import SettingsView from './components/SettingsView.vue';
import KeyboardShortcutsReference from './components/KeyboardShortcutsReference.vue';
import NotificationToasts from './components/NotificationToasts.vue';
import RuntimeModeNotice from './components/RuntimeModeNotice.vue';
import { Moon, Settings, Sun } from '@lucide/vue';
import { EDITOR_MENU, type EditorMenuController } from './editor/editorMenu';
import { useLocale } from './composables/useLocale';
import { useSetupWelcome } from './composables/useSetupWelcome';
import { useRunner, type OutputTab } from './composables/useRunner';
import { useLocalRunner } from './composables/useLocalRunner';
import { useRunHistory } from './composables/useRunHistory';
import { useWorkspace } from './composables/useWorkspace';
import { useEditorHistory } from './composables/useEditorHistory';
import { searchScratchWorkspace } from './services/workspaceSearch';
import { useWorkspaceSearch } from './composables/useWorkspaceSearch';
import { useRemoteHosts } from './composables/useRemoteHosts';
import { useSourceControl } from './composables/useSourceControl';
import { useCommandCenter, type PaletteCommand, type PaletteCommandArea } from './composables/useCommandCenter';
import type { WorkspaceTreeNode } from './services/desktopBridge';
import type { Runtime } from './services/sandkastenApi';
import { useIdeLayout, type IdeActivity } from './composables/useIdeLayout';
import { useZenMode } from './composables/useZenMode';
import { createChords } from './composables/useChords';
import { useNotifications } from './composables/useNotifications';
import { useApiRuntimeMode } from './composables/useApiRuntimeMode';
import { provideModalSurfaceRegistry } from './composables/useModalSurface';
import { isExecutionBusy, type ExecutionBackend, type ExecutionPhase } from './composables/execution';
import { useTheme } from './composables/useTheme';
import { useColorScheme } from './composables/useColorScheme';
import { useAppearance } from './composables/useAppearance';
import { useUserSettings } from './composables/useUserSettings';
import { useAutoSave } from './composables/useAutoSave';
import { useMediaLayout } from './composables/useMediaLayout';
import { isTerminalShortcut, useTerminal } from './composables/useTerminal';
import { desktopBridge } from './services/desktopBridge';
import { readConfiguredApiBaseUrl, saveConfiguredApiBaseUrl } from './services/apiEndpoint';
import { windowTitle } from './editor/windowTitle';
import { statusLabel, isTerminalStatus, statusCategory } from './state/status';
import { activityFromKeyboardEvent, matchesAnyShortcut, matchesShortcut, SETTINGS_SEARCH_SHORTCUTS } from './state/keyboardShortcuts';
import type { MessageKey } from './i18n/messages';
import { TRANSLATOR_KEY } from './i18n/useTranslation';

const bridge = desktopBridge();
const terminal = bridge?.terminal ? useTerminal(bridge.terminal) : undefined;
const configuredApiBaseUrl = ref(readConfiguredApiBaseUrl());
const apiRuntime = useApiRuntimeMode({
  configured: configuredApiBaseUrl,
  bundled: () => globalThis.SANDKASTEN_CONFIG?.apiBaseUrl,
  desktop: Boolean(bridge),
});
const runHistory = useRunHistory(20);
const runner = useRunner({ history: runHistory, apiEnabled: apiRuntime.hasBackend });
const local = useLocalRunner({ bridge, history: runHistory });
const remote = useRemoteHosts(bridge?.remote);
const sourceControl = useSourceControl();
const userSettings = useUserSettings();
// The Explorer needs the gitignore preference while it loads the tree, so the
// setting is read here and handed to the workspace controller.
const excludeGitIgnore = computed(() => userSettings.settings.value.workbench.excludeGitIgnore);
const workspace = useWorkspace({ excludeGitIgnore });
const ide = useIdeLayout(userSettings.settings.value.workbench);
// Zen mode hides chrome rather than rearranging panes, so it sits beside the IDE
// layout rather than inside it: the shell asks this controller which parts to paint.
const zen = useZenMode();
useAutoSave({ files: workspace.files, settings: computed(() => userSettings.settings.value.files), saveFile: workspace.saveFile });
watch(() => userSettings.settings.value.workbench, (value) => {
  if (ide.sidebarVisible.value !== value.sidebarVisible) ide.toggleSidebar();
  if (ide.panelVisible.value !== value.panelVisible) ide.togglePanel();
  if (ide.sidebarWidth.value !== value.sidebarWidth) ide.resizeSidebar(value.sidebarWidth);
  if (ide.panelHeight.value !== value.panelHeight) ide.resizePanel(value.panelHeight);
}, { deep: true });
// Turning the gitignore exclusion on or off changes what the Explorer lists, so the
// tree is reloaded rather than waiting for the next open.
watch(excludeGitIgnore, () => { void workspace.refreshTree(); });
watch([ide.sidebarVisible, ide.panelVisible], ([sidebarVisible, panelVisible]) => {
  if (userSettings.settings.value.workbench.sidebarVisible !== sidebarVisible) userSettings.setWorkbench('sidebarVisible', sidebarVisible);
  if (userSettings.settings.value.workbench.panelVisible !== panelVisible) userSettings.setWorkbench('panelVisible', panelVisible);
});
// A drag emits continuously, so the pane size is written on the same path the
// visibility flags use: the persisted preference is the source of truth and the
// controller clamps whatever arrives.
watch([ide.sidebarWidth, ide.panelHeight], ([sidebarWidth, panelHeight]) => {
  if (userSettings.settings.value.workbench.sidebarWidth !== sidebarWidth) userSettings.setWorkbench('sidebarWidth', sidebarWidth);
  if (userSettings.settings.value.workbench.panelHeight !== panelHeight) userSettings.setWorkbench('panelHeight', panelHeight);
});
// Bumped by the title action or the palette command; the explorer owns the
// collapsed state and folds everything when the token changes.
const collapseToken = ref(0);
const theme = useTheme();
const colorScheme = useColorScheme();
const appearance = useAppearance(theme.theme, colorScheme.colorScheme);
const layout = useMediaLayout();
const locale = useLocale();
// Keep self-install instructions on local and unconfigured builds. A hosted
// site with a configured runner is ready to use on its very first visit.
const localPage = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
const setupWelcome = useSetupWelcome({
  startInEditor: !bridge && !localPage && apiRuntime.hasBackend.value,
});
const notifications = useNotifications();
const compactHistoryOpen = ref(layout.isDesktop.value);
const compactInspectorOpen = ref(layout.isDesktop.value);
// The compact layouts have no activity bar, so workspace search lives in its own
// edge sheet beside the history and inspector drawers.
const compactSearchOpen = ref(false);
const runnerLoaded = ref(false);
const backend = ref<ExecutionBackend>('api');
const cursor = ref({ line: 1, column: 1 });
const creatingFile = ref(false);
const creatingFolder = ref(false);
// The token lets a repeated click on the same folder re-open it after the user
// folded it again; a bare path would not change and the watcher would stay put.
const revealRequest = ref<{ path: string; token: number }>();
let revealToken = 0;
const apiEndpointOpen = ref(false);
const settingsOpen = ref(false);
const keyboardShortcutsOpen = ref(false);
const settingsView = ref<{ clearSearch: () => boolean; focusSearch: () => void } | null>(null);
let settingsTrigger: HTMLElement | null = null;

provide(TRANSLATOR_KEY, locale.t);
const editorMenu = shallowRef<EditorMenuController>();
provide(EDITOR_MENU, editorMenu);
const modalSurfaces = provideModalSurfaceRegistry();

const PHASE_KEYS: Readonly<Record<ExecutionPhase, MessageKey>> = {
  booting: 'phase.booting',
  ready: 'phase.ready',
  submitting: 'phase.submitting',
  polling: 'phase.polling',
  stopped: 'phase.stopped',
  completed: 'phase.completed',
  error: 'phase.error',
  running: 'phase.running',
  unavailable: 'phase.unavailable',
};

const activeFile = workspace.activeFile;
function filePaths(nodes: readonly WorkspaceTreeNode[]): string[] {
  return nodes.flatMap((node) => node.type === 'file' ? [node.path] : filePaths(node.children ?? []));
}
const workspacePaths = computed(() => [...new Set([
  ...filePaths(workspace.tree.value), ...workspace.files.value.map((file) => file.path),
])]);
const search = useWorkspaceSearch(bridge ? undefined : (query, caseSensitive = false) => {
  const buffers = new Map(workspace.files.value.map((file) => [file.path, file.source]));
  return searchScratchWorkspace(query, caseSensitive, workspacePaths.value,
    async (path) => buffers.get(path) ?? workspace.store.read(path));
});
// Whether the tree holds anything the "collapse folders" action can fold.
const hasDirectories = computed(() => {
  const walk = (nodes: readonly WorkspaceTreeNode[]): boolean => nodes.some((node) => node.type === 'directory');
  return walk(workspace.tree.value);
});
const editorHistory = useEditorHistory({
  activePath: workspace.activePath, paths: workspacePaths, openFile: workspace.openFile,
});
watch(() => workspace.root.value?.path, () => editorHistory.reset(), { flush: 'sync' });
// The document title names the open file and workspace, so the desktop window
// and a browser tab both identify what is being edited rather than the app
// alone.
const documentTitle = computed(() => windowTitle({
  appName: locale.t('brand.name'),
  workspace: workspace.root.value?.name,
  file: activeFile.value?.name,
  dirty: activeFile.value?.dirty,
}));
const language = computed(() => activeFile.value?.language || runner.selectedLanguage.value);
const source = computed(() => activeFile.value?.source ?? '');
// Both desktop backends share one controller, so only the API backend reads
// from `useRunner`.
const usesDesktop = computed(() => backend.value !== 'api');
const executionPhase = computed<ExecutionPhase>(() => (usesDesktop.value ? local.phase.value : runner.phase.value));
const result = computed(() => (usesDesktop.value ? local.result.value : runner.result.value));
const currentJob = computed(() => (usesDesktop.value ? local.result.value : runner.currentJob.value));
const requestError = computed(() => (usesDesktop.value ? local.error.value : runner.requestError.value));
const pollingStopped = computed(() => !usesDesktop.value && runner.pollingStopped.value);
const connectionState = computed(() => (usesDesktop.value ? 'connected' as const : runner.connectionState.value));
// The desktop build runs against the toolchains installed on this machine, so its
// runtime list comes from `local`; the web build talks to the sandbox API and uses
// `runner`. Only `runner.runtimes` was ever bound, which left the desktop runtime
// picker permanently on "no runtimes available" while the status bar said ready —
// the shell had a `localRuntimes` prop declared but never read. The local entries
// carry `label`/`command` rather than `version`, so `label` is what the picker
// shows; `available: false` ones are dropped because they cannot be run.
const localRuntimeList = computed<Runtime[]>(() => local.runtimes.value
  .filter((runtime) => runtime.available)
  .map((runtime) => ({ language: runtime.language, version: runtime.label })));
const availableRuntimes = computed<Runtime[]>(() => (usesDesktop.value
  ? localRuntimeList.value
  : runner.runtimes.value));
const selectedRuntime = computed(() => availableRuntimes.value.find((runtime) => runtime.language === language.value));
// The status bar names the origin the sandbox backend talks to. The endpoint
// composable already validated the stored override and deployment config.
const apiHost = computed(() => {
  if (typeof window === 'undefined') return '';
  try {
    return new URL(apiRuntime.apiBaseUrl.value || window.location.href).host;
  } catch {
    return '';
  }
});
const localReady = computed(() => local.available.value && local.supports(language.value));
const isolatedReady = computed(() => local.available.value && local.supportsIsolated(language.value));

const canRun = computed(() => {
  if (!activeFile.value || !source.value.trim() || isExecutionBusy(executionPhase.value)) return false;
  if (executionPhase.value === 'booting' || executionPhase.value === 'unavailable') return false;
  if (backend.value === 'local') return localReady.value;
  if (backend.value === 'isolated') return isolatedReady.value;
  return runner.connectionState.value === 'connected' && Boolean(selectedRuntime.value);
});
const canResume = computed(() => backend.value === 'api' && runner.canResumePolling.value);
const statusText = computed(() => {
  const job = result.value;
  if (job?.status) return statusLabel(job.status, locale.t);
  return locale.t(PHASE_KEYS[executionPhase.value]);
});
const ideMode = computed(() => layout.isDesktop.value);
// Feedback stays inline where the user is looking: a run only raises a toast when
// it finishes while the output is out of sight (a closed panel, or the settings
// and setup screens on top of the workbench).
const outputVisible = computed(() => ide.panelVisible.value && !settingsOpen.value && !setupWelcome.isGuideOpen.value);
const toastedJobs = new Set<string>();
watch(result, (job) => {
  if (!job?.status || !isTerminalStatus(job.status) || toastedJobs.has(job.jobId)) return;
  toastedJobs.add(job.jobId);
  if (outputVisible.value) return;
  const category = statusCategory(job.status);
  notifications.push({
    id: `run-${job.jobId}`,
    kind: category === 'danger' ? 'error' : category === 'warning' ? 'warning' : category === 'success' ? 'success' : 'info',
    message: statusLabel(job.status, locale.t),
    source: [language.value, typeof job.durationMs === 'number' ? `${(job.durationMs / 1000).toFixed(2)} s` : '']
      .filter(Boolean)
      .join(' · '),
  });
});
const historyOpen = computed(() => (ideMode.value
  ? ide.sidebarVisible.value && ide.activity.value === 'runs'
  : compactHistoryOpen.value));
const inspectorOpen = computed(() => (ideMode.value
  ? ide.sidebarVisible.value && ide.activity.value === 'context'
  : compactInspectorOpen.value));

function openGithub(): void {
  window.open('https://github.com/dieWehmut/Sandkasten', '_blank', 'noopener,noreferrer');
}

function openApiEndpoint(): void {
  apiEndpointOpen.value = true;
}

function openSettings(): void {
  settingsTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  settingsOpen.value = true;
}

function closeSettings(): void {
  settingsOpen.value = false;
  void nextTick(() => {
    if (settingsTrigger?.isConnected) settingsTrigger.focus();
    else document.querySelector<HTMLElement>('[data-action="open-settings"]')?.focus();
  });
}

function showSettingsHistory(): void {
  settingsOpen.value = false;
  if (ideMode.value) ide.showActivity('runs');
  else { compactHistoryOpen.value = true; compactInspectorOpen.value = false; compactSearchOpen.value = false; }
}

function showSettingsInspector(): void {
  settingsOpen.value = false;
  if (ideMode.value) ide.showActivity('context');
  else { compactInspectorOpen.value = true; compactHistoryOpen.value = false; compactSearchOpen.value = false; }
}

function openSetupFromSettings(): void {
  settingsOpen.value = false;
  setupWelcome.reopen();
}

// Saving a new endpoint updates the stored override and reloads the runtime
// list, because the previous runtimes came from the old origin. Browser storage
// is resolved inside saveConfiguredApiBaseUrl so a throwing localStorage getter
// still reaches its in-memory fallback. In the desktop app the main process
// updates the CSP first; a changed origin requires one reload so the document
// carries the new connect-src.
async function syncDesktopApiEndpoint(): Promise<boolean> {
  if (!bridge?.apiEndpoint) return true;
  try {
    const result = await bridge.apiEndpoint.set(configuredApiBaseUrl.value);
    if (result.changed) {
      window.location.reload();
      return false;
    }
  } catch {
    // Keep the local runtime usable if the main process cannot update its policy.
  }
  return true;
}

async function saveApiEndpoint(value: string): Promise<void> {
  configuredApiBaseUrl.value = saveConfiguredApiBaseUrl(undefined, value);
  apiEndpointOpen.value = false;
  if (!(await syncDesktopApiEndpoint())) return;
  runnerLoaded.value = false;
  loadRunnerOnce();
}

function loadRunnerOnce(): void {
  if (runnerLoaded.value) return;
  runnerLoaded.value = true;
  void runner.load();
}

function dismissSetup(): void {
  setupWelcome.dismiss();
  loadRunnerOnce();
  // The reduced title row dropped the setup button, so the guide is reopened
  // from the command palette or the welcome screen. Focus the always-present
  // search control rather than leaving focus on a detached element.
  void nextTick(() => {
    document.querySelector<HTMLElement>('[data-action="quick-open"]')?.focus();
  });
}

// In the editor-first layout the header buttons switch the sidebar section; only
// the activity bar, the sidebar's own collapse control, and Ctrl+B collapse it.
function toggleHistory(): void {
  if (ideMode.value) {
    ide.showActivity('runs');
    return;
  }
  const nextOpen = !compactHistoryOpen.value;
  compactHistoryOpen.value = nextOpen;
  if (layout.isCompact.value && nextOpen) {
    compactInspectorOpen.value = false;
    compactSearchOpen.value = false;
  }
}

function toggleInspector(): void {
  if (ideMode.value) {
    ide.showActivity('context');
    return;
  }
  const nextOpen = !compactInspectorOpen.value;
  compactInspectorOpen.value = nextOpen;
  if (layout.isCompact.value && nextOpen) {
    compactHistoryOpen.value = false;
    compactSearchOpen.value = false;
  }
}

// Workspace search has no sidebar in the compact layouts, so the same command
// opens its sheet there. Rule 3 of the capability matrix: branch inside the
// handler on `ideMode` instead of hiding the entry point from the palette.
function showSearch(): void {
  if (ideMode.value) {
    ide.showActivity('search');
    void nextTick(focusSearch);
    return;
  }
  compactSearchOpen.value = true;
  compactInspectorOpen.value = false;
  compactHistoryOpen.value = false;
}

function focusSearch(): void {
  document.querySelector<HTMLInputElement>('[data-testid="workspace-search-input"]')?.focus();
}

function selectActivity(activity: Parameters<typeof ide.selectActivity>[0]): void {
  ide.selectActivity(activity);
  if (activity === 'search' && ide.sidebarVisible.value) void nextTick(focusSearch);
  // The remote host list is read from the SSH config, so it is loaded when its
  // view is opened rather than on every app start.
  if (activity === 'remote' && ide.sidebarVisible.value) void remote.load();
  // The repository state is read from disk, so it is loaded when its view is
  // opened rather than on every app start.
  if (activity === 'source-control' && ide.sidebarVisible.value) void sourceControl.load();
}

function openFolder(): void {
  // Another folder means another repository, so the loaded state is replaced.
  void workspace.openFolder().then(() => sourceControl.load()).catch(() => undefined);
}

function refreshTree(): void {
  void workspace.refreshTree();
  void sourceControl.load();
}

function createFile(payload: { name: string; language: string; folder: string }): void {
  void workspace.createFile(payload.name, payload.language, payload.folder)
    .then(() => { if (!language.value) runner.setLanguage(local.runtimes.value[0]?.language ?? ''); })
    .catch(() => undefined);
}

// Deleting is not undoable, so a dirty file is asked about first, the same way
// closing one is. Both routes share the dialog and differ only in wording.
const pendingDelete = ref('');
function removeFile(path: string): void {
  const file = workspace.files.value.find((entry) => entry.path === path);
  if (file?.dirty) {
    pendingDelete.value = path;
    return;
  }
  void workspace.removeFile(path);
}

function discardAndDelete(): void {
  if (pendingDelete.value) void workspace.removeFile(pendingDelete.value);
  pendingDelete.value = '';
}

function saveActive(): void {
  void workspace.saveActive();
}

function selectFile(path: string): void {
  void workspace.openFile(path);
}

// A breadcrumb step names a directory, so revealing it means showing the
// explorer with that folder unfolded rather than opening a file.
function revealInExplorer(path: string): void {
  ide.showActivity('explorer');
  revealToken += 1;
  revealRequest.value = { path, token: revealToken };
}

async function closeFile(path: string): Promise<void> {
  await closeFilesNow([path]);
}

async function closeFilesNow(paths: readonly string[]): Promise<void> {
  const openPaths = workspace.openPaths();
  const closing = new Set(paths);
  const existing = openPaths.filter((path) => closing.has(path));
  if (!existing.length) return;

  const active = workspace.activePath.value;
  const activeIndex = openPaths.indexOf(active);
  const nextPath = closing.has(active)
    ? openPaths.slice(activeIndex + 1).find((path) => !closing.has(path))
      ?? [...openPaths.slice(0, activeIndex)].reverse().find((path) => !closing.has(path))
      ?? ''
    : active;
  for (const path of existing) workspace.closeFile(path);

  await nextTick();
  const nextTab = focusTab(nextPath);
  const fallback = document.querySelector<HTMLElement>('[data-testid="editor-welcome"]')
    ?? document.querySelector<HTMLElement>('[data-testid="source-editor"] .cm-content')
    ?? document.querySelector<HTMLElement>('[data-action="quick-open"]');
  (nextTab ?? fallback)?.focus();
}

function focusTab(path: string): HTMLElement | null {
  if (!path) return null;
  const tabs = document.querySelectorAll<HTMLElement>('[data-testid="editor-tabs"] [role="tab"]');
  return Array.from(tabs).find((tab) => tab.dataset.action === `ide-tab-${path}`) ?? null;
}

// The tab menu's bulk closes arrive as one list. A clean buffer closes straight
// away; the first dirty one goes through the discard prompt, and the rest wait in
// the queue so a "Close All" on three unsaved files still asks about each rather
// than dropping two of them silently.
const closeQueue = ref<string[]>([]);
function closeFiles(paths: string[]): void {
  const dirty = new Set(workspace.files.value.filter((file) => file.dirty).map((file) => file.path));
  const clean = paths.filter((path) => !dirty.has(path));
  const ask = paths.filter((path) => dirty.has(path));
  void closeFilesNow(clean);
  if (!ask.length) return;
  closeQueue.value = ask.slice(1);
  pendingClose.value = ask[0];
}

function copyFilePath(path: string): void {
  void navigator.clipboard?.writeText(path).catch(() => undefined);
}

function updateSource(value: string): void {
  workspace.updateSource(value);
}

function updateLanguage(value: string): void {
  workspace.setLanguage(value);
  runner.setLanguage(value);
}

function updateBackend(value: ExecutionBackend): void {
  if (value === backend.value) return;
  backend.value = value;
  // A history item selected while another backend was active must not remain
  // on screen under this one; each controller returns to its live result.
  runner.clearHistorySelection();
  local.clearHistorySelection();
}

function selectHistoryItem(item: Parameters<typeof runner.selectHistoryItem>[0]): void {
  terminal?.showOutput();
  // Each backend owns the output and status bar for its own selection; only
  // updating the API runner left a desktop run showing its current local result
  // while the editor switched to the selected history source.
  if (usesDesktop.value) local.selectHistoryItem(item);
  else runner.selectHistoryItem(item);
  updateSource(item.source);
  updateLanguage(item.language);
  ide.showPanel();
}

async function runActive(): Promise<void> {
  const file = activeFile.value;
  if (!file || !canRun.value) return;
  terminal?.showOutput();
  ide.showPanel();
  if (usesDesktop.value) {
    if (workspace.isDesktop.value) {
      const saved = await workspace.saveActive();
      if (!saved) return;
    }
    const request = { path: file.path, language: language.value, source: file.source };
    if (backend.value === 'isolated') await local.runIsolated(request);
    else await local.run(request);
    return;
  }
  runner.setLanguage(language.value);
  runner.setSource(file.source);
  await runner.submit();
}

function stopActive(): void {
  if (usesDesktop.value) {
    void local.stop();
    return;
  }
  runner.stopPolling();
}

function resumeActive(): void {
  if (backend.value === 'api') void runner.resumePolling();
}

// Ctrl+Tab walks the open tabs in the order they were opened, wrapping at the
// ends, which is what the reference does. The tabs were mouse-only before this.
function cycleTab(direction: 1 | -1): void {
  const paths = workspace.openPaths();
  if (paths.length < 2) return;
  const current = paths.indexOf(workspace.activePath.value ?? '');
  const next = ((current < 0 ? 0 : current) + direction + paths.length) % paths.length;
  void workspace.openFile(paths[next]);
}

function setActiveOutputTab(tab: OutputTab): void {
  runner.setActiveOutputTab(tab);
}

// Closing a file with unsaved edits used to drop them silently, and reopening
// the file showed the stored source again. The dialog now asks first; VS Code
// offers save/discard/cancel, but this editor has no unsaved-buffer concept
// beyond the open tab, so discarding is the only destructive choice it needs.
const pendingClose = ref('');
function closeActiveFile(): void {
  const path = workspace.activePath.value;
  if (!path) return;
  const file = workspace.files.value.find((entry) => entry.path === path);
  if (file?.dirty) {
    pendingClose.value = path;
    return;
  }
  void closeFile(path);
}

function discardAndClose(): void {
  const path = pendingClose.value;
  pendingClose.value = '';
  if (path) void closeFile(path);
  // A bulk close asks about each unsaved buffer in turn.
  const [next, ...rest] = closeQueue.value;
  closeQueue.value = rest;
  if (next) pendingClose.value = next;
}

// Compact layouts have tabs but no explorer, so create a named scratch file directly.
let creatingCompactFile = false;
async function requestNewFile(): Promise<void> {
  if (!ideMode.value) {
    if (creatingCompactFile) return;
    creatingCompactFile = true;
    try {
      await workspace.createFile(nextUntitledPath());
    } catch {
      // createFile already recorded the failure on the workspace error channel.
    } finally {
      creatingCompactFile = false;
    }
    return;
  }
  ide.showActivity('explorer');
  creatingFile.value = true;
}

// Untitled names count up so a second new file does not overwrite the first.
function nextUntitledPath(): string {
  const taken = new Set(workspacePaths.value);
  let index = 1;
  while (taken.has(`untitled-${index}.py`)) index += 1;
  return `untitled-${index}.py`;
}

function setCreatingFile(value: boolean): void {
  if (value) requestNewFile();
  else creatingFile.value = false;
}

// The new-folder form lives in the explorer, so the explorer stays the visible
// activity while the shell's header button opens it.
function setCreatingFolder(value: boolean): void {
  if (value) ide.showActivity('explorer');
  creatingFolder.value = value;
}

function createFolder(path: string): void {
  void workspace.createFolder(path).catch(() => undefined);
}

// Search reuses the same panel for every query, and a chosen match opens the
// file in the editor without leaving the results behind.
function runSearch(query: string): void {
  void search.run(query);
}

async function selectSearchResult(path: string, line: number): Promise<void> {
  await workspace.openFile(path);
  settingsOpen.value = false;
  // The compact sheet covers the workbench, so a chosen match has to get out of
  // the way for the file it just opened. The desktop sidebar stays as it is.
  if (!ideMode.value) compactSearchOpen.value = false;
  await nextTick();
  if (workspace.activePath.value === path) editorMenu.value?.reveal(line, search.query.value.trim(), search.caseSensitive.value);
}

// The Remote Explorer never browses the remote machine itself: a chosen host or
// directory opens the terminal panel with a session whose shell receives the
// composed ssh line, which is exactly what the user would have typed.
async function openRemoteSession(payload: { host: string; directory: string }): Promise<void> {
  if (!terminal) return;
  try {
    // The profile is read before the ssh line is composed, because the shell's
    // quoting rules differ per profile; it then owns the session so the line is
    // typed into the very shell it was written for.
    if (!terminal.profiles.value.length) await terminal.loadProfiles();
    const profileId = terminal.profiles.value.find((profile) => profile.isDefault)?.id;
    const session = await remote.open(payload.host, payload.directory || undefined, profileId);
    await openTerminal('new', profileId);
    await terminal.run(session.command);
  } catch (cause) {
    remote.error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function rememberRemoteDirectory(host: string, directory: string): void {
  void remote.remember(host, directory).catch(() => undefined);
}

function forgetRemoteDirectory(host: string, directory: string): void {
  void remote.forget(host, directory).catch(() => undefined);
}

async function openTerminal(mode: 'show' | 'new' | 'split' = 'show', profileId?: string): Promise<void> {
  if (!terminal) return;
  settingsOpen.value = false;
  if (setupWelcome.isGuideOpen.value) dismissSetup();
  ide.showPanel();
  terminal.show();
  if (mode === 'split') await terminal.split();
  else if (mode === 'new' || (!terminal.sessions.value.length && !terminal.pending.value)) await terminal.create(profileId);
  await nextTick();
  terminal.focus();
}

function toggleTerminal(): void {
  if (!terminal) return;
  if (!setupWelcome.isGuideOpen.value && terminal.shown.value && ide.panelVisible.value) ide.togglePanel();
  else void openTerminal();
}

function syncTerminalFocus(event?: FocusEvent): void {
  const target = event?.type === 'focusout' ? event.relatedTarget : (event?.target ?? document.activeElement);
  terminal?.setFocused(Boolean(
    !settingsOpen.value && !setupWelcome.isGuideOpen.value && ide.panelVisible.value && terminal.shown.value
    && target instanceof Element && target.closest('.terminal-pane'),
  ));
}

const MENU_COMMANDS: Readonly<Record<string, () => void>> = {
  'settings.open': openSettings,
  'workspace.open': openFolder,
  'file.new': requestNewFile,
  'file.save': saveActive,
  'file.saveAll': () => { void workspace.saveAll(); },
  'file.closeTab': closeActiveFile,
  'run.start': () => { void runActive(); },
  'run.stop': stopActive,
  // Each sidebar view is a command, so both the keyboard shortcut and the
  // palette reach it the way VS Code's View menu does.
  'view.showExplorer': () => ide.showActivity('explorer'),
  'view.showSearch': showSearch,
  'view.showSourceControl': () => ide.showActivity('source-control'),
  'view.showRuns': () => ide.showActivity('runs'),
  'view.showRemote': () => ide.showActivity('remote'),
  'view.showContext': () => ide.showActivity('context'),
  'view.toggleSidebar': ide.toggleSidebar,
  'view.togglePanel': ide.togglePanel,
  'view.toggleSetup': setupWelcome.reopen,
  'apiEndpoint.open': openApiEndpoint,
  'theme.toggle': theme.toggleTheme,
  'help.github': openGithub,
  'help.keyboardShortcuts': () => { keyboardShortcutsOpen.value = true; },
  'terminal.new': () => { void openTerminal('new'); },
  'terminal.toggle': toggleTerminal,
  'terminal.split': () => { void openTerminal('split'); },
  'view.history': toggleHistory,
  'view.inspector': toggleInspector,
  'locale.en': () => locale.setLocale('en'),
  'locale.zh-CN': () => locale.setLocale('zh-CN'),
  'navigation.back': () => { void editorHistory.back(); },
  'navigation.forward': () => { void editorHistory.forward(); },
  // The title-row and panel actions are commands too, so the palette reaches
  // every action the visible controls offer (the reference's own rule).
  'history.clear': () => runHistory.clear(),
  'workspace.refresh': () => { refreshTree(); },
  'explorer.collapseAll': () => { collapseToken.value += 1; },
  'file.delete': () => { const path = activeFile.value?.path; if (path) removeFile(path); },
  'view.togglePanelMaximize': () => ide.togglePanelMaximize(),
  'view.restorePanel': () => ide.togglePanelMaximize(),
  'view.resetPaneSizes': () => ide.resetPaneSizes(),
  // `workbench.action.toggleZenMode`, bound to Ctrl+K Z in the reference. The chord
  // is a two-step keybinding the web shell has no chord support for, so the palette
  // is the entry point here and the accelerator is left off rather than advertised
  // as a shortcut that would not work.
  'view.toggleZenMode': zen.toggle,
  'view.exitZenMode': zen.exit,
};

// Two-key bindings, in the reference's own terms. It packs both keys into one number
// — `Do(2089, 56)` is Ctrl+K then Z — and has 76 chords starting with Ctrl+K. Only
// the ones whose subject matter the workbench actually has are bound here; the rest
// of that family is editor navigation (peek, go to definition, join lines, unfold),
// which needs a language server the shell does not have.
const chords = createChords({
  k: [
    // `workbench.action.toggleZenMode`, weight 200.
    { key: 'z', run: () => zen.toggle() },
    // `workbench.action.files.saveAll` uses Ctrl+K S.
    { key: 's', run: () => { void workspace.saveAll(); } },
    // VS Code's Keyboard Shortcuts editor, reached by the primary modifier on both
    // keys. The plain `Ctrl+K S` binding above remains Save All.
    { key: 's', primaryModifier: true, run: () => { keyboardShortcutsOpen.value = true; } },
  ],
});
const commandPaletteError = ref('');
const paletteCommands = computed<PaletteCommand[]>(() => {
  const modifier = bridge?.platform === 'darwin' ? '⌘' : 'Ctrl+';
  const command = (id: string, area: PaletteCommandArea, key: MessageKey, accelerator?: string, enabled = true): PaletteCommand => ({
    id, area, label: locale.t(key), accelerator, enabled: enabled && Boolean(MENU_COMMANDS[id]), execute: MENU_COMMANDS[id],
  });
  return [
    command('settings.open', 'help', 'palette.settings', `${modifier},`),
    command('workspace.open', 'file', 'ide.explorer.openFolder', `${modifier}O`, workspace.isDesktop.value),
    command('file.new', 'file', 'ide.explorer.newFile', `${modifier}N`),
    command('file.save', 'file', 'ide.workspace.save', `${modifier}S`, Boolean(activeFile.value)),
    command('file.closeTab', 'file', 'palette.closeEditor', `${modifier}W`, Boolean(activeFile.value)),
    command('run.start', 'run', 'palette.run', 'F5', canRun.value),
    command('run.stop', 'run', 'palette.stop', 'Shift+F5', isExecutionBusy(executionPhase.value)),
    command('navigation.back', 'view', 'navigation.back', 'Alt+Left', editorHistory.canBack.value),
    command('navigation.forward', 'view', 'navigation.forward', 'Alt+Right', editorHistory.canForward.value),
    command('view.showExplorer', 'view', 'ide.activity.explorer', `${modifier}Shift+E`, ideMode.value),
    command('view.showSearch', 'view', 'ide.activity.search', `${modifier}Shift+F`),
    command('view.showSourceControl', 'view', 'ide.activity.sourceControl', `${modifier}Shift+G`, ideMode.value && workspace.isDesktop.value),
    command('view.showRuns', 'view', 'ide.activity.runs', `${modifier}Shift+U`, ideMode.value),
    command('view.showRemote', 'view', 'ide.activity.remote', `${modifier}Shift+M`, ideMode.value && workspace.isDesktop.value),
    command('view.showContext', 'view', 'ide.activity.context', `${modifier}Shift+I`, ideMode.value),
    command('view.toggleSidebar', 'view', 'palette.sidebar', `${modifier}B`, ideMode.value),
    command('view.togglePanel', 'view', 'palette.panel', `${modifier}J`),
    command('view.toggleZenMode', 'view', 'palette.zenMode', `${modifier}K Z`, ideMode.value),
    command('file.saveAll', 'file', 'palette.saveAll', `${modifier}K S`),
    command('view.history', 'view', !ideMode.value && historyOpen.value ? 'header.history.hide' : 'header.history.show'),
    command('view.inspector', 'view', !ideMode.value && inspectorOpen.value ? 'header.inspector.hide' : 'header.inspector.show'),
    command('terminal.toggle', 'terminal', 'palette.terminal', 'Ctrl+`', Boolean(terminal)),
    command('terminal.new', 'terminal', 'terminal.new', `${modifier}Shift+\``, Boolean(terminal) && !terminal?.pending.value),
    command('terminal.split', 'terminal', 'terminal.split', undefined, Boolean(terminal?.sessions.value.length) && !terminal?.pending.value),
    command('view.toggleSetup', 'help', 'header.setup'),
    command('apiEndpoint.open', 'help', 'apiEndpoint.open'),
    command('theme.toggle', 'view', theme.theme.value === 'light' ? 'header.theme.useDark' : 'header.theme.useLight'),
    command('locale.en', 'view', 'locale.switchToEnglish', undefined, locale.locale.value !== 'en'),
    command('locale.zh-CN', 'view', 'locale.switchToChinese', undefined, locale.locale.value !== 'zh-CN'),
    command('help.github', 'help', 'header.github'),
    command('help.keyboardShortcuts', 'help', 'help.keyboardShortcuts', `${modifier}K ${modifier}S`),
    command('history.clear', 'run', 'history.clear', undefined, runHistory.history.value.length > 0),
    command('workspace.refresh', 'file', 'ide.explorer.refresh', undefined, workspace.status.value !== 'loading'),
    command('explorer.collapseAll', 'file', 'ide.explorer.collapseFolders', undefined, hasDirectories.value),
    command('file.delete', 'file', 'ide.explorer.deleteFile', undefined, Boolean(activeFile.value)),
    command(ide.panelMaximized.value ? 'view.restorePanel' : 'view.togglePanelMaximize', 'view', ide.panelMaximized.value ? 'ide.panel.restore' : 'ide.panel.maximize', undefined, ideMode.value && ide.panelVisible.value),
    // The reference's splitters reset on double-click; the palette carries the
    // same action so a keyboard user can reach it too.
    command('view.resetPaneSizes', 'view', 'ide.pane.reset', undefined, ideMode.value),
  ];
});
const commandCenter = useCommandCenter({
  paths: workspacePaths, recentPaths: editorHistory.recentPaths, commands: paletteCommands,
  t: locale.t, platform: bridge?.platform,
});

function openPalette(mode: 'files' | 'commands' = 'files'): void {
  commandPaletteError.value = '';
  commandCenter.openPalette(mode);
}

async function selectPaletteItem(id: string): Promise<void> {
  const item = commandCenter.items.value.find((candidate) => candidate.id === id);
  if (!item) return;
  if (item.kind === 'mode') { openPalette('commands'); return; }
  const command = item.kind === 'command' ? commandCenter.availableCommands.value.find((candidate) => candidate.id === id) : undefined;
  commandCenter.close();
  // Restore the previous focus before executing an action that opens another view.
  await nextTick();
  try {
    if (item.kind === 'file') await workspace.openFile(id);
    else await command?.execute();
  } catch {
    commandCenter.openPalette(item.kind === 'command' ? 'commands' : 'files');
    commandPaletteError.value = locale.t('palette.failed');
  }
}

function onKeydown(event: KeyboardEvent): void {
  // A dialog owns the keyboard while it is mounted. Its local Escape/Tab/
  // selection handling runs before this window listener, but every other
  // shortcut must leave the shell underneath untouched.
  if (event.defaultPrevented || modalSurfaces.active.value) return;
  if (settingsOpen.value) {
    const searchShortcut = matchesAnyShortcut(event, SETTINGS_SEARCH_SHORTCUTS, bridge?.platform);
    const editable = event.target instanceof HTMLElement
      && (event.target.isContentEditable || event.target.closest('input, textarea, select') !== null);
    if (searchShortcut && !editable) {
      event.preventDefault();
      settingsView.value?.focusSearch();
      return;
    }
    // The settings screen owns Escape while it is up, before any global handler
    // gets a chance to act on the same key.
    if (event.key === 'Escape') {
      event.preventDefault();
      if (settingsView.value?.clearSearch()) return;
      closeSettings();
      return;
    }
  }
  // Chord shortcuts are checked before everything else that reads a bare key,
  // because an armed prefix has to swallow the next keypress. Zen mode's binding is a
  // chord in the reference — Ctrl+K then Z, packed as one number, `Do(2089, 56)` —
  // and the web shell had no way to express a two-key binding, so the command existed
  // in the palette and nowhere else.
  if (chords.handle(event)) {
    event.preventDefault();
    return;
  }
  // Zen mode's only escape hatch. Without it the hidden activity bar and status bar
  // would leave a user with no visible way back, and the reference binds Escape in
  // zen mode for the same reason. It runs before the palette and shortcut handling
  // because those are the very surfaces zen mode hides.
  if (zen.active.value && event.key === 'Escape') {
    event.preventDefault();
    zen.exit();
    return;
  }
  const key = event.key.toLowerCase();
  const opensCommandCenter = matchesShortcut(event, 'commandCenter', bridge?.platform);
  const opensFilePalette = matchesShortcut(event, 'quickOpen', bridge?.platform)
    || matchesShortcut(event, 'filePalette', bridge?.platform);
  if (opensCommandCenter || opensFilePalette) {
    if (setupWelcome.isGuideOpen.value) return;
    event.preventDefault();
    openPalette(opensCommandCenter ? 'commands' : 'files');
    return;
  }
  if (commandCenter.open.value) return;
  if (event.key === 'F5' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    if (event.shiftKey) stopActive();
    else void runActive();
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    void (event.key === 'ArrowLeft' ? editorHistory.back() : editorHistory.forward());
    return;
  }
  if (terminal && isTerminalShortcut(event)) {
    event.preventDefault();
    if (event.shiftKey) void openTerminal('new');
    else toggleTerminal();
    return;
  }
  if (event.target instanceof Element && event.target.closest('.terminal-panel')) return;
  if (!(event.ctrlKey || event.metaKey)) return;
  // Ctrl+K is a prefix, not a command: on its own it only arms the next key. It is
  // checked here rather than earlier so the prefix cannot be swallowed by a view
  // shortcut, and it returns so nothing below treats it as a plain letter — the shell
  // has no Ctrl+K command of its own, and falling through would leave the prefix
  // armed while also doing something.
  if (key === 'k' && !event.shiftKey && !event.altKey) {
    event.preventDefault();
    chords.arm('k');
    return;
  }
  // The same declarations that label the activity bar drive these actions.
  // Ctrl/Cmd+Shift+E must not fall through to the plain Ctrl/Cmd+E file picker.
  const view = activityFromKeyboardEvent(event, bridge?.platform);
  if (view) {
    if (!bridge && (view === 'remote' || view === 'source-control')) return;
    event.preventDefault();
    // Every view but search has an activity bar entry and a sidebar; search's
    // compact surface is the edge sheet, so the same key opens that instead of
    // setting an activity the compact template never reads.
    if (view === 'search') showSearch();
    else ide.showActivity(view);
    return;
  }
  if (key === 'tab') {
    event.preventDefault();
    cycleTab(event.shiftKey ? -1 : 1);
    return;
  }
  if (key === 's') {
    event.preventDefault();
    saveActive();
  } else if (key === 'enter') {
    event.preventDefault();
    void runActive();
  } else if (key === 'b') {
    event.preventDefault();
    ide.toggleSidebar();
  } else if (key === 'j') {
    event.preventDefault();
    ide.togglePanel();
  } else if (key === 'n') {
    event.preventDefault();
    requestNewFile();
  } else if (key === 'w') {
    event.preventDefault();
    closeActiveFile();
  } else if (key === ',') {
    // The palette advertises this accelerator, so it has to be bound too.
    event.preventDefault();
    openSettings();
  } else if (key === 'o' && !event.shiftKey && bridge) {
    event.preventDefault();
    openFolder();
  }
}

watch(layout.mode, (mode, previousMode) => {
  if (mode === 'desktop') {
    compactHistoryOpen.value = true;
    compactInspectorOpen.value = true;
  } else if (previousMode === 'desktop') {
    compactHistoryOpen.value = false;
    compactInspectorOpen.value = false;
  }
  // The sheet only exists in the compact layouts, so leaving them closes it
  // rather than leaving a hidden drawer marked as open.
  if (mode === 'desktop') compactSearchOpen.value = false;
});

watch(source, (value) => { runner.setSource(value); });
watch(language, (value) => { if (value) runner.setLanguage(value); });
// Local tools are ready before the optional WSL probe finishes. Select the
// initial backend once, so a late isolation result cannot undo a user choice.
watch(local.runtimes, (runtimes) => {
  if (runtimes.some((runtime) => runtime.available)) backend.value = 'local';
}, { once: true });
watch(documentTitle, (value) => { document.title = value; }, { immediate: true });
watch(() => workspace.activePath.value, () => { cursor.value = { line: 1, column: 1 }; });
watch([theme.theme, colorScheme.colorScheme, appearance.colors], () => { void nextTick(() => terminal?.syncTheme()); });
if (terminal) watch([terminal.shown, ide.panelVisible, setupWelcome.isGuideOpen, settingsOpen], () => syncTerminalFocus(), { flush: 'post' });

onMounted(() => {
  if (bridge?.apiEndpoint) {
    // Let the main process bring the CSP in line with the stored override before
    // the first API request, otherwise a saved remote endpoint would be blocked.
    void syncDesktopApiEndpoint().then((ready) => {
      if (ready && !setupWelcome.isGuideOpen.value) loadRunnerOnce();
    });
  } else if (!setupWelcome.isGuideOpen.value) {
    loadRunnerOnce();
  }
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('focusin', syncTerminalFocus);
  window.addEventListener('focusout', syncTerminalFocus);
  bridge?.onMenuCommand?.((command) => MENU_COMMANDS[command]?.());
  void (async () => {
    await workspace.initialize();
    if (!bridge) return;
    await local.load();
  })();
});

onBeforeUnmount(() => {
  void terminal?.dispose();
  notifications.dispose();
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('focusin', syncTerminalFocus);
  window.removeEventListener('focusout', syncTerminalFocus);
  theme.dispose();
  appearance.dispose();
  layout.dispose();
});
</script>

<template>
  <div
    class="workbench-app"
    :class="{ 'workbench-app--ide': layout.isDesktop.value && !setupWelcome.isGuideOpen.value, 'workbench-app--integrated': Boolean(bridge?.windowChrome?.integrated) }"
    data-testid="app-shell"
  >
    <AppHeader
      v-if="!setupWelcome.isGuideOpen.value"
      :theme="theme.theme.value"
      :locale="locale.locale.value"
      :t="locale.t"
      :window-title="documentTitle"
      :chrome="bridge?.windowChrome"
      :platform="bridge?.platform"
      :can-back="editorHistory.canBack.value"
      :can-forward="editorHistory.canForward.value"
      @navigate-back="editorHistory.back"
      @navigate-forward="editorHistory.forward"
      :palette-open="commandCenter.open.value"
      :commands="paletteCommands"
      :compact="layout.isCompact.value"
      :sidebar-visible="ide.sidebarVisible.value"
      :panel-visible="ide.panelVisible.value"
      :zen-active="zen.active.value"
      :editing="Boolean(activeFile) && !settingsOpen"
      @toggle-panel="ide.togglePanel"
      @toggle-sidebar="ide.toggleSidebar"
      @toggle-zen="zen.toggle"
      @quick-open="openPalette()"
      @commands="openPalette('commands')"
    >
      <div v-if="layout.isCompact.value && !settingsOpen" class="compact-entries">
        <button type="button" data-action="toggle-theme"
          :aria-label="locale.t(theme.theme.value === 'light' ? 'header.theme.useDark' : 'header.theme.useLight')"
          @click="theme.toggleTheme">
          <Sun v-if="theme.theme.value === 'dark'" :size="17" aria-hidden="true" />
          <Moon v-else :size="17" aria-hidden="true" />
        </button>
        <button type="button" data-action="open-settings" :aria-label="locale.t('settings.title')" @click="openSettings">
          <Settings :size="17" aria-hidden="true" />
        </button>
      </div>
    </AppHeader>
    <RuntimeModeNotice
      v-if="!setupWelcome.isGuideOpen.value"
      :offline="apiRuntime.offline.value"
      :t="locale.t"
      @configure="openApiEndpoint"
    />
    <CommandPalette
      :open="commandCenter.open.value"
      :query="commandCenter.query.value"
      :items="commandCenter.items.value"
      :error="commandPaletteError"
      :t="locale.t"
      @update:query="commandCenter.query.value = $event"
      @select="selectPaletteItem"
      @close="commandCenter.close"
    />
    <KeyboardShortcutsReference
      :open="keyboardShortcutsOpen"
      :commands="paletteCommands"
      :t="locale.t"
      @close="keyboardShortcutsOpen = false"
    />
    <DiscardChangesDialog
      :open="Boolean(pendingClose) || Boolean(pendingDelete)"
      :file="pendingDelete || pendingClose"
      :intent="pendingDelete ? 'delete' : 'close'"
      :t="locale.t"
      @discard="pendingDelete ? discardAndDelete() : discardAndClose()"
      @cancel="pendingDelete = ''; pendingClose = ''"
    />
    <ApiEndpointDialog
      :open="apiEndpointOpen"
      :value="configuredApiBaseUrl"
      :desktop="Boolean(bridge)"
      :t="locale.t"
      @save="saveApiEndpoint"
      @close="apiEndpointOpen = false"
    />
    <SetupWelcome
      v-if="setupWelcome.isGuideOpen.value"
      :t="locale.t"
      :locale="locale.locale.value"
      @change-locale="locale.setLocale"
      @dismiss="dismissSetup"
    />
    <WorkbenchShell
      :terminal="terminal"
      v-if="!setupWelcome.isGuideOpen.value"
      :settings-open="settingsOpen"
      :history-open="compactHistoryOpen"
      :inspector-open="compactInspectorOpen"
      :search-open="compactSearchOpen"
      :layout-mode="layout.mode.value"
      :activity="ide.activity.value"
      :sidebar-visible="ide.sidebarVisible.value"
      :zen-active="zen.active.value"
      :zen-show-activity-bar="zen.showActivityBar.value"
      :zen-show-status-bar="zen.showStatusBar.value"
      :zen-show-tabs="zen.showTabs.value"
      :zen-single-tab="zen.singleTab.value"
      :zen-hide-line-numbers="zen.hideLineNumbers.value"
      :zen-centered-width="zen.centeredWidth.value"
      :zen-centered-margin="zen.centeredMargin.value"
      @measure-editor-width="zen.setContainerWidth"
      :runs-expanded="ide.runsSectionExpanded.value"
      :panel-visible="ide.panelVisible.value"
      :panel-maximized="ide.panelMaximized.value"
      :sidebar-width="ide.sidebarWidth.value"
      :panel-height="ide.panelHeight.value"
      :files="workspace.files.value"
      :active-path="workspace.activePath.value"
      :tree="workspace.tree.value"
      :workspace-root="workspace.root.value"
      :workspace-kind="workspace.store.kind"
      :platform="bridge?.platform"
      :workspace-busy="workspace.status.value === 'loading'"
      :workspace-error="workspace.error.value"
      :creating-file="creatingFile"
      :creating-folder="creatingFolder"
      :search="search"
      :remote="remote"
      :source-control="sourceControl"
      :reveal-request="revealRequest"
      :backend="backend"
      :local-available="localReady || local.runtimes.value.some((runtime) => runtime.available)"
      :isolated-available="isolatedReady || local.isolation.value.available"
      :local-runtimes="local.runtimes.value"
      :cursor="cursor"
      :status-text="statusText"
      :connection-state="connectionState"
      :icon-theme="theme.theme.value"
      :theme="theme.theme.value"
      :workspace-label="workspace.root.value?.name"
      :recent-files="editorHistory.recentPaths.value"
      :api-host="apiHost"
      :history="runHistory.history.value"
      :runtimes="availableRuntimes"
      :runtime="selectedRuntime"
      :language="language"
      :source="source"
      :editor-settings="userSettings.settings.value.editor"
      :phase="executionPhase"
      :current-job="currentJob"
      :result="result"
      :error="requestError"
      :polling-stopped="pollingStopped"
      :active-output-tab="runner.activeOutputTab.value"
      :can-run="canRun"
      :can-resume="canResume"
      @select-activity="selectActivity"
      @toggle-sidebar="ide.toggleSidebar"
      @toggle-runs-section="ide.toggleRunsSection"
      @resize-sidebar="ide.resizeSidebar"
      @resize-panel="ide.resizePanel"
      @reset-pane-sizes="ide.resetPaneSizes"
      :collapse-request="{ token: collapseToken }"
      @collapse-folders="collapseToken += 1"
      @clear-history="runHistory.clear()"
      @toggle-panel-maximize="ide.togglePanelMaximize"
      @close-panel="ide.togglePanel"
      @show-panel="ide.showPanel"
      @toggle-terminal="toggleTerminal"
      @open-setup="setupWelcome.reopen"
      @open-settings="openSettings"
      @toggle-theme="theme.toggleTheme"
      @open-palette="openPalette()"
      @select-file="selectFile"
      @close-file="closeFiles([$event])"
      @close-files="closeFiles"
      @copy-file-path="copyFilePath"
      @reveal-file="revealInExplorer"
      @move-file="workspace.moveFile($event.from, $event.toIndex)"
      @create-file="createFile"
      @update:creating-file="setCreatingFile"
      @update:creating-folder="setCreatingFolder"
      @create-folder="createFolder"
      @search-files="runSearch"
      @select-search-result="selectSearchResult"
      @update:search-query="search.query.value = $event"
      @update:search-case-sensitive="search.caseSensitive.value = $event"
      @clear-search="search.clear()"
      @open-remote="openRemoteSession"
      @remember-remote-directory="rememberRemoteDirectory($event.host, $event.directory)"
      @forget-remote-directory="forgetRemoteDirectory($event.host, $event.directory)"
      @refresh-source-control="sourceControl.load()"
      @update:source-control-message="sourceControl.message.value = $event"
      @stage-source-control="sourceControl.stage($event)"
      @commit-source-control="sourceControl.commit()"
      @remove-file="removeFile"
      @open-folder="openFolder"
      @refresh-tree="refreshTree"
      @save-file="saveActive"
      @update:backend="updateBackend"
      @update:cursor="cursor = $event"
      @select-history="selectHistoryItem"
      @update:language="updateLanguage"
      @update:source="updateSource"
      @update:active-output-tab="setActiveOutputTab"
      @run="runActive"
      @stop="stopActive"
      @resume="resumeActive"
      @close-history="compactHistoryOpen = false"
      @close-inspector="compactInspectorOpen = false"
      @close-search="compactSearchOpen = false"
    >
      <template #editor>
        <SettingsView
          v-if="settingsOpen"
          ref="settingsView"
          :preference="theme.preference.value"
          :theme="theme.theme.value"
          :colors="appearance.colors.value"
          :customized="appearance.customized.value"
          :color-scheme="colorScheme.colorScheme.value"
          :locale="locale.locale.value"
          :t="locale.t"
          :connection-state="runner.connectionState.value"
          :api-endpoint="apiRuntime.apiBaseUrl.value"
          :pairing-enabled="Boolean(bridge)"
          :platform="bridge?.platform"
          :user-settings="userSettings.settings.value"
          @back="closeSettings"
          @change-theme="theme.setTheme"
          @change-color="appearance.setColor"
          @reset-colors="appearance.resetColors"
          @reset-color="appearance.resetColor"
          @change-color-scheme="colorScheme.setColorScheme"
          @change-locale="locale.setLocale"
          @change-editor-setting="userSettings.setEditor"
          @change-file-setting="userSettings.setFiles"
          @change-workbench-setting="userSettings.setWorkbench"
          @open-api-endpoint="openApiEndpoint"
          @open-setup="openSetupFromSettings"
          @show-history="showSettingsHistory"
          @show-inspector="showSettingsInspector"
          @open-github="openGithub"
        />
      </template>
    </WorkbenchShell>
    <NotificationToasts :toasts="notifications.toasts.value" @dismiss="notifications.dismiss" />

  </div>
</template>
