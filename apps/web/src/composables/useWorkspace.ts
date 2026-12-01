import { computed, readonly, ref, type ComputedRef, type DeepReadonly, type Ref } from 'vue';
import type { WorkspaceRoot, WorkspaceTreeNode } from '../services/desktopBridge';
import {
  SCRATCH_FILE_NAME,
  resolveWorkspaceStore,
  type WorkspaceStore,
} from '../services/workspaceStore';
import { languageForPath } from '../editor/language';

export type WorkspaceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface WorkspaceFile {
  path: string;
  name: string;
  language: string;
  source: string;
  dirty: boolean;
}

export interface WorkspaceController {
  store: WorkspaceStore;
  isDesktop: ComputedRef<boolean>;
  status: Readonly<Ref<WorkspaceStatus>>;
  error: Readonly<Ref<string | undefined>>;
  root: Readonly<Ref<WorkspaceRoot | undefined>>;
  tree: Readonly<Ref<readonly DeepReadonly<WorkspaceTreeNode>[]>>;
  files: Readonly<Ref<readonly DeepReadonly<WorkspaceFile>[]>>;
  activePath: Readonly<Ref<string>>;
  activeFile: ComputedRef<WorkspaceFile | undefined>;
  dirtyCount: ComputedRef<number>;
  initialize(): Promise<void>;
  openFolder(): Promise<boolean>;
  openPaths(): string[];
  refreshTree(): Promise<void>;
  openFile(path: string): Promise<void>;
  createFile(name: string, language?: string, folder?: string): Promise<string>;
  createFolder(path: string): Promise<string>;
  closeFile(path: string): void;
  moveFile(from: string, toIndex: number): void;
  removeFile(path: string): Promise<void>;
  setActive(path: string): void;
  updateSource(source: string): void;
  setLanguage(language: string): void;
  saveFile(path: string): Promise<boolean>;
  saveActive(): Promise<boolean>;
  saveAll(): Promise<boolean>;
}

const STARTERS: Readonly<Record<string, (name: string) => string>> = {
  python: () => 'print("Hello from Sandkasten")\n',
  javascript: () => 'console.log("Hello from Sandkasten");\n',
  typescript: () => 'const message: string = "Hello from Sandkasten";\nconsole.log(message);\n',
  go: () => 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello from Sandkasten")\n}\n',
  rust: () => 'fn main() {\n    println!("Hello from Sandkasten");\n}\n',
  c: () => '#include <stdio.h>\n\nint main(void) {\n    puts("Hello from Sandkasten");\n    return 0;\n}\n',
  cpp: () => '#include <iostream>\n\nint main() {\n    std::cout << "Hello from Sandkasten" << std::endl;\n    return 0;\n}\n',
  java: () => 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello from Sandkasten");\n    }\n}\n',
  bash: () => '#!/usr/bin/env bash\necho "Hello from Sandkasten"\n',
  ruby: () => 'puts "Hello from Sandkasten"\n',
  php: () => '<?php\necho "Hello from Sandkasten\\n";\n',
  sql: () => 'SELECT 1 AS hello;\n',
};

export function starterSource(language: string, name: string): string {
  const make = STARTERS[language];
  return make ? make(name) : `// ${name}\n`;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

function firstFile(nodes: readonly WorkspaceTreeNode[]): string {
  const queue = [...nodes];
  const found: string[] = [];
  while (queue.length) {
    const node = queue.shift() as WorkspaceTreeNode;
    if (node.type === 'file') found.push(node.path);
    else if (node.children) queue.push(...node.children);
  }
  if (found.includes(SCRATCH_FILE_NAME)) return SCRATCH_FILE_NAME;
  return found.sort((left, right) => left.localeCompare(right))[0] ?? '';
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertSimpleName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a file name');
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new Error('File names cannot contain path separators');
  }
  if (trimmed === '.' || trimmed === '..') throw new Error('Enter a valid file name');
  return trimmed;
}

// A folder may be nested, so its path keeps separators; the store backend
// re-validates every segment and still confines it to the opened folder.
function assertFolderPath(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/').split('/').filter((segment) => segment !== '').join('/');
  if (!normalized) throw new Error('Enter a folder name');
  if (normalized.includes('\0')) throw new Error('Enter a valid folder name');
  if (normalized.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new Error('Folder names cannot contain path separators');
  }
  return normalized;
}

// The Explorer's `explorer.excludeGitIgnore` equivalent. It is read at tree-load
// time only, so a setting change is applied by the caller refreshing the tree.
export interface WorkspaceOptions {
  excludeGitIgnore?: Ref<boolean>;
}

export function useWorkspace(options: WorkspaceOptions = {}): WorkspaceController {
  const excludeGitIgnore = options.excludeGitIgnore ?? ref(false);
  const store = resolveWorkspaceStore();
  const status = ref<WorkspaceStatus>('idle');
  const error = ref<string>();
  const root = ref<WorkspaceRoot>();
  const tree = ref<WorkspaceTreeNode[]>([]);
  const files = ref<WorkspaceFile[]>([]);
  const activePath = ref('');
  const pendingWrites = new Map<string, Promise<boolean>>();
  const isDesktop = computed(() => store.kind === 'desktop');

  const activeFile = computed(() => files.value.find((file) => file.path === activePath.value));
  const dirtyCount = computed(() => files.value.filter((file) => file.dirty).length);

  function openPaths(): string[] {
    return files.value.map((file) => file.path);
  }

  async function refreshTree(): Promise<void> {
    // The reference keeps git-ignored entries visible by default and only hides
    // them when `explorer.excludeGitIgnore` is on, so the tree is asked for
    // whichever of the two the user chose.
    tree.value = await store.list({ excludeGitIgnore: excludeGitIgnore.value });
  }

  async function openFile(path: string): Promise<void> {
    if (!path) return;
    const existing = files.value.find((file) => file.path === path);
    if (existing) {
      activePath.value = path;
      return;
    }
    const source = await store.read(path);
    // A second click can arrive before the first read finishes. Recheck after
    // the asynchronous boundary so it neither adds a duplicate tab nor replaces
    // edits made since the first click opened the file.
    if (files.value.some((file) => file.path === path)) {
      activePath.value = path;
      return;
    }
    files.value = [
      ...files.value,
      { path, name: baseName(path), language: languageForPath(path), source, dirty: false },
    ];
    activePath.value = path;
  }

  async function initialize(): Promise<void> {
    status.value = 'loading';
    error.value = undefined;
    try {
      root.value = (await store.root()) ?? undefined;
      await refreshTree();
      const first = files.value.length ? '' : firstFile(tree.value);
      if (first) await openFile(first);
      status.value = 'ready';
    } catch (cause) {
      error.value = messageFrom(cause);
      status.value = 'error';
    }
  }

  async function openFolder(): Promise<boolean> {
    status.value = 'loading';
    error.value = undefined;
    try {
      const selected = await store.openFolder();
      if (!selected) {
        status.value = 'ready';
        return false;
      }
      root.value = selected;
      files.value = [];
      activePath.value = '';
      await refreshTree();
      const first = firstFile(tree.value);
      if (first) await openFile(first);
      status.value = 'ready';
      return true;
    } catch (cause) {
      error.value = messageFrom(cause);
      status.value = 'error';
      return false;
    }
  }

  async function createFile(name: string, language = '', folder = ''): Promise<string> {
    error.value = undefined;
    try {
      const directory = folder ? assertFolderPath(folder) : '';
      const fileName = directory ? `${directory}/${assertSimpleName(name)}` : assertSimpleName(name);
      if (openPaths().includes(fileName)) {
        await openFile(fileName);
        return fileName;
      }
      const detected = language || languageForPath(fileName) || 'python';
      await store.create(fileName, starterSource(detected, fileName));
      await refreshTree();
      await openFile(fileName);
      return fileName;
    } catch (cause) {
      error.value = messageFrom(cause);
      throw cause instanceof Error ? cause : new Error(messageFrom(cause));
    }
  }

  async function createFolder(path: string): Promise<string> {
    error.value = undefined;
    try {
      const folderPath = assertFolderPath(path);
      const created = await store.createFolder(folderPath);
      await refreshTree();
      return created.path;
    } catch (cause) {
      error.value = messageFrom(cause);
      throw cause instanceof Error ? cause : new Error(messageFrom(cause));
    }
  }

  async function removeFile(path: string): Promise<void> {
    error.value = undefined;
    try {
      await store.remove(path);
      closeFile(path);
      await refreshTree();
      const next = firstFile(tree.value);
      if (!files.value.length && next) await openFile(next);
    } catch (cause) {
      error.value = messageFrom(cause);
    }
  }

  function closeFile(path: string): void {
    const index = files.value.findIndex((file) => file.path === path);
    if (index === -1) return;
    const remaining = files.value.filter((file) => file.path !== path);
    files.value = remaining;
    if (activePath.value === path) {
      activePath.value = (remaining[index] ?? remaining[index - 1] ?? remaining[0])?.path ?? '';
    }
  }

  function setActive(path: string): void {
    if (files.value.some((file) => file.path === path)) activePath.value = path;
  }

  // Dragging a tab moves it in the strip. `toIndex` is the tab's final position,
  // so the caller works in strip order rather than in "insert before" terms.
  function moveFile(from: string, toIndex: number): void {
    const index = files.value.findIndex((file) => file.path === from);
    if (index === -1) return;
    const target = Math.min(files.value.length - 1, Math.max(0, Math.round(toIndex)));
    if (target === index) return;
    const next = [...files.value];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    files.value = next;
  }

  function patchActive(patch: (file: WorkspaceFile) => WorkspaceFile): void {
    files.value = files.value.map((file) => (file.path === activePath.value ? patch(file) : file));
  }

  function updateSource(source: string): void {
    patchActive((file) => (file.source === source ? file : { ...file, source, dirty: true }));
  }

  function setLanguage(language: string): void {
    patchActive((file) => (file.language === language ? file : { ...file, language, dirty: file.dirty }));
  }

  async function saveFile(path: string): Promise<boolean> {
    const file = files.value.find((candidate) => candidate.path === path);
    if (!file) return false;
    // Writes to the same path run in edit order. A completed older snapshot
    // must not mark a newer edit saved or overwrite a later automatic save.
    const previous = pendingWrites.get(path);
    const write = (async () => {
      if (previous) await previous;
      error.value = undefined;
      try {
        await store.write(file.path, file.source);
        files.value = files.value.map((candidate) => (
          candidate.path === file.path && candidate.source === file.source ? { ...candidate, dirty: false } : candidate
        ));
        return true;
      } catch (cause) {
        error.value = messageFrom(cause);
        return false;
      }
    })();
    pendingWrites.set(path, write);
    try { return await write; } finally { if (pendingWrites.get(path) === write) pendingWrites.delete(path); }
  }

  function saveActive(): Promise<boolean> {
    return saveFile(activePath.value);
  }

  // The reference binds this to Ctrl+K S (`Do(2089, 49)`, remapped on Windows to
  // Ctrl+K Ctrl+S) and calls it Save All. It writes only the buffers that actually
  // differ from what is on disk, so it is safe to invoke on a clean workspace, and it
  // reports whether everything succeeded rather than stopping at the first failure.
  async function saveAll(): Promise<boolean> {
    const targets = files.value.filter((file) => file.dirty).map((file) => file.path);
    const results = await Promise.all(targets.map((path) => saveFile(path)));
    return results.every(Boolean);
  }

  return {
    store,
    isDesktop,
    status: readonly(status),
    error: readonly(error),
    root: readonly(root),
    tree: readonly(tree),
    files: readonly(files),
    activePath: readonly(activePath),
    activeFile,
    dirtyCount,
    initialize,
    openFolder,
    refreshTree,
    openPaths,
    openFile,
    createFile,
    createFolder,
    closeFile,
    moveFile,
    removeFile,
    setActive,
    updateSource,
    setLanguage,
    saveFile,
    saveActive,
    saveAll,
  };
}
