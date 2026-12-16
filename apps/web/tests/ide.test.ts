import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, test, vi, type MockedFunction } from 'vitest';
import App from '../src/App.vue';
import SourceEditor from '../src/components/SourceEditor.vue';
import EditorTabs from '../src/components/ide/EditorTabs.vue';
import IdeBreadcrumbs from '../src/components/ide/IdeBreadcrumbs.vue';
import WorkspaceExplorer from '../src/components/ide/WorkspaceExplorer.vue';
import { useWorkspace } from '../src/composables/useWorkspace';
import { useIdeLayout } from '../src/composables/useIdeLayout';
import { languageForPath } from '../src/editor/language';
import { ancestorPaths, breadcrumbSegments } from '../src/editor/breadcrumbs';
import { windowTitle } from '../src/editor/windowTitle';
import { SCRATCH_FILE_NAME, SCRATCH_FILE_SOURCE, WORKSPACE_STORAGE_KEY } from '../src/services/workspaceStore';
import type { DesktopBridge, IsolationStatus } from '../src/services/desktopBridge';
import type { Runtime } from '../src/services/sandkastenApi';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import { chooseDropdown, dropdownRow, dropdownValue, openDropdown } from './dropdownHelpers';

const api = vi.hoisted(() => ({
  loadRuntimes: vi.fn(),
  submitJob: vi.fn(),
  pollJob: vi.fn(),
}));

vi.mock('../src/services/sandkastenApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/sandkastenApi')>(),
  loadRuntimes: api.loadRuntimes,
  submitJob: api.submitJob,
  pollJob: api.pollJob,
}));

const runtimes: Runtime[] = [
  { language: 'python', version: '3.13', default_entrypoint: 'main.py' },
  { language: 'javascript', version: '24' },
];

// Every bridge member is a spy here, so the stub keeps the bridge's own
// signatures and adds the spy surface on top. `Record<string, Mock>` is not
// enough: its index signature replaces the method signatures, which loses the
// call arguments and makes the stub unassignable to `DesktopBridge`.
type DeepMocked<T> = T extends (...args: never[]) => unknown
  ? MockedFunction<T>
  : T extends object
    ? { [K in keyof T]: DeepMocked<T[K]> }
    : T;
type StubBridge = DesktopBridge & {
  workspace: DeepMocked<DesktopBridge['workspace']>;
  runner: DeepMocked<DesktopBridge['runner']>;
  isolated: DeepMocked<NonNullable<DesktopBridge['isolated']>>;
  onMenuCommand: MockedFunction<DesktopBridge['onMenuCommand']>;
};

function stubBridge(overrides: Partial<DesktopBridge> = {}): StubBridge {
  const files: Record<string, string> = {
    'main.py': 'print("disk")\n',
    'pkg/util.py': 'print("util")\n',
  };
  const bridge = {
    platform: 'win32',
    versions: { electron: '38.0.0' },
    workspace: {
      openFolder: vi.fn(async () => ({ path: 'C:\\ws', name: 'ws' })),
      root: vi.fn(async () => ({ path: 'C:\\ws', name: 'ws' })),
      list: vi.fn(async () => [
        { path: 'pkg', name: 'pkg', type: 'directory' as const, children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' as const }] },
        ...Object.keys(files)
          .filter((path) => !path.startsWith('pkg/'))
          .sort((left, right) => left.localeCompare(right))
          .map((path) => ({ path, name: path.split('/').at(-1) ?? path, type: 'file' as const })),
      ]),
      read: vi.fn(async (path: string) => files[path] ?? ''),
      write: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      create: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      createFolder: vi.fn(async (path: string) => ({ path })),
      remove: vi.fn(async (path: string) => { delete files[path]; }),
      search: vi.fn(), status: vi.fn(), stage: vi.fn(), commit: vi.fn(),
    },
    runner: {
      detect: vi.fn(async () => [
        { language: 'python', label: 'Python', command: 'python', available: true, extensions: ['.py'] },
        { language: 'go', label: 'Go', command: 'go', available: false, extensions: ['.go'] },
      ]),
      run: vi.fn(async (request: { jobId: string; language: string }) => ({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: 'local hello\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
        durationMs: 12,
      })),
      stop: vi.fn(async () => true),
    },
    isolated: {
      detect: vi.fn(async () => ({ available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true })),
      run: vi.fn(async (request: { jobId: string; language: string }) => ({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: 'isolated hello\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
        durationMs: 21,
      })),
      stop: vi.fn(async () => true),
    },
    onMenuCommand: vi.fn(),
    ...overrides,
  };
  return bridge as unknown as StubBridge;
}

function installBridge(bridge: DesktopBridge): void {
  (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop = bridge;
}

function editorViewOf(wrapper: ReturnType<typeof mount>): EditorView {
  const editor = wrapper.getComponent(SourceEditor);
  return (editor.vm as unknown as { editorView: EditorView }).editorView;
}

describe('workspace store and language detection', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => window.localStorage.clear());

  test('maps file extensions to canonical runtimes', () => {
    expect(languageForPath('main.py')).toBe('python');
    expect(languageForPath('src/app.TSX')).toBe('tsx');
    expect(languageForPath('pkg\\util.go')).toBe('go');
    expect(languageForPath('README.md')).toBe('markdown');
    expect(languageForPath('LICENSE')).toBe('');
    expect(languageForPath('')).toBe('');
  });

  test('seeds a scratch workspace and persists edits, files, and deletion', async () => {
    const workspace = useWorkspace();
    await workspace.initialize();
    expect(workspace.store.kind).toBe('memory');
    expect(workspace.activePath.value).toBe(SCRATCH_FILE_NAME);
    expect(workspace.activeFile.value?.source).toBe(SCRATCH_FILE_SOURCE);
    expect(workspace.activeFile.value?.language).toBe('python');

    workspace.updateSource('print("edited")\n');
    expect(workspace.activeFile.value?.dirty).toBe(true);
    expect(await workspace.saveActive()).toBe(true);
    expect(workspace.activeFile.value?.dirty).toBe(false);
    const stored = JSON.parse(window.localStorage.getItem(WORKSPACE_STORAGE_KEY) ?? '{}') as { files?: Record<string, string> };
    expect(stored.files?.[SCRATCH_FILE_NAME]).toBe('print("edited")\n');

    await workspace.createFile('helper.js');
    expect(workspace.files.value.map((file) => file.path)).toEqual([SCRATCH_FILE_NAME, 'helper.js']);
    expect(workspace.activeFile.value?.language).toBe('javascript');
    expect(workspace.tree.value.map((node) => node.path)).toEqual(['helper.js', SCRATCH_FILE_NAME]);

    await workspace.removeFile('helper.js');
    expect(workspace.files.value.map((file) => file.path)).toEqual([SCRATCH_FILE_NAME]);
    await expect(workspace.createFile('bad/name.py')).rejects.toThrow(/path separators/);
    expect(workspace.error.value).toMatch(/path separators/);
  });

  test('creates nested folders that the tree then lists', async () => {
    const workspace = useWorkspace();
    await workspace.initialize();

    workspace.setActive(SCRATCH_FILE_NAME);
    expect(await workspace.createFolder('pkg/deep')).toBe('pkg/deep');
    // The folder itself never becomes the active editor, and the open scratch
    // file stays untouched while the tree gains the new directory.
    expect(workspace.activePath.value).toBe(SCRATCH_FILE_NAME);
    expect(workspace.tree.value.map((node) => `${node.type}:${node.path}`)).toEqual([
      'directory:pkg',
      `file:${SCRATCH_FILE_NAME}`,
    ]);
    expect(workspace.tree.value[0].children?.map((node) => `${node.type}:${node.path}`)).toEqual(['directory:pkg/deep']);
    expect(workspace.error.value).toBeUndefined();

    await expect(workspace.createFolder('../escape')).rejects.toThrow(/workspace|path/i);
    await expect(workspace.createFolder('')).rejects.toThrow(/folder name/i);
  });

  test('closing a tab activates the neighbouring editor', async () => {
    const workspace = useWorkspace();
    await workspace.initialize();
    await workspace.createFile('second.py');
    workspace.closeFile('second.py');
    expect(workspace.activePath.value).toBe(SCRATCH_FILE_NAME);
    workspace.setActive(SCRATCH_FILE_NAME);
    workspace.closeFile(SCRATCH_FILE_NAME);
    expect(workspace.activePath.value).toBe('');
  });
});

describe('ide layout', () => {
  test('names the open file and workspace in the window title', () => {
    expect(windowTitle({ appName: 'Sandkasten' })).toBe('Sandkasten');
    expect(windowTitle({ appName: 'Sandkasten', workspace: 'ws' })).toBe('ws \u2014 Sandkasten');
    expect(windowTitle({ appName: 'Sandkasten', workspace: 'ws', file: 'main.py' })).toBe('main.py \u2014 ws \u2014 Sandkasten');
    expect(windowTitle({ appName: 'Sandkasten', workspace: 'ws', file: 'main.py', dirty: true })).toBe('main.py \u2022 \u2014 ws \u2014 Sandkasten');
    // An unnamed workspace or file leaves no empty separator behind.
    expect(windowTitle({ appName: 'Sandkasten', workspace: '  ', file: '' })).toBe('Sandkasten');
  });

  test('selecting the active activity collapses the sidebar', () => {
    const layout = useIdeLayout();
    expect(layout.activity.value).toBe('explorer');
    expect(layout.sidebarVisible.value).toBe(true);
    layout.selectActivity('explorer');
    expect(layout.sidebarVisible.value).toBe(false);
    layout.selectActivity('runs');
    expect(layout.activity.value).toBe('runs');
    expect(layout.sidebarVisible.value).toBe(true);
    layout.toggleSidebar();
    expect(layout.sidebarVisible.value).toBe(false);
    layout.togglePanel();
    expect(layout.panelVisible.value).toBe(false);
    layout.showPanel();
    expect(layout.panelVisible.value).toBe(true);
  });

  test('collapses and restores the sidebar runs section', () => {
    const layout = useIdeLayout();
    // The section starts expanded and the pane header toggles it.
    expect(layout.runsSectionExpanded.value).toBe(true);
    layout.toggleRunsSection();
    expect(layout.runsSectionExpanded.value).toBe(false);
    layout.toggleRunsSection();
    expect(layout.runsSectionExpanded.value).toBe(true);
  });

  test('maximizing the panel shows it, and hiding it clears the maximized state', () => {
    const layout = useIdeLayout();
    expect(layout.panelMaximized.value).toBe(false);

    layout.togglePanelMaximize();
    expect(layout.panelMaximized.value).toBe(true);
    expect(layout.panelVisible.value).toBe(true);

    layout.togglePanelMaximize();
    expect(layout.panelMaximized.value).toBe(false);

    // Hiding the panel drops the maximized state so reopening restores height.
    layout.togglePanelMaximize();
    expect(layout.panelMaximized.value).toBe(true);
    layout.togglePanel();
    expect(layout.panelVisible.value).toBe(false);
    expect(layout.panelMaximized.value).toBe(false);
    layout.showPanel();
    expect(layout.panelVisible.value).toBe(true);
    expect(layout.panelMaximized.value).toBe(false);
  });

});

describe('workspace explorer', () => {
  test('splits a file path into readable breadcrumb steps', () => {
    expect(breadcrumbSegments('main.py', 'C:\\ws')).toEqual([
      { path: '', name: 'ws', kind: 'root' },
      { path: '', name: 'main.py', kind: 'file' },
    ]);
    expect(breadcrumbSegments('pkg/deep/util.py', 'C:\\ws')).toEqual([
      { path: '', name: 'ws', kind: 'root' },
      { path: 'pkg', name: 'pkg', kind: 'directory' },
      { path: 'pkg/deep', name: 'deep', kind: 'directory' },
      { path: '', name: 'util.py', kind: 'file' },
    ]);
    expect(breadcrumbSegments('', 'C:\\ws')).toEqual([]);
    expect(breadcrumbSegments('C:\\ws', 'C:\\ws')).toEqual([]);
    // A file outside the open workspace keeps its own leading segments rather
    // than pretending to sit under a root it does not belong to.
    expect(breadcrumbSegments('D:\\other\\util.py', 'C:\\ws')).toEqual([
      { path: 'D:', name: 'D:', kind: 'directory' },
      { path: 'D:/other', name: 'other', kind: 'directory' },
      { path: '', name: 'util.py', kind: 'file' },
    ]);
  });

  test('lists the folders above a path so a reveal can open them', () => {
    expect(ancestorPaths('pkg/deep/util.py')).toEqual(['pkg', 'pkg/deep']);
    expect(ancestorPaths('main.py')).toEqual([]);
    expect(ancestorPaths('')).toEqual([]);
  });

  test('scrolls the open file into view when the trail outruns its row', async () => {
    const wrapper = mount(IdeBreadcrumbs, {
      props: { filePath: 'a/b/c/d/util.py', rootPath: 'C:\\ws' },
      attachTo: document.body,
    });
    const bar = wrapper.get('[data-testid="ide-breadcrumbs"]').element as HTMLElement;

    // jsdom has no layout: give the row a viewport narrower than its content and
    // the file crumb an edge past it, then check the scroll that follows.
    Object.defineProperty(bar, 'scrollWidth', { value: 900, configurable: true });
    Object.defineProperty(bar, 'clientWidth', { value: 400, configurable: true });
    const fileCrumb = wrapper.get('.ide-breadcrumbs__step--static').element as HTMLElement;
    fileCrumb.getBoundingClientRect = () => ({ right: 700, left: 620, top: 0, bottom: 22, width: 80, height: 22, x: 620, y: 0, toJSON() {} }) as DOMRect;
    bar.getBoundingClientRect = () => ({ right: 400, left: 0, top: 0, bottom: 22, width: 400, height: 22, x: 0, y: 0, toJSON() {} }) as DOMRect;

    await wrapper.setProps({ filePath: 'a/b/c/d/other.py' });
    await nextTick();

    // The file crumb — the one that says where you are — is what scrolls into
    // sight, not the last folder button that ":last-of-type" would have matched.
    expect(bar.scrollLeft).toBeGreaterThan(0);

    wrapper.unmount();
  });

  test('renders the trail with a clickable folder and a static file', async () => {
    const wrapper = mount(IdeBreadcrumbs, {
      props: { filePath: 'pkg/deep/util.py', rootPath: 'C:\\ws' },
    });

    const steps = wrapper.findAll('.ide-breadcrumbs__step');
    expect(steps.map((step) => step.text())).toEqual(['ws', 'pkg', 'deep', 'util.py']);
    // The root and every folder step open the picker; the file stays static.
    expect(wrapper.findAll('button.ide-breadcrumbs__step').map((step) => step.text())).toEqual(['ws', 'pkg', 'deep']);
    expect(wrapper.get('.ide-breadcrumbs__step--static .file-icon').attributes('data-icon')).toBe('_f_python');

    // A folder step opens the reference's picker instead of only revealing the
    // folder; the picker then offers the level's entries.
    expect(wrapper.find('[data-testid="breadcrumb-picker"]').exists()).toBe(false);
    await wrapper.get('[data-segment="pkg"]').trigger('click');
    expect(wrapper.find('[data-testid="breadcrumb-picker"]').exists()).toBe(false);
    expect(wrapper.emitted('reveal')).toBeUndefined();

    const withTree = mount(IdeBreadcrumbs, {
      props: {
        filePath: 'pkg/util.py',
        rootPath: 'C:\\ws',
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
      },
    });
    await withTree.get('[data-segment="pkg"]').trigger('click');
    const picker = withTree.get('[data-testid="breadcrumb-picker"]');
    expect(picker.findAll('.ide-breadcrumb-picker__item').map((item) => item.attributes('data-path')))
      .toEqual(['pkg', 'main.py']);
    expect(picker.get('[data-path="pkg"]').attributes('aria-current')).toBe('true');

    // Choosing the folder reveals it in the explorer, a file opens instead.
    await picker.get('[data-path="pkg"]').trigger('click');
    expect(withTree.emitted('reveal')).toEqual([['pkg']]);
    expect(withTree.find('[data-testid="breadcrumb-picker"]').exists()).toBe(false);

    await withTree.get('[data-segment="pkg"]').trigger('click');
    await withTree.get('[data-testid="breadcrumb-picker"] [data-path="main.py"]').trigger('click');
    expect(withTree.emitted('select')).toEqual([['main.py']]);
  });

  test('offers the reference header actions and folds every folder at once', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          {
            path: 'pkg',
            name: 'pkg',
            type: 'directory',
            children: [
              {
                path: 'pkg/deep',
                name: 'deep',
                type: 'directory',
                children: [{ path: 'pkg/deep/util.py', name: 'util.py', type: 'file' }],
              },
            ],
          },
          { path: 'src', name: 'src', type: 'directory', children: [{ path: 'src/app.ts', name: 'app.ts', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'main.py',
      },
    });

    // The reference header order: new file, new folder, refresh, collapse all.
    expect(wrapper.findAll('.ide-explorer__actions button').map((button) => button.attributes('data-action'))).toEqual([
      'ide-new-file',
      'ide-new-folder',
      'ide-refresh-tree',
      'ide-collapse-folders',
    ]);
    // pkg holds only the folder deep, so the reference compacts the pair into
    // one "pkg/deep" row: two rows for that branch instead of three.
    expect(wrapper.findAll('[role=treeitem]')).toHaveLength(5);
    expect(wrapper.get('[data-path="pkg"] .ide-tree__name').text()).toBe('pkg/deep');

    await wrapper.get('[data-action=ide-collapse-folders]').trigger('click');
    // Collapsing folds the nested folder too, so only the top level remains.
    expect(wrapper.findAll('[role=treeitem]')).toHaveLength(3);
    expect(wrapper.get('.ide-explorer__collapse').attributes('data-collapsed')).toBe('true');
  });

  test('opens the new-file row inside the selected directory', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'pkg/util.py',
      },
    });

    expect(wrapper.find('[data-testid=ide-inline-create]').exists()).toBe(false);
    await wrapper.get('[data-action=ide-new-file]').trigger('click');

    // The row lands under the selected file's directory, not at the panel top,
    // and carries the directory's depth so it lines up with its siblings.
    const row = wrapper.get('[data-testid=ide-inline-create]');
    expect(row.attributes('data-parent')).toBe('pkg');
    expect(row.attributes('data-depth')).toBe('1');
    expect(wrapper.get('[data-action=ide-new-file]').attributes('aria-pressed')).toBe('true');
  });

  test('creates a file in the selected directory without a folder field', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'pkg/util.py',
      },
    });

    await wrapper.get('[data-action=ide-new-file]').trigger('click');
    // The form takes a name only: the location comes from the selection.
    expect(wrapper.find('[data-testid=ide-inline-create] input[name=fileFolder]').exists()).toBe(false);

    await wrapper.get('input[name=fileName]').setValue('helper.py');
    await wrapper.get('[data-testid=ide-new-file-form]').trigger('submit');
    expect(wrapper.emitted('create')).toEqual([[{ name: 'helper.py', language: 'python', folder: 'pkg' }]]);
    expect(wrapper.find('[data-testid=ide-inline-create]').exists()).toBe(false);
  });

  test('places the row as a sibling when the selection is a file at the root', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [{ path: 'main.py', name: 'main.py', type: 'file' }],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'main.py',
      },
    });

    await wrapper.get('[data-action=ide-new-folder]').trigger('click');
    const row = wrapper.get('[data-testid=ide-inline-create]');
    // A root-level selection creates at the root, matching VS Code.
    expect(row.attributes('data-parent')).toBe('');
    expect(row.attributes('data-depth')).toBe('0');
    expect(row.attributes('data-kind')).toBe('folder');
  });

  test('creates a folder at the selection and reveals a folded target', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          {
            path: 'pkg',
            name: 'pkg',
            type: 'directory',
            children: [{ path: 'pkg/deep', name: 'deep', type: 'directory', children: [] }],
          },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'pkg/deep/util.py',
      },
    });

    // Fold pkg, then start a creation inside it: the row must still be visible,
    // so the directories above the row open themselves.
    await wrapper.get('[data-path="pkg"] .ide-tree__toggle').trigger('click');
    expect(wrapper.find('[data-path="pkg/deep"]').exists()).toBe(false);

    await wrapper.get('[data-action=ide-new-folder]').trigger('click');
    expect(wrapper.get('[data-testid=ide-inline-create]').attributes('data-parent')).toBe('pkg/deep');
    expect(wrapper.get('[data-testid=ide-inline-create]').attributes('data-depth')).toBe('1');

    await wrapper.get('input[name=folderName]').setValue('nested');
    await wrapper.get('[data-testid=ide-new-folder-form]').trigger('submit');
    expect(wrapper.emitted('createFolder')).toEqual([['pkg/deep/nested']]);
    expect(wrapper.find('[data-testid=ide-inline-create]').exists()).toBe(false);
  });

  test('creates at the root when the shell opens the row with nothing selected', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [{ path: 'main.py', name: 'main.py', type: 'file' }],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: '',
        creating: true,
      },
    });

    // The welcome screen and the native Ctrl+N set the flag without a target,
    // and an empty selection must still land in the workspace root.
    const row = wrapper.get('[data-testid=ide-inline-create]');
    expect(row.attributes('data-parent')).toBe('');
    expect(row.attributes('data-depth')).toBe('0');

    await wrapper.get('input[name=fileName]').setValue('fresh.py');
    await wrapper.get('[data-testid=ide-new-file-form]').trigger('submit');
    expect(wrapper.emitted('create')).toEqual([[{ name: 'fresh.py', language: 'python', folder: '' }]]);
  });

  test('renders each directory once and creates inside a selected directory', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'pkg',
      },
    });

    // A directory must render exactly one row: the creation row sits between
    // the directory branch and the file branch, which must not leak into it.
    expect(wrapper.findAll('[data-path="pkg"]')).toHaveLength(1);
    expect(wrapper.findAll('[role="treeitem"]')).toHaveLength(3);

    // Selecting a directory creates inside it rather than beside a file of the
    // same name, so the row belongs to the directory itself.
    await wrapper.get('[data-action=ide-new-file]').trigger('click');
    const row = wrapper.get('[data-testid=ide-inline-create]');
    expect(row.attributes('data-parent')).toBe('pkg');
    expect(row.attributes('data-depth')).toBe('1');
    expect(wrapper.findAll('[data-testid=ide-inline-create]')).toHaveLength(1);

    await wrapper.get('input[name=fileName]').setValue('inside.py');
    await wrapper.get('[data-testid=ide-new-file-form]').trigger('submit');
    expect(wrapper.emitted('create')).toEqual([[{ name: 'inside.py', language: 'python', folder: 'pkg' }]]);
  });

  test('switches the open row from file to folder through the shell flag', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'pkg/util.py',
      },
    });

    // The shell's header button sets its own flag, so a row that is already
    // open must adopt the new kind instead of staying a file row.
    await wrapper.get('[data-action=ide-new-file]').trigger('click');
    expect(wrapper.get('[data-testid=ide-inline-create]').attributes('data-kind')).toBe('file');

    await wrapper.setProps({ creating: false, creatingFolder: true });
    const row = wrapper.get('[data-testid=ide-inline-create]');
    expect(row.attributes('data-kind')).toBe('folder');
    expect(row.attributes('data-parent')).toBe('pkg');
    expect(wrapper.find('[data-testid=ide-new-folder-form]').exists()).toBe(true);
  });

  test('cancels the inline row with Escape and with the close control', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [{ path: 'main.py', name: 'main.py', type: 'file' }],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'main.py',
      },
    });

    await wrapper.get('[data-action=ide-new-file]').trigger('click');
    await wrapper.get('[data-testid=ide-inline-create] input[name=fileName]').trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('[data-testid=ide-inline-create]').exists()).toBe(false);

    await wrapper.get('[data-action=ide-new-file]').trigger('click');
    await wrapper.get('[data-testid=ide-inline-create] [data-action=ide-cancel-create]').trigger('click');
    expect(wrapper.find('[data-testid=ide-inline-create]').exists()).toBe(false);
  });

  test('compacts a chain of single-child folders into one row', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [{
          path: 'a',
          name: 'a',
          type: 'directory',
          children: [{
            path: 'a/b',
            name: 'b',
            type: 'directory',
            children: [{
              path: 'a/b/c',
              name: 'c',
              type: 'directory',
              // A folder holding more than one child ends the chain, so the row
              // stands for a/b/c and shows both files beneath it.
              children: [
                { path: 'a/b/c/one.py', name: 'one.py', type: 'file' },
                { path: 'a/b/c/two.py', name: 'two.py', type: 'file' },
              ],
            }],
          }],
        }],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'a/b/c/one.py',
      },
    });

    // One row for the whole chain instead of one per level, which is what keeps
    // a deep path from walking off the side of the sidebar.
    expect(wrapper.findAll('[role=treeitem]')).toHaveLength(3);
    const head = wrapper.get('[data-path="a"]');
    expect(head.get('.ide-tree__name').text()).toBe('a/b/c');
    expect(head.get('.ide-tree__name').attributes('title')).toBe('a/b/c');
    expect(head.get('.ide-tree__row').attributes('data-chain')).toBe('true');
    // The chain's children hang under the compacted row at one indent level.
    expect(wrapper.get('[data-path="a/b/c/one.py"]').attributes('aria-level')).toBe('2');
    expect(wrapper.findAll('[data-path="a/b/c/one.py"] .ide-tree__guides i')).toHaveLength(1);

    // Folding the head hides the whole chain's contents in one click, and the
    // row keeps its joined label instead of snapping back to the head's name.
    await wrapper.get('[data-path="a"] button').trigger('click');
    expect(wrapper.findAll('[role=treeitem]')).toHaveLength(1);
    expect(wrapper.get('[data-path="a"] .ide-tree__name').text()).toBe('a/b/c');

    // Reopening has to open every folder the row stands for, not just the head,
    // or the contents the row promises to reveal would stay hidden.
    await wrapper.get('[data-path="a"] button').trigger('click');
    expect(wrapper.findAll('[role=treeitem]')).toHaveLength(3);
    expect(wrapper.get('[data-path="a"] button').attributes('aria-expanded')).toBe('true');
  });

  test('renders folders, marks dirty files, and collapses directories', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'pkg', name: 'pkg', type: 'directory', children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' }] },
          { path: 'main.py', name: 'main.py', type: 'file' },
        ],
        root: { path: '/ws', name: 'ws' },
        kind: 'desktop',
        activePath: 'main.py',
        dirtyPaths: ['main.py'],
      },
    });

    expect(wrapper.findAll('[role="treeitem"]')).toHaveLength(3);
    expect(wrapper.get('[data-path="main.py"] .ide-tree__row').classes()).toContain('ide-tree__row--active');
    expect(wrapper.get('[data-path="main.py"] .ide-tree__dirty').text()).toBe('*');
    // A nested row draws one indent guide per level; the root row draws none.
    expect(wrapper.findAll('[data-path="pkg/util.py"] .ide-tree__guides i')).toHaveLength(1);
    expect(wrapper.find('[data-path="pkg"] .ide-tree__guides').exists()).toBe(false);

    await wrapper.get('[data-path="pkg"] button').trigger('click');
    expect(wrapper.findAll('[role="treeitem"]')).toHaveLength(2);

    await wrapper.get('[data-path="main.py"] .ide-tree__open').trigger('click');
    expect(wrapper.emitted('select')).toEqual([['main.py']]);
    await wrapper.get('[data-path="main.py"] .ide-tree__remove').trigger('click');
    expect(wrapper.emitted('remove')).toEqual([['main.py']]);
  });

  test('marks each folder with the upstream folder glyph while it is collapsed and open', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [{ path: 'src', name: 'src', type: 'directory', children: [{ path: 'src/main.py', name: 'main.py', type: 'file' }] }],
        kind: 'desktop',
        activePath: 'src/main.py',
      },
    });

    // A directory starts expanded, so it shows the upstream open glyph and
    // switches to the closed one when it is folded.
    const folder = wrapper.get('[data-path="src"] .file-icon');
    expect(folder.attributes('data-kind')).toBe('folder');
    expect(folder.attributes('data-icon')).toBe('_fd_src_open');
    expect(folder.get('img').attributes('src')).toMatch(/^data:image\/svg\+xml,/);

    await wrapper.get('[data-path="src"] button').trigger('click');
    expect(wrapper.get('[data-path="src"] .file-icon').attributes('data-icon')).toBe('_fd_src');
  });

  test('marks each file with its vscode-icons glyph in the tree and the tab strip', async () => {
    const wrapper = mount(WorkspaceExplorer, {
      props: {
        tree: [
          { path: 'main.py', name: 'main.py', type: 'file' },
          { path: 'app.ts', name: 'app.ts', type: 'file' },
          { path: 'LICENSE', name: 'LICENSE', type: 'file' },
        ],
        kind: 'desktop',
        activePath: 'main.py',
      },
    });

    expect(wrapper.get('[data-path="main.py"] .file-icon').attributes('data-icon')).toBe('_f_python');
    expect(wrapper.get('[data-path="app.ts"] .file-icon').attributes('data-icon')).toBe('_f_typescript');
    expect(wrapper.get('[data-path="LICENSE"] .file-icon').attributes('data-icon')).toBe('_f_license');
    // Folders carry the upstream folder glyphs too, closed and expanded.
    expect(wrapper.get('[data-path="main.py"] .file-icon img').attributes('src')).toMatch(/^data:image\/svg\+xml,/);
    expect(wrapper.get('[data-path="main.py"] .file-icon').attributes('data-kind')).toBe('file');

    const tabs = mount(EditorTabs, {
      props: { files: [{ path: 'main.py', name: 'main.py', dirty: false }], activePath: 'main.py' },
    });
    expect(tabs.get('.ide-tab__select .file-icon').attributes('data-icon')).toBe('_f_python');
  });

  test('brings the active tab into view when the strip has scrolled away', async () => {
    const files = Array.from({ length: 6 }, (_unused, index) => ({
      path: `mod-${index}.py`, name: `mod-${index}.py`, dirty: false,
    }));
    const wrapper = mount(EditorTabs, { props: { files, activePath: 'mod-0.py' }, attachTo: document.body });
    const strip = wrapper.get('[data-testid="editor-tabs"]').element as HTMLElement;
    // jsdom has no layout, so the scroll is recorded instead of performed.
    const scrolled: string[] = [];
    (Element.prototype as unknown as { scrollIntoView: (options: unknown) => void }).scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this.textContent?.trim() ?? '');
    };

    await wrapper.setProps({ activePath: 'mod-5.py' });
    await nextTick();

    // Opening a file from anywhere but the strip — the explorer, quick open, a
    // breadcrumb — has to reveal its tab rather than leave it off-screen.
    expect(scrolled.at(-1)).toBe('mod-5.py');
    expect(strip.querySelector('.ide-tab--active')?.textContent?.trim()).toBe('mod-5.py');

    wrapper.unmount();
  });
});

describe('desktop workbench', () => {
  // Every case here mounts the whole app; leaving them mounted would leave their
  // global key listeners behind, so later cases would see keys consumed by an
  // earlier shell.
  enableAutoUnmount(afterEach);

  beforeEach(() => {
    // Start from a clean store: a previous test's persisted workspace would
    // otherwise decide which file this test opens on load.
    window.localStorage.clear();
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    api.loadRuntimes.mockReset().mockResolvedValue(runtimes);
    api.submitJob.mockReset();
    api.pollJob.mockReset();
  });

  afterEach(() => {
    delete (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop;
    window.localStorage.clear();
  });

  test('makes local execution ready while optional isolation detection is pending', async () => {
    let finishIsolation!: (value: IsolationStatus) => void;
    const isolation = new Promise<IsolationStatus>((resolve) => { finishIsolation = resolve; });
    const bridge = stubBridge();
    bridge.isolated!.detect = vi.fn(() => isolation);
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    try {
      expect(bridge.isolated!.detect).toHaveBeenCalledOnce();
      expect(wrapper.get('[data-testid="ide-status-bar"]').attributes('data-backend')).toBe('local');
      await wrapper.get('[data-action="run-source"]').trigger('click');
      await flushPromises();
      expect(bridge.runner.run).toHaveBeenCalledOnce();
      await chooseDropdown(wrapper, '[data-testid="ide-backend-select"]', 'api');
    } finally {
      finishIsolation({ available: true, distro: 'Ubuntu-22.04', pidIsolated: true, networkBlocked: true });
    }
    await flushPromises();
    expect(wrapper.get('[data-testid="ide-status-bar"]').attributes('data-backend')).toBe('api');
    expect(bridge.runner.detect).toHaveBeenCalledOnce();
  });

  test('renders the editor-first shell with explorer, tabs, panel, and status bar', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    wrapper.get('[data-testid="ide-activity-bar"]');
    wrapper.get('[data-testid="workspace-explorer"]');
    wrapper.get('[data-testid="editor-tabs"]');
    wrapper.get('[data-testid="ide-status-bar"]');
    expect(wrapper.get('[data-testid="ide-status-bar"]').attributes('data-backend')).toBe('local');
    // The strip reads the open buffer: its detected formatting, its encoding, and
    // the language mode, next to the cursor and the problem counters.
    const strip = wrapper.get('[data-testid="ide-status-bar"]');
    expect(strip.text()).toContain('UTF-8');
    expect(strip.text()).toContain('Spaces: 4');
    expect(strip.text()).toContain('LF');
    expect(strip.get('[data-testid="ide-status-language"]').text()).toBe('Python');
    // The breadcrumb trail names the workspace root and the open file.
    expect(wrapper.get('[data-testid="ide-breadcrumbs"]').text()).toContain('ws');
    expect(wrapper.get('[data-testid="ide-breadcrumbs"]').text()).toContain('main.py');
    expect(wrapper.get('[data-path="main.py"]').text()).toContain('main.py');
    expect(editorViewOf(wrapper).state.doc.toString()).toBe('print("disk")\n');
    expect(bridge.workspace.read).toHaveBeenCalledWith('main.py');

    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    expect(editorViewOf(wrapper).state.doc.toString()).toBe('print("util")\n');

    await wrapper.get('[data-action="ide-tab-main.py"]').trigger('click');
    await nextTick();
    expect(editorViewOf(wrapper).state.doc.toString()).toBe('print("disk")\n');

    await wrapper.get('[data-action="ide-close-main.py"]').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-action="ide-tab-main.py"]').exists()).toBe(false);
  });

  test('titles the window after the open file and workspace', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The scratch desktop workspace opens main.py from `ws` on load.
    expect(document.title).toBe('main.py \u2014 ws \u2014 Sandkasten');

    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    expect(document.title).toBe('util.py \u2014 ws \u2014 Sandkasten');
  });

  test('the panel header maximizes and closes the panel', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find('.ide-panel').exists()).toBe(true);
    expect(wrapper.get('[data-testid="workbench-shell"]').classes()).not.toContain('panel-maximized');

    await wrapper.get('[data-action="ide-panel-maximize"]').trigger('click');
    await nextTick();
    expect(wrapper.get('[data-testid="workbench-shell"]').classes()).toContain('panel-maximized');

    await wrapper.get('[data-action="ide-panel-close"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(false);
    expect(wrapper.get('[data-testid="workbench-shell"]').classes()).toContain('without-panel');
  });

  test('activity bar buttons switch the sidebar section without collapsing it', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The reduced title row has no section buttons, so the activity bar is the
    // route that switches the sidebar section. Switching between two different
    // sections keeps the sidebar open; re-selecting the active one is the
    // collapse gesture, which the next test covers.
    await wrapper.get('[data-activity="runs"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.ide-sidebar__title').text()).toBe('Recent runs');
    expect(wrapper.find('.ide-sidebar').exists()).toBe(true);

    await wrapper.get('[data-activity="context"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.ide-sidebar__title').text()).toBe('Inspector');
    expect(wrapper.find('#inspector-panel').exists()).toBe(true);
    expect(wrapper.find('.ide-sidebar').exists()).toBe(true);

    await wrapper.get('[data-activity="explorer"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.ide-sidebar').exists()).toBe(true);
    expect(wrapper.get('[data-activity="explorer"]').attributes('aria-pressed')).toBe('true');
  });

  test('toggles the theme from the activity bar directly above settings', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The two app-wide leaves sit together at the bottom of the lane, the theme
    // toggle first and settings last.
    const buttons = wrapper.findAll('.ide-activity__button');
    expect(buttons.at(-2)?.attributes('data-action')).toBe('toggle-theme');
    expect(buttons.at(-1)?.attributes('data-action')).toBe('open-settings');

    const toggle = wrapper.get('[data-action="toggle-theme"]');
    expect(toggle.classes()).toContain('ide-activity__button--footer');
    // The label names the theme the click moves to, so the control reads as an
    // action rather than a state.
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(toggle.attributes('aria-label')).toBe('Use dark theme');

    await toggle.trigger('click');
    await nextTick();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('sandkasten-theme')).toBe('dark');
    expect(wrapper.get('[data-action="toggle-theme"]').attributes('aria-label')).toBe('Use light theme');

    await wrapper.get('[data-action="toggle-theme"]').trigger('click');
    await nextTick();
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  test('keeps the sidebar collapse control at the top-right of the sidebar header', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    const header = wrapper.get('.ide-sidebar__header');
    expect(header.get('.ide-sidebar__caption').text()).toBe('Explorer');
    const root = wrapper.get('.ide-workspace-root');
    expect(root.get('.ide-sidebar__title').text()).toBe('ws');
    const toggle = root.get('[data-action="toggle-workspace"]');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.get('[data-testid="workspace-explorer"]').isVisible()).toBe(false);
    // A new file must reveal its input even when the workspace was folded.
    await root.get('[data-action="ide-new-file"]').trigger('click');
    await flushPromises();
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('[data-testid="ide-new-file-form"]').isVisible()).toBe(true);
    await wrapper.get('[data-action="ide-cancel-create"]').trigger('click');
    const controls = root.findAll('.ide-sidebar__actions button').map((button) => button.attributes('data-action'));
    expect(controls).toEqual([
      'ide-new-file',
      'ide-new-folder',
      'ide-refresh-tree',
      'ide-collapse-folders',
    ]);
    expect(header.get('[data-action="ide-collapse-sidebar"]').attributes('aria-label')).toContain('Collapse sidebar');

    await header.get('[data-action="ide-collapse-sidebar"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-sidebar').exists()).toBe(false);
    expect(wrapper.find('[data-action="ide-refresh-tree"]').exists()).toBe(false);

    await wrapper.get('[data-activity="runs"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.ide-sidebar__title').text()).toBe('Recent runs');
    expect(wrapper.find('[data-action="ide-collapse-sidebar"]').exists()).toBe(true);
    expect(wrapper.find('[data-action="ide-refresh-tree"]').exists()).toBe(false);
    expect(wrapper.find('.run-history .pane-heading').exists()).toBe(false);

    await wrapper.get('[data-activity="context"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.ide-sidebar__title').text()).toBe('Inspector');
    expect(wrapper.find('#inspector-panel').exists()).toBe(true);
    expect(wrapper.find('.inspector-panel .pane-heading').exists()).toBe(false);
  });

  test('collapses the recent runs section from its pane header', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The runs list sits under the workspace tree behind a VS Code pane header,
    // which toggles the whole section.
    const toggle = () => wrapper.get('.ide-pane-header__toggle');
    expect(toggle().text()).toBe('Recent runs');
    expect(toggle().attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('#history-panel').exists()).toBe(true);
    expect(wrapper.get('.ide-pane-header__twisty').classes()).not.toContain('ide-pane-header__twisty--collapsed');

    await toggle().trigger('click');
    await nextTick();
    expect(toggle().attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('#history-panel').exists()).toBe(false);
    expect(wrapper.get('.ide-pane-header__twisty').classes()).toContain('ide-pane-header__twisty--collapsed');

    await toggle().trigger('click');
    await nextTick();
    expect(toggle().attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('#history-panel').exists()).toBe(true);
  });

  test('clears the recent runs from the pane header action', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // An empty history offers no action; a run adds one to the pane header.
    expect(wrapper.find('[data-action="ide-clear-history"]').exists()).toBe(false);
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-testid="history-item"]')).toHaveLength(1);

    const clear = wrapper.get('[data-action="ide-clear-history"]');
    expect(clear.attributes('aria-label')).toBe('Clear run history');
    await clear.trigger('click');
    await nextTick();
    expect(wrapper.findAll('[data-testid="history-item"]')).toHaveLength(0);
    expect(wrapper.get('#history-panel .empty-state').text()).toBe('Completed runs appear here.');
    expect(wrapper.find('[data-action="ide-clear-history"]').exists()).toBe(false);
  });

  test('raises a toast when a run finishes with the output out of sight', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // Starting a run reveals the panel, so a run the user watches stays inline.
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="notification-toast"]').exists()).toBe(false);

    // A job that settles after the panel was closed is announced instead: the
    // workbench opens the panel when a run starts, so this is the real case.
    let settle: ((value: unknown) => void) | undefined;
    bridge.runner.run.mockImplementationOnce((request: { jobId: string; language: string }) => new Promise((resolve) => {
      settle = () => resolve({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: 'done\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
        durationMs: 420,
      });
    }));
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(true);
    await wrapper.get('[data-action="ide-panel-close"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(false);

    settle?.(undefined);
    await flushPromises();

    const toast = wrapper.get('[data-testid="notification-toast"]');
    expect(toast.attributes('data-kind')).toBe('success');
    expect(toast.get('.ide-toast__message').text()).toBe('Succeeded');
    expect(toast.get('.ide-toast__source').text()).toBe('python · 0.42 s');
    await toast.get('[data-action="dismiss-notification"]').trigger('click');
    expect(wrapper.find('[data-testid="notification-toast"]').exists()).toBe(false);
  });

  test('counts unsaved files on the activity bar, the way the reference badges its source control', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    const explorer = () => wrapper.get('[data-activity="explorer"]');
    expect(explorer().find('[data-testid="activity-badge"]').exists()).toBe(false);

    const view = editorViewOf(wrapper);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'print("changed")\n' } });
    await nextTick();
    expect(explorer().get('[data-testid="activity-badge"]').text()).toBe('1');
    // The count is announced with the item rather than left to the bubble.
    expect(explorer().attributes('aria-label')).toBe('Explorer — 1 unsaved files');

    await wrapper.get('[data-action="ide-save-file"]').trigger('click');
    await flushPromises();
    expect(explorer().find('[data-testid="activity-badge"]').exists()).toBe(false);
    expect(explorer().attributes('aria-label')).toBe('Explorer');
  });

  test('folds every folder from the explorer title action', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The nested file is visible while its folder is expanded.
    expect(wrapper.find('[data-path="pkg/util.py"]').exists()).toBe(true);
    await wrapper.get('[data-action="ide-collapse-folders"]').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-path="pkg/util.py"]').exists()).toBe(false);
    expect(wrapper.get('[data-path="pkg"] .ide-tree__toggle').attributes('aria-expanded')).toBe('false');
    // The action lives in the title row with the view's other actions.
    expect(wrapper.get('[data-action="ide-collapse-folders"]').attributes('aria-label')).toBe('Collapse folders in the explorer');
  });

  test('reaches the desktop-only actions from the palette and the advertised shortcuts', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // Ctrl+O is printed in the palette, so it opens the folder on the desktop.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', ctrlKey: true, cancelable: true }));
    await flushPromises();
    expect(bridge.workspace.openFolder).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    // The title-row and panel actions are palette commands too.
    expect(wrapper.find('[data-command="explorer.collapseAll"]').exists()).toBe(true);
    expect(wrapper.find('[data-command="workspace.refresh"]').exists()).toBe(true);
    expect(wrapper.find('[data-command="view.togglePanelMaximize"]').exists()).toBe(true);

    await wrapper.get('[data-command="explorer.collapseAll"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-path="pkg/util.py"]').exists()).toBe(false);
    expect(wrapper.get('[data-path="pkg"] .ide-tree__toggle').attributes('aria-expanded')).toBe('false');
  });

  test('keeps every workbench region reachable through the scrollable body', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    const body = wrapper.get('.ide-body');
    expect(body.find('.ide-editor').exists()).toBe(true);
    expect(body.find('.job-timeline').exists()).toBe(true);
    expect(body.find('.ide-panel').exists()).toBe(true);
    expect(body.find('.ide-status').exists()).toBe(false);

    const main = wrapper.get('.ide-main');
    expect(main.attributes('aria-label')).toBe('Source workbench');
    // The strip is a sibling of the panes, not part of the editor card, so it
    // can span the whole shell the way the VS Code status bar does.
    const shell = wrapper.get('[data-testid="workbench-shell"]');
    expect(shell.element.lastElementChild?.className).toContain('ide-status');
  });

  test('runs the active file with the local toolchain and shows its output', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    expect(dropdownValue(wrapper, '[data-testid="ide-backend-select"]')).toBe('Local');
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();

    expect(bridge.workspace.write).toHaveBeenCalledWith('main.py', 'print("disk")\n');
    expect(bridge.runner.run).toHaveBeenCalledTimes(1);
    const request = bridge.runner.run.mock.calls[0][0] as { path: string; language: string; jobId: string };
    expect(request.path).toBe('main.py');
    expect(request.language).toBe('python');
    expect(request.jobId).toMatch(/^local-/);
    expect(wrapper.text()).toContain('local hello');
    expect(wrapper.get('[data-testid="ide-status-phase"]').text()).toBe('Succeeded');
    expect(api.submitJob).not.toHaveBeenCalled();
  });

  test('shows the selected local history source, output and status together', async () => {
    const bridge = stubBridge();
    bridge.runner.run
      .mockImplementationOnce(async (request: { jobId: string; language: string }) => ({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: 'first local output\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
        durationMs: 12,
      }))
      .mockImplementationOnce(async (request: { jobId: string; language: string }) => ({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: 'second local output\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
        durationMs: 34,
      }));
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('first local output');

    const view = editorViewOf(wrapper);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'print("second")\n' } });
    await nextTick();
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('second local output');
    expect(wrapper.findAll('[data-testid="history-item"]')).toHaveLength(2);

    await wrapper.findAll('[data-testid="history-item"]')[1].trigger('click');
    await flushPromises();
    expect(editorViewOf(wrapper).state.doc.toString()).toBe('print("disk")\n');
    expect(wrapper.text()).toContain('first local output');
    expect(wrapper.text()).not.toContain('second local output');
    expect(wrapper.get('[data-testid="ide-status-phase"]').text()).toBe('Succeeded');
    expect(wrapper.findAll('[data-testid="history-item"]')[1].attributes('aria-current')).toBe('true');
  }, 10000);

  test('clears a history selection when the execution backend changes', async () => {
    const bridge = stubBridge();
    bridge.runner.run
      .mockResolvedValueOnce({
        jobId: 'local-first',
        status: 'JOB_STATUS_SUCCEEDED',
        language: 'python',
        stdout: 'first local output\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        jobId: 'local-second',
        status: 'JOB_STATUS_SUCCEEDED',
        language: 'python',
        stdout: 'second local output\n',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
        exitCode: 0,
      });
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    const view = editorViewOf(wrapper);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'print("second")\n' } });
    await nextTick();
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();

    await wrapper.findAll('[data-testid="history-item"]')[1].trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('first local output');

    await chooseDropdown(wrapper, '[data-testid="ide-backend-select"]', 'api');
    await flushPromises();
    await chooseDropdown(wrapper, '[data-testid="ide-backend-select"]', 'local');
    await flushPromises();

    // Returning to the local backend shows its latest live result instead of
    // restoring the history selection made before the backend switch.
    expect(wrapper.text()).toContain('second local output');
    expect(wrapper.text()).not.toContain('first local output');
  }, 10000);

  test('offers only the runtimes the desktop actually has, and can switch back to the API backend', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The desktop build runs the machine's own toolchains, so the picker is built
    // from `bridge.runner.detect()` — python is available, go is not, and the API
    // list (javascript) does not apply at all. Binding `runner.runtimes` here was a
    // real defect: the picker read "no runtimes available" while the status bar
    // said ready, because the shell's `localRuntimes` prop was declared but never
    // used.
    await wrapper.get('.runtime-select .dropdown__trigger').trigger('click');
    const rows = wrapper.findAll('.runtime-select [role="option"]').map((row) => row.text());
    expect(rows.some((row) => row.includes('python'))).toBe(true);
    expect(rows.some((row) => row.includes('go'))).toBe(false);
    expect(rows.some((row) => row.includes('javascript'))).toBe(false);
    await wrapper.get('.runtime-select .dropdown__trigger').trigger('click');

    await chooseDropdown(wrapper, '[data-testid="ide-backend-select"]', 'api');
    await flushPromises();
    expect(wrapper.get('button[aria-label="Run source"]').attributes('disabled')).toBeUndefined();

    api.submitJob.mockResolvedValue({ jobId: 'job-1', status: 'JOB_STATUS_SUCCEEDED', stdout: 'api hello\n', stdoutEncoding: 'utf8' });
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();
    expect(api.submitJob).toHaveBeenCalledWith('python', 'print("disk")\n');
    expect(wrapper.text()).toContain('api hello');
  });

  test('saves dirty buffers, creates, and deletes workspace files', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    const view = editorViewOf(wrapper);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'print("changed")\n' } });
    await nextTick();
    // VS Code marks an unsaved buffer with the filled dot in the close slot and
    // names the state for assistive technology; the dirty marker is no longer a
    // glyph in the tab label.
    expect(wrapper.find('.ide-tab__dirty').exists()).toBe(true);
    expect(wrapper.get('.ide-tab__close').classes()).toContain('ide-tab__close--dirty');
    expect(wrapper.get('[data-action="ide-tab-main.py"]').attributes('aria-label')).toContain('Unsaved');

    await wrapper.get('[data-action="ide-save-file"]').trigger('click');
    await flushPromises();
    expect(bridge.workspace.write).toHaveBeenLastCalledWith('main.py', 'print("changed")\n');
    expect(wrapper.find('.ide-tab__dirty').exists()).toBe(false);
    expect(wrapper.get('[data-action="ide-tab-main.py"]').attributes('aria-label')).toBeUndefined();

    await wrapper.get('[data-action="ide-new-file"]').trigger('click');
    await wrapper.get('input[name="fileName"]').setValue('helper.py');
    await wrapper.get('[data-testid="ide-new-file-form"]').trigger('submit');
    await flushPromises();
    expect(bridge.workspace.create).toHaveBeenCalledTimes(1);
    expect(bridge.workspace.create.mock.calls[0][0]).toBe('helper.py');
    expect(wrapper.text()).toContain('helper.py');

    await wrapper.get('[data-path="helper.py"] .ide-tree__remove').trigger('click');
    await flushPromises();
    expect(bridge.workspace.remove).toHaveBeenCalledWith('helper.py');
  });

  test('searches the open folder from the activity bar and opens a chosen match', async () => {
    const bridge = stubBridge();
    const results = {
      query: 'disk', caseSensitive: false, truncated: false, fileCount: 1, matchCount: 1,
      files: [{ path: 'main.py', name: 'main.py', matches: [{ line: 1, text: 'print("disk")' }] }],
    };
    (bridge.workspace as unknown as { search: ReturnType<typeof vi.fn> }).search = vi.fn(async () => results);
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.get('[data-activity="search"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-search"]').exists()).toBe(true);

    await wrapper.get('[data-testid="workspace-search-input"]').setValue('disk');
    await wrapper.get('[data-testid="workspace-search-form"]').trigger('submit');
    await flushPromises();
    // The main-process search receives just the query and the case flag.
    expect(bridge.workspace.search).toHaveBeenCalledWith({ query: 'disk', caseSensitive: false });
    expect(wrapper.get('[data-match-path="main.py"]').text()).toContain('disk');

    await wrapper.get('[data-match-path="main.py"] [data-line="1"]').trigger('click');
    await flushPromises();
    expect(bridge.workspace.read).toHaveBeenCalledWith('main.py');

    // Clicking the case toggle asks for case-sensitive search and shows as pressed.
    await wrapper.get('[data-testid="workspace-search-case"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="workspace-search-case"]').attributes('aria-pressed')).toBe('true');
  });

  test('searches scratch files in the browser and respects case sensitivity', async () => {
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('[data-activity="search"]').trigger('click');
    const input = wrapper.get<HTMLInputElement>('[data-testid="workspace-search-input"]');
    expect(input.element.disabled).toBe(false);
    await input.setValue('HELLO');
    await wrapper.get('[data-testid="workspace-search-form"]').trigger('submit');
    await flushPromises();
    const result = wrapper.get('[data-match-path="main.py"] [data-line="2"]');
    expect(result.get('mark').text()).toBe('Hello');
    await result.trigger('click');
    await flushPromises();
    const state = editorViewOf(wrapper).state;
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('Hello');
    await wrapper.get('[data-testid="workspace-search-case"]').trigger('click');
    await wrapper.get('[data-testid="workspace-search-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.find('[data-testid="workspace-search-empty"]').exists()).toBe(true);
  });

  test('lists the SSH hosts and hands a chosen one to the terminal session', async () => {
    const bridge = stubBridge();
    const opened: Array<{ host: string; directory?: string }> = [];
    (bridge as unknown as { remote: Record<string, ReturnType<typeof vi.fn>> }).remote = {
      list: vi.fn(async () => ({
        available: true,
        configPath: 'C:\\Users\\me\\.ssh\\config',
        hosts: [{ alias: 'sandkasten', hostName: '192.168.50.11', user: 'root', port: '2222', directories: ['/root/sandkasten'] }],
      })),
      remember: vi.fn(async () => ({ available: true, configPath: '', hosts: [] })),
      forget: vi.fn(async () => ({ available: true, configPath: '', hosts: [] })),
      open: vi.fn(async (request: { host: string; directory?: string }) => {
        opened.push(request);
        return { host: request.host, command: `ssh ${request.host}`, directory: request.directory ?? '' };
      }),
    };
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    await wrapper.get('[data-activity="remote"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="remote-explorer"]').exists()).toBe(true);
    expect(wrapper.get('[data-host="sandkasten"]').text()).toContain('192.168.50.11');
    expect(wrapper.find('[data-directory="/root/sandkasten"]').exists()).toBe(true);

    // This bridge exposes no terminal, so the hand-off is a no-op rather than a
    // half-connection: the app never pretends a session exists.
    await wrapper.get('[data-open="sandkasten"]').trigger('click');
    await flushPromises();
    expect(opened).toEqual([]);
  });

  test('the browser has no desktop activity, command or shortcut for SSH or Git', async () => {
    const wrapper = mount(App);
    await flushPromises();
    for (const activity of ['remote', 'source-control']) {
      expect(wrapper.find(`[data-activity="${activity}"]`).exists()).toBe(false);
    }
    for (const key of ['M', 'G']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true }));
      await flushPromises();
      expect(wrapper.find('[data-testid="workspace-explorer"]').exists()).toBe(true);
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    expect(wrapper.find('[data-command="view.showRemote"]').exists()).toBe(false);
    expect(wrapper.find('[data-command="view.showSourceControl"]').exists()).toBe(false);
  });

  test('opens a folder from the File menu and replies to menu commands', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The Explorer header carries the reference's four resource actions, so
    // "Open folder" stays reachable from the File menu and the palette instead.
    expect(wrapper.find('[data-action="ide-open-folder"]').exists()).toBe(false);
    const openFolderFromMenu = bridge.onMenuCommand.mock.calls[0][0] as (command: string) => void;
    openFolderFromMenu('workspace.open');
    await flushPromises();
    expect(bridge.workspace.openFolder).toHaveBeenCalledTimes(1);

    const handler = bridge.onMenuCommand.mock.calls[0][0] as (command: string) => void;
    handler('view.togglePanel');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(false);
    handler('view.togglePanel');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(true);

    handler('file.new');
    await nextTick();
    expect(wrapper.find('[data-testid="ide-new-file-form"]').exists()).toBe(true);
  });

  test('runs the active file inside the WSL2 sandbox when the isolated backend is selected', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // Opening the list shows all three backends in their declared order.
    const options = await openDropdown(wrapper, '[data-testid="ide-backend-select"]');
    expect(options.map((row) => row.attributes('data-value'))).toEqual(['local', 'isolated', 'api']);
    await dropdownRow(options, 'isolated').trigger('click');
    await flushPromises();

    expect(wrapper.get('[data-testid="ide-status-bar"]').attributes('data-backend')).toBe('isolated');
    expect(wrapper.get('.ide-status__badge').text()).toBe('Isolated run');

    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();

    // The isolated backend still writes the buffer first, because the payload
    // reads the file from disk inside the distro.
    expect(bridge.workspace.write).toHaveBeenCalledWith('main.py', 'print("disk")\n');
    expect(bridge.isolated.detect).toHaveBeenCalled();
    expect(bridge.isolated.run).toHaveBeenCalledTimes(1);
    expect(bridge.runner.run).not.toHaveBeenCalled();
    const request = bridge.isolated.run.mock.calls[0][0] as { path: string; language: string; command: string; args: string[]; jobId: string };
    expect(request.path).toBe('main.py');
    expect(request.language).toBe('python');
    expect(request.command).toBe('python3');
    expect(request.args).toEqual(['{file}']);
    expect(request.jobId).toMatch(/^local-/);
    expect(wrapper.text()).toContain('isolated hello');
    expect(wrapper.get('[data-testid="ide-status-phase"]').text()).toBe('Succeeded');
    expect(api.submitJob).not.toHaveBeenCalled();
  });

  test('cancels an isolated run through the isolated bridge, not the local one', async () => {
    const bridge = stubBridge();
    let release: (() => void) | undefined;
    bridge.isolated.run.mockImplementation(async (request: { jobId: string; language: string }) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return {
        jobId: request.jobId,
        status: 'JOB_STATUS_CANCELED',
        language: request.language,
        stdout: '',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
      };
    });
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    await chooseDropdown(wrapper, '[data-testid="ide-backend-select"]', 'isolated');
    await flushPromises();
    await wrapper.get('button[aria-label="Run source"]').trigger('click');
    await flushPromises();

    await wrapper.get('button[aria-label="Stop run"]').trigger('click');
    await flushPromises();
    expect(bridge.isolated.stop).toHaveBeenCalledTimes(1);
    expect(bridge.runner.stop).not.toHaveBeenCalled();
    release?.();
    await flushPromises();
  });

  test('keeps the isolated backend unavailable when WSL2 cannot sandbox', async () => {
    const bridge = stubBridge({
      isolated: {
        detect: vi.fn(async () => ({ available: false, distro: '', pidIsolated: false, networkBlocked: false })),
        run: vi.fn(),
        stop: vi.fn(async () => false),
      } as unknown as DesktopBridge['isolated'],
    });
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    const rows = await openDropdown(wrapper, '[data-testid="ide-backend-select"]');
    const isolated = dropdownRow(rows, 'isolated');
    expect(isolated.attributes('aria-disabled')).toBe('true');
    expect(isolated.attributes('title')).toContain('WSL2');
  });

  test('keeps the browser build on the in-memory workspace and the API backend', async () => {
    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.get('[data-testid="ide-status-bar"]').attributes('data-backend')).toBe('api');
    expect(wrapper.find('[data-testid="ide-backend-select"]').exists()).toBe(false);
    expect(wrapper.find('[data-action="ide-open-folder"]').exists()).toBe(false);
    expect(wrapper.get('[data-path="main.py"]').text()).toContain('main.py');
  });

  test('drives the workbench from the status bar actions', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();

    // The problem counters bring the output panel back, the run counter switches
    // the sidebar to recent runs, and the guide item reopens the setup screen.
    await wrapper.get('[data-action="ide-panel-close"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(false);
    await wrapper.get('[data-action="ide-status-errors"]').trigger('click');
    await nextTick();
    expect(wrapper.find('.ide-panel').exists()).toBe(true);

    await wrapper.get('[data-action="ide-status-runs"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('.ide-sidebar__title').text()).toBe('Recent runs');

    await wrapper.get('[data-action="ide-status-settings"]').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-testid="settings-view"]').exists()).toBe(true);
  });

  test('walks the open tabs with Ctrl+Tab and wraps at the ends', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App);
    await flushPromises();
    await wrapper.get('[data-path="main.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();

    const activeTab = () => wrapper.get('.ide-tab--active').text();
    const last = activeTab();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    await flushPromises();
    const first = activeTab();
    expect(first).not.toBe(last);

    // Wrapping: pressing again from the last tab returns to the first.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true }));
    await flushPromises();
    expect(activeTab()).toBe(last);

    // Shift walks the other way.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    expect(activeTab()).toBe(first);
  });

  test('moves focus to the next tab after closing the active tab with Ctrl+W', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="ide-tab-main.py"]').trigger('click');
    await nextTick();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true }));
    await nextTick();

    const next = wrapper.get('[data-action="ide-tab-pkg/util.py"]');
    expect(next.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(next.element);
  });

  test('falls back to the previous tab when Ctrl+W closes the last tab', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true }));
    await nextTick();

    const previous = wrapper.get('[data-action="ide-tab-main.py"]');
    expect(previous.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(previous.element);
  });

  test('moves focus to main.py after closing the active second.py tab with its close button', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-action="ide-new-file"]').trigger('click');
    await wrapper.get('input[name="fileName"]').setValue('second.py');
    await wrapper.get('[data-testid="ide-new-file-form"]').trigger('submit');
    await flushPromises();

    const close = wrapper.get('[data-action="ide-close-second.py"]');
    (close.element as HTMLElement).focus();
    await close.trigger('click');
    await nextTick();

    const previous = wrapper.get('[data-action="ide-tab-main.py"]');
    expect(previous.attributes('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(previous.element);
  });

  test('moves focus from the final tab close button to the welcome region', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    const close = wrapper.get('[data-action="ide-close-main.py"]');
    (close.element as HTMLElement).focus();

    await close.trigger('click');
    await nextTick();

    expect(wrapper.find('[data-testid="editor-tabs"] .ide-tab').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-testid="editor-welcome"]').element);
  });

  test('keeps focus on the surviving tab after a bulk close', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-path="pkg/util.py"] .ide-tree__open').trigger('click');
    await flushPromises();

    await wrapper.get('[data-action="ide-tab-pkg/util.py"]').trigger('contextmenu', { clientX: 10, clientY: 10 });
    await nextTick();
    await wrapper.get('[data-action="context-menu-closeOthers"]').trigger('click');
    await nextTick();

    expect(wrapper.findAll('[data-testid="editor-tabs"] .ide-tab')).toHaveLength(1);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-pkg/util.py"]').element);
  });
});
