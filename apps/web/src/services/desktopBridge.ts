// Typed access to the Electron preload bridge. The browser build has no bridge,
// so every accessor degrades to `undefined` and callers fall back to the
// in-memory workspace and the remote Sandkasten API.

export interface WorkspaceRoot {
  path: string;
  name: string;
}

export interface WorkspaceTreeNode {
  path: string;
  name: string;
  type: 'file' | 'directory';
  /** Matched a `.gitignore` rule; the reference tints these rather than hiding them. */
  ignored?: boolean;
  children?: WorkspaceTreeNode[];
}

export interface LocalRuntimeInfo {
  language: string;
  label: string;
  command: string;
  available: boolean;
  extensions: string[];
}

export interface LocalRunRequest {
  jobId: string;
  path: string;
  language: string;
  timeoutMs?: number;
}

export interface IsolatedRunRequest {
  jobId: string;
  path: string;
  language: string;
  command: string;
  args?: string[];
  timeoutMs?: number;
}

export interface IsolationStatus {
  available: boolean;
  distro: string;
  pidIsolated: boolean;
  networkBlocked: boolean;
}

export interface LocalRunOutput {
  jobId: string;
  status: string;
  language: string;
  stdout: string;
  stderr: string;
  compileStdout?: string;
  compileStderr?: string;
  stdoutEncoding: string;
  stderrEncoding: string;
  compileStdoutEncoding?: string;
  compileStderrEncoding?: string;
  exitCode?: number;
  signal?: number;
  durationMs?: number;
  errorMessage?: string;
  truncated?: { stdout?: boolean; stderr?: boolean };
  command?: string;
}

export interface WorkspaceChange {
  path: string;
  index: string;
  worktree: string;
  staged: boolean;
  status: 'modified' | 'staged' | 'untracked' | 'added' | 'deleted' | 'renamed' | 'conflicted';
}

export interface WorkspaceCommit {
  short: string;
  full: string;
  subject: string;
  author: string;
  date: string;
  /** Branch and tag names pointing at this commit, HEAD marker excluded. */
  refs?: string[];
  /** Full hashes of the commit's parents, first parent first. */
  parents?: string[];
  /** True only for the commit HEAD resolves to. */
  isHead?: boolean;
  /** Committer time in milliseconds, for the row's age. */
  committedAt?: number;
}

export interface WorkspaceRepositoryStatus {
  isRepository: boolean;
  branch: string;
  changes: WorkspaceChange[];
  stagedCount: number;
  history: WorkspaceCommit[];
}

/** Menu identifiers the native chrome accepts; keep in sync with the main process. */
export const WINDOW_MENU_IDS = ['file', 'edit', 'view', 'help'] as const;
export type WindowMenuId = typeof WINDOW_MENU_IDS[number];

export interface WindowMenuRequest {
  id: WindowMenuId;
  /** Anchor in CSS pixels; the main process scales it by the zoom factor. */
  x: number;
  y: number;
  locale: 'en' | 'zh-CN';
}

/**
 * The Electron window runs with a hidden title bar, so the renderer owns the
 * title row: it themes the native overlay controls and opens the real native
 * menus below its own buttons.
 */
export interface WindowChromeBridge {
  integrated: true;
  setTheme(theme: 'light' | 'dark'): Promise<void>;
  showMenu(request: WindowMenuRequest): Promise<void>;
}

/** Desktop previews are served from the main process on an isolated scheme. */
export interface PreviewBridge {
  show(html: string): Promise<string>;
  release(url: string): Promise<boolean | void>;
}

export interface ApiEndpointUpdate {
  changed: boolean;
  apiBaseUrl: string;
}

/** Mirrors the renderer's API override into the desktop CSP. */
export interface ApiEndpointBridge {
  set(value: string): Promise<ApiEndpointUpdate>;
}

export interface TerminalProfile {
  id: string;
  label: string;
  isDefault?: boolean;
}

export interface TerminalSession {
  id: string;
  profileId: string;
  title: string;
  cwd: string;
}

export interface TerminalBridge {
  profiles(): Promise<TerminalProfile[]>;
  create(request: { profileId?: string; cols: number; rows: number }): Promise<TerminalSession>;
  /** Release initial output only once the renderer owns the session buffer. */
  attach(id: string): Promise<void>;
  write(request: { id: string; data: string }): Promise<void>;
  resize(request: { id: string; cols: number; rows: number }): Promise<void>;
  close(id: string): Promise<void>;
  /** Give shell control keys to xterm while its input owns keyboard focus. */
  setFocused(focused: boolean): Promise<void>;
  onData(handler: (event: { id: string; data: string }) => void): () => void;
  onExit(handler: (event: { id: string; exitCode: number }) => void): () => void;
}

export interface RemoteHost {
  alias: string;
  hostName: string;
  user: string;
  port: string;
  directories: string[];
}

export interface RemoteHostList {
  available: boolean;
  configPath: string;
  hosts: RemoteHost[];
}

export interface RemoteSession {
  host: string;
  command: string;
  directory: string;
}

export interface RemoteBridge {
  list(): Promise<RemoteHostList>;
  remember(request: { host: string; directory: string }): Promise<RemoteHostList>;
  forget(request: { host: string; directory: string }): Promise<RemoteHostList>;
  open(request: { host: string; directory?: string; profileId?: string }): Promise<RemoteSession>;
}

export interface DesktopBridge {
  platform: string;
  versions: { chrome?: string; electron?: string };
  workspace: {
    openFolder(): Promise<WorkspaceRoot | null>;
    root(): Promise<WorkspaceRoot | null>;
    /** `excludeGitIgnore` omits git-ignored entries; otherwise they are marked. */
    list(options?: { excludeGitIgnore?: boolean }): Promise<WorkspaceTreeNode[]>;
    read(path: string): Promise<string>;
    write(path: string, content: string): Promise<void>;
    create(path: string, content: string): Promise<void>;
    createFolder(path: string): Promise<{ path: string }>;
    remove(path: string): Promise<void>;
    search(request: { query: string; caseSensitive?: boolean }): Promise<{
      query: string;
      caseSensitive: boolean;
      files: Array<{ path: string; name: string; matches: Array<{ line: number; text: string }> }>;
      fileCount: number;
      matchCount: number;
      truncated: boolean;
    }>;
    status(): Promise<WorkspaceRepositoryStatus>;
    stage(request: { paths: string[] }): Promise<WorkspaceRepositoryStatus>;
    commit(request: { message: string }): Promise<WorkspaceRepositoryStatus>;
  };
  runner: {
    detect(): Promise<LocalRuntimeInfo[]>;
    run(request: LocalRunRequest): Promise<LocalRunOutput>;
    stop(jobId: string): Promise<boolean>;
  };
  isolated?: {
    detect(): Promise<IsolationStatus>;
    run(request: IsolatedRunRequest): Promise<LocalRunOutput>;
    stop(jobId: string): Promise<boolean>;
  };
  remote?: RemoteBridge;
  onMenuCommand(handler: (command: string) => void): void;
  windowChrome?: WindowChromeBridge;
  terminal?: TerminalBridge;
  preview?: PreviewBridge;
  apiEndpoint?: ApiEndpointBridge;
}

const requiredWorkspaceMethods = [
  'openFolder',
  'root',
  'list',
  'read',
  'write',
  'create',
  'createFolder',
  'remove',
  'search',
  'status',
  'stage',
  'commit',
] as const;

const requiredRunnerMethods = ['detect', 'run', 'stop'] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  return isObject(value) && methods.every((method) => typeof value[method] === 'function');
}

export function desktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const candidate = (window as unknown as { sandkastenDesktop?: unknown }).sandkastenDesktop;
  if (!isObject(candidate)) return undefined;
  if (typeof candidate.platform !== 'string' || !isObject(candidate.versions)) return undefined;
  if (!hasMethods(candidate.workspace, requiredWorkspaceMethods)) return undefined;
  if (!hasMethods(candidate.runner, requiredRunnerMethods)) return undefined;
  if (typeof candidate.onMenuCommand !== 'function') return undefined;
  return candidate as unknown as DesktopBridge;
}

export function isDesktopRuntime(): boolean {
  return desktopBridge() !== undefined;
}
