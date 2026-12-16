// Workspace folder access for the desktop app. Every path that arrives from the
// renderer is confined to the folder the user opened: the renderer never picks
// an absolute path, and the main process rejects anything that escapes the root.
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIgnoreMatcher, parseGitignore } from './gitignore.mjs';

export const IGNORED_DIRECTORIES = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  '.next',
  '.venv',
  '.cache',
  '__pycache__',
  'build',
  'dist',
  'node_modules',
  'target',
]);

export const MAX_TREE_ENTRIES = 2000;
export const MAX_TREE_DEPTH = 6;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

const CANONICAL_ROOT = Symbol('canonicalRoot');

export function normalizeRelativePath(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    throw new Error('a workspace file path is required');
  }
  const value = input.trim().replaceAll('\\', '/');
  if (value.includes('\0')) throw new Error('workspace paths must not contain NUL bytes');
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) {
    throw new Error('workspace paths must be relative to the opened folder');
  }
  const segments = value.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (!segments.length) throw new Error('a workspace file path is required');
  if (segments.includes('..')) throw new Error('workspace paths must not escape the opened folder');
  return segments.join('/');
}

export function resolveInsideRoot(root, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const resolvedRoot = workspaceRootPath(root);
  const resolved = path.resolve(resolvedRoot, normalized);
  if (!isInsideRoot(resolvedRoot, resolved) || resolved === resolvedRoot) {
    throw new Error('workspace paths must stay inside the opened folder');
  }
  return resolved;
}

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

function workspaceRootPath(root) {
  if (typeof root === 'string' && root.trim() !== '') return path.resolve(root);
  if (root?.[CANONICAL_ROOT] === true && typeof root.path === 'string') return root.path;
  throw new Error('open a workspace folder first');
}

function sameDirectoryIdentity(left, right) {
  return Boolean(right?.isDirectory())
    && left.dev === right.dev
    && left.ino === right.ino
    && left.birthtimeNs === right.birthtimeNs;
}

function workspaceRootChangedError() {
  const error = new Error('workspace root changed since it was opened');
  error.code = 'WORKSPACE_ROOT_CHANGED';
  return error;
}

async function bindWorkspaceRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') throw new Error('a workspace folder is required');
  const selected = path.resolve(root);
  const selectedInfo = await stat(selected, { bigint: true }).catch(() => null);
  if (!selectedInfo?.isDirectory()) throw new Error(`workspace folder not found: ${root}`);
  const canonicalPath = await realpath(selected).catch(() => null);
  if (!canonicalPath) throw new Error(`workspace folder not found: ${root}`);
  const canonicalInfo = await stat(canonicalPath, { bigint: true }).catch(() => null);
  if (!sameDirectoryIdentity(selectedInfo, canonicalInfo)) throw workspaceRootChangedError();
  return Object.freeze({
    [CANONICAL_ROOT]: true,
    path: canonicalPath,
    dev: canonicalInfo.dev,
    ino: canonicalInfo.ino,
    birthtimeNs: canonicalInfo.birthtimeNs,
  });
}

// A root binding is an identity, not a promise that whatever currently occupies
// the opened path is still the folder the user selected. Re-check both the path
// entry and its canonical target before every path-based filesystem operation.
export async function verifyWorkspaceRoot(root) {
  if (typeof root === 'string') {
    if (root.trim() === '') throw new Error('open a workspace folder first');
    const canonicalPath = await realpath(path.resolve(root)).catch(() => null);
    const info = canonicalPath ? await stat(canonicalPath).catch(() => null) : null;
    if (!canonicalPath || !info?.isDirectory()) {
      throw new Error(`workspace folder not found: ${root}`);
    }
    return canonicalPath;
  }
  workspaceRootPath(root);
  const info = await lstat(root.path, { bigint: true }).catch(() => null);
  if (!sameDirectoryIdentity(root, info)) throw workspaceRootChangedError();
  const canonicalPath = await realpath(root.path).catch(() => null);
  if (canonicalPath !== root.path) throw workspaceRootChangedError();
  return canonicalPath;
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

// Resolve one renderer-supplied relative path against the verified canonical
// root. Every existing component is checked without following links and then
// compared by its real path, so neither a rebound root nor a symlink inside the
// workspace can redirect list/search/git/runner arguments outside the folder.
export async function resolveWorkspaceEntry(root, relativePath, { allowMissing = false } = {}) {
  const normalized = normalizeRelativePath(relativePath);
  const canonicalRoot = await verifyWorkspaceRoot(root);
  const segments = normalized.split('/');
  let current = canonicalRoot;
  for (let index = 0; index < segments.length; index += 1) {
    const next = path.join(current, segments[index]);
    let info;
    try {
      info = await lstat(next);
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissing) {
        current = path.join(next, ...segments.slice(index + 1));
        break;
      }
      throw symbolicLinkError(error);
    }
    if (info?.isSymbolicLink()) throw symbolicLinkError();
    const canonicalPath = await realpath(next);
    if (!isInsideRoot(canonicalRoot, canonicalPath)) {
      throw new Error('workspace paths must stay inside the opened folder');
    }
    current = canonicalPath;
  }
  if (!isInsideRoot(canonicalRoot, current) || current === canonicalRoot) {
    throw new Error('workspace paths must stay inside the opened folder');
  }
  return {
    absolute: current,
    normalized,
    canonicalRoot,
    workingDirectory: path.dirname(current),
  };
}

function symbolicLinkError(error) {
  if (error && !['ELOOP', 'EINVAL', 'EMLINK'].includes(error.code)) return error;
  return new Error('workspace file operations must not follow symbolic links');
}

// Refuse links before they can redirect an operation, and resolve every
// existing component to verify its real location. Missing trailing components
// are checked again after recursive directory creation.
async function assertSafeWorkspacePath(root, relativePath, { allowMissing = false } = {}) {
  const normalized = normalizeRelativePath(relativePath);
  const absolute = resolveInsideRoot(root, relativePath);
  const canonicalRoot = await verifyWorkspaceRoot(root);
  const segments = normalized.split('/');
  let current = workspaceRootPath(root);
  for (const segment of segments) {
    current = path.join(current, segment);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error?.code === 'ENOENT' && allowMissing) break;
      throw symbolicLinkError(error);
    }
    if (info?.isSymbolicLink()) throw symbolicLinkError();
    const canonicalPath = await realpath(current);
    if (!isInsideRoot(canonicalRoot, canonicalPath)) {
      throw new Error('workspace paths must stay inside the opened folder');
    }
  }
  return { absolute, normalized };
}

async function openWorkspaceFile(root, relativePath, flags) {
  const { absolute, normalized } = await assertSafeWorkspacePath(root, relativePath).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
    throw error;
  });
  let handle;
  try {
    handle = await open(absolute, flags | NO_FOLLOW);
  } catch (error) {
    throw symbolicLinkError(error);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`workspace file not found: ${relativePath}`);
    await assertSafeWorkspacePath(root, normalized);
    return { handle, normalized };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function readDirectory(directory) {
  return readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error?.code === 'ENOENT') return [];
    throw error;
  });
}

export async function listWorkspaceTree(root, options = {}) {
  const maxEntries = Number.isInteger(options.maxEntries) ? options.maxEntries : MAX_TREE_ENTRIES;
  const maxDepth = Number.isInteger(options.maxDepth) ? options.maxDepth : MAX_TREE_DEPTH;
  const ignored = options.ignored ?? IGNORED_DIRECTORIES;
  // The reference keeps git-ignored entries visible by default and marks them;
  // `explorer.excludeGitIgnore` (default false) is what actually hides them.
  const excludeGitIgnore = options.excludeGitIgnore === true;
  const resolvedRoot = await verifyWorkspaceRoot(root);
  const confirmRoot = async () => {
    const current = await verifyWorkspaceRoot(root);
    if (current !== resolvedRoot) throw workspaceRootChangedError();
  };

  let entries = 0;
  let truncated = false;

  // Every .gitignore the walk meets is read on the way down, so the rules for a
  // directory are known before its children are visited. Nested files layer over
  // their parents, as git layers them.
  const ignoreFiles = [];

  async function walk(directory, depth) {
    if (depth > maxDepth || entries >= maxEntries) {
      truncated = true;
      return [];
    }
    await confirmRoot();
    const dirents = (await readDirectory(directory))
      .filter((entry) => !entry.isSymbolicLink())
      .filter((entry) => !(entry.isDirectory() && ignored.has(entry.name)))
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1;
        return left.name.localeCompare(right.name);
      });

    // A .gitignore in this directory governs this directory and everything below.
    const ignoreEntry = dirents.find((entry) => entry.isFile() && entry.name === '.gitignore');
    if (ignoreEntry) {
      const relative = path.relative(resolvedRoot, path.join(directory, '.gitignore')).replaceAll('\\', '/');
      const text = await readFile(path.join(directory, '.gitignore'), 'utf8').catch(() => '');
      const rules = parseGitignore(text);
      if (rules.length) ignoreFiles.push({ directory: path.posix.dirname(relative) === '.' ? '' : path.posix.dirname(relative), rules });
    }
    const isIgnored = createIgnoreMatcher(ignoreFiles);

    const nodes = [];
    for (const dirent of dirents) {
      if (entries >= maxEntries) {
        truncated = true;
        break;
      }
      const absolute = path.join(directory, dirent.name);
      const relative = path.relative(resolvedRoot, absolute).replaceAll('\\', '/');
      const isDirectory = dirent.isDirectory();
      const ignoredByGit = isIgnored(relative, isDirectory);
      if (ignoredByGit && excludeGitIgnore) continue;
      entries += 1;
      if (isDirectory) {
        nodes.push({
          path: relative,
          name: dirent.name,
          type: 'directory',
          ...(ignoredByGit ? { ignored: true } : {}),
          children: await walk(absolute, depth + 1),
        });
      } else if (dirent.isFile()) {
        nodes.push({
          path: relative,
          name: dirent.name,
          type: 'file',
          ...(ignoredByGit ? { ignored: true } : {}),
        });
      }
    }
    return nodes;
  }

  const tree = await walk(resolvedRoot, 0);
  await confirmRoot();
  return { tree, truncated };
}

export async function readWorkspaceFile(root, relativePath) {
  const { handle } = await openWorkspaceFile(root, relativePath, constants.O_RDONLY).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
    throw error;
  });
  const info = await handle.stat();
  if (info.size > MAX_FILE_BYTES) {
    await handle.close();
    throw new Error(`workspace file is too large to open: ${relativePath}`);
  }
  return handle.readFile('utf8').finally(() => handle.close());
}

function assertFileContent(content) {
  if (typeof content !== 'string') throw new Error('file content must be a string');
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error('file content exceeds the 2 MiB workspace limit');
}

export async function writeWorkspaceFile(root, relativePath, content) {
  assertFileContent(content);
  const { handle, normalized } = await openWorkspaceFile(root, relativePath, constants.O_WRONLY).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
    throw error;
  });
  await handle.truncate(0).then(() => handle.writeFile(content, 'utf8')).finally(() => handle.close());
  return { path: normalized, bytes: Buffer.byteLength(content, 'utf8') };
}

export async function createWorkspaceFile(root, relativePath, content = '') {
  assertFileContent(content);
  const normalized = normalizeRelativePath(relativePath);
  const { absolute } = await assertSafeWorkspacePath(root, normalized, { allowMissing: true });
  const existing = await stat(absolute).catch(() => null);
  if (existing) throw new Error(`a file named ${relativePath} already exists`);
  await mkdir(path.dirname(absolute), { recursive: true });
  await assertSafeWorkspacePath(root, normalized, { allowMissing: true });
  let handle;
  try {
    handle = await open(absolute, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const info = await lstat(absolute).catch(() => null);
      if (info && !info.isSymbolicLink()) throw new Error(`a file named ${relativePath} already exists`);
    }
    throw symbolicLinkError(error);
  }
  try {
    await handle.writeFile(content, 'utf8');
    await assertSafeWorkspacePath(root, normalized);
  } catch (error) {
    await unlink(absolute).catch(() => {});
    throw error;
  } finally {
    await handle.close();
  }
  return { path: normalized, bytes: Buffer.byteLength(content, 'utf8') };
}

// Creating a folder never writes content, so it stays a separate call: the
// renderer can make an empty directory without inventing a placeholder file.
export async function createWorkspaceFolder(root, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const segments = normalized.split('/');
  if (segments.length > MAX_TREE_DEPTH) {
    throw new Error(`the folder depth cannot exceed ${MAX_TREE_DEPTH} levels`);
  }
  const absolute = resolveInsideRoot(root, normalized);
  await assertSafeWorkspacePath(root, normalized, { allowMissing: true });
  const existing = await stat(absolute).catch(() => null);
  if (existing) throw new Error(`a folder named ${normalized} already exists`);
  await mkdir(absolute, { recursive: true });
  try {
    await assertSafeWorkspacePath(root, normalized);
  } catch (error) {
    await rm(absolute, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return { path: normalized };
}

export async function deleteWorkspaceFile(root, relativePath) {
  const normalized = normalizeRelativePath(relativePath);
  const { absolute } = await assertSafeWorkspacePath(root, normalized).catch((error) => {
    if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
    throw error;
  });
  const info = await lstat(absolute).catch(() => null);
  if (!info?.isFile()) throw new Error(`workspace file not found: ${relativePath}`);
  await unlink(absolute);
  return { path: normalized };
}

// Remembers the last opened folder so the desktop app reopens the same
// workspace on the next launch.
export function createWorkspaceSession({ storeFile } = {}) {
  let root;
  let canonicalRoot;

  function current() {
    return root ? { path: root, name: path.basename(root) } : null;
  }

  async function persist() {
    if (!storeFile) return;
    await mkdir(path.dirname(storeFile), { recursive: true });
    await writeFile(storeFile, `${JSON.stringify({ root: root ?? null }, null, 2)}\n`, 'utf8');
  }

  return {
    current,
    get root() {
      return root;
    },
    get canonicalRoot() {
      return canonicalRoot;
    },
    async setRoot(next) {
      const binding = await bindWorkspaceRoot(next);
      root = binding.path;
      canonicalRoot = binding;
      await persist();
      return current();
    },
    async clear() {
      root = undefined;
      canonicalRoot = undefined;
      await persist();
      return null;
    },
    async restore() {
      if (!storeFile) return current();
      const raw = await readFile(storeFile, 'utf8').catch(() => '');
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.root !== 'string') return null;
        const binding = await bindWorkspaceRoot(parsed.root).catch(() => null);
        if (!binding) return null;
        root = binding.path;
        canonicalRoot = binding;
      } catch {
        return null;
      }
      return current();
    },
  };
}
