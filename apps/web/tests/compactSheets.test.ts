import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import type { DesktopBridge } from '../src/services/desktopBridge';

const api = vi.hoisted(() => ({ loadRuntimes: vi.fn(), submitJob: vi.fn(), pollJob: vi.fn() }));

vi.mock('../src/services/sandkastenApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/sandkastenApi')>(),
  loadRuntimes: api.loadRuntimes,
  submitJob: api.submitJob,
  pollJob: api.pollJob,
}));

type SheetName = 'history' | 'inspector' | 'search';
type TestWrapper = ReturnType<typeof mount>;
type MenuCommandHandler = (command: string) => void;

const sheetCommands: Record<SheetName, string> = {
  history: 'view.history',
  inspector: 'view.inspector',
  search: 'view.showSearch',
};

const sheetTitles: Record<SheetName, string> = {
  history: 'Recent runs',
  inspector: 'Inspector',
  search: 'Search',
};

interface MediaLayoutControl {
  setDesktop(desktop: boolean): void;
}

function installCompactMedia(): MediaLayoutControl {
  let desktopMatches = false;
  let mobileMatches = true;
  const desktopListeners = new Set<() => void>();
  const mobileListeners = new Set<() => void>();

  const mediaQuery = (matches: () => boolean, listeners: Set<() => void>): MediaQueryList => ({
    get matches() { return matches(); },
    media: '',
    onchange: null,
    addEventListener: vi.fn((_type: string, listener: () => void) => { listeners.add(listener); }),
    removeEventListener: vi.fn((_type: string, listener: () => void) => { listeners.delete(listener); }),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }) as unknown as MediaQueryList;

  vi.stubGlobal('matchMedia', vi.fn((query: string) => {
    if (query.includes('min-width: 1200px')) return mediaQuery(() => desktopMatches, desktopListeners);
    if (query.includes('max-width: 767px')) return mediaQuery(() => mobileMatches, mobileListeners);
    return mediaQuery(() => false, new Set());
  }));

  return {
    setDesktop(desktop: boolean): void {
      desktopMatches = desktop;
      mobileMatches = !desktop;
      for (const listener of [...desktopListeners, ...mobileListeners]) listener();
    },
  };
}

function installBridge(): {
  runCommand(command: string): void;
  read: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
} {
  let menuCommand: MenuCommandHandler | undefined;
  const files: Record<string, string> = {
    'main.py': 'print("disk")\n',
    'pkg/util.py': 'print("util")\n',
  };
  const read = vi.fn(async (path: string) => files[path] ?? '');
  const search = vi.fn(async () => ({
    query: 'disk',
    caseSensitive: false,
    truncated: false,
    fileCount: 1,
    matchCount: 1,
    files: [{ path: 'main.py', name: 'main.py', matches: [{ line: 1, text: 'print("disk")' }] }],
  }));
  const bridge = {
    platform: 'win32',
    versions: {},
    workspace: {
      openFolder: vi.fn(async () => ({ path: 'C:\\ws', name: 'ws' })),
      root: vi.fn(async () => ({ path: 'C:\\ws', name: 'ws' })),
      list: vi.fn(async () => [
        { path: 'pkg', name: 'pkg', type: 'directory' as const, children: [{ path: 'pkg/util.py', name: 'util.py', type: 'file' as const }] },
        { path: 'main.py', name: 'main.py', type: 'file' as const },
      ]),
      read,
      write: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      create: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      createFolder: vi.fn(async (path: string) => ({ path })),
      remove: vi.fn(async (path: string) => { delete files[path]; }),
      search,
      status: vi.fn(), stage: vi.fn(), commit: vi.fn(),
    },
    runner: { detect: vi.fn(async () => []), run: vi.fn(), stop: vi.fn() },
    onMenuCommand: vi.fn((handler: MenuCommandHandler) => { menuCommand = handler; }),
  };

  (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop =
    bridge as unknown as DesktopBridge;

  return {
    read,
    search,
    runCommand(command: string): void {
      if (!menuCommand) throw new Error('App did not register its menu command handler');
      menuCommand(command);
    },
  };
}

async function mountCompact(): Promise<{
  media: MediaLayoutControl;
  bridge: ReturnType<typeof installBridge>;
  wrapper: TestWrapper;
}> {
  const media = installCompactMedia();
  const bridge = installBridge();
  const wrapper = mount(App, { attachTo: document.body });
  await flushPromises();
  return { media, bridge, wrapper };
}

function expectOneSheet(wrapper: TestWrapper, expected: SheetName): void {
  const sheets = wrapper.findAll('[data-testid="edge-sheet-panel"]');
  expect(sheets).toHaveLength(1);
  expect(sheets[0].text()).toContain(sheetTitles[expected]);
}

async function openSheet(
  harness: Awaited<ReturnType<typeof mountCompact>>,
  sheet: SheetName,
): Promise<void> {
  harness.bridge.runCommand(sheetCommands[sheet]);
  await flushPromises();
  expectOneSheet(harness.wrapper, sheet);
}

describe('compact edge sheets', () => {
  enableAutoUnmount(afterEach);

  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    api.loadRuntimes.mockReset().mockResolvedValue([]);
    api.submitJob.mockReset();
    api.pollJob.mockReset();
    delete (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop;
  });

  afterEach(() => {
    delete (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop;
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  test.each([
    ['history', 'inspector'],
    ['inspector', 'history'],
    ['history', 'search'],
    ['search', 'history'],
    ['inspector', 'search'],
    ['search', 'inspector'],
  ] as const)('replaces the %s sheet when %s opens', async (first, second) => {
    const harness = await mountCompact();

    await openSheet(harness, first);
    await openSheet(harness, second);
  });

  test.each([
    { target: 'history', other: 'inspector', action: 'settings-show-history' },
    { target: 'history', other: 'search', action: 'settings-show-history' },
    { target: 'inspector', other: 'history', action: 'settings-show-inspector' },
    { target: 'inspector', other: 'search', action: 'settings-show-inspector' },
  ] as const)('the settings $action entry replaces an open $other sheet', async ({ target, other, action }) => {
    const harness = await mountCompact();
    await openSheet(harness, other);

    await harness.wrapper.get('[data-action="open-settings"]').trigger('click');
    await flushPromises();
    await harness.wrapper.get('[data-action="settings-section-workbench"]').trigger('click');
    await flushPromises();
    await harness.wrapper.get(`[data-action="${action}"]`).trigger('click');
    await flushPromises();

    expect(harness.wrapper.find('[data-testid="settings-view"]').exists()).toBe(false);
    expectOneSheet(harness.wrapper, target);
  });

  test('restores focus to the stable opener after switching sheets and closing the replacement', async () => {
    const harness = await mountCompact();
    const opener = harness.wrapper.get('[data-action="quick-open"]');
    (opener.element as HTMLElement).focus();

    await openSheet(harness, 'history');
    await openSheet(harness, 'inspector');
    await harness.wrapper.get('[data-testid="edge-sheet-panel"] .edge-sheet__header button').trigger('click');
    await flushPromises();

    expect(harness.wrapper.findAll('[data-testid="edge-sheet-panel"]')).toHaveLength(0);
    expect(document.activeElement).toBe(opener.element);
  });

  test('leaves desktop mode with the search sheet closed on the way back to compact', async () => {
    const harness = await mountCompact();
    await openSheet(harness, 'search');

    harness.media.setDesktop(true);
    await flushPromises();
    expect(harness.wrapper.findAll('[data-testid="edge-sheet-panel"]')).toHaveLength(0);

    harness.media.setDesktop(false);
    await flushPromises();
    expect(harness.wrapper.findAll('[data-testid="edge-sheet-panel"]')).toHaveLength(0);
  });

  test('opens a selected search result and closes the search sheet', async () => {
    const harness = await mountCompact();
    await openSheet(harness, 'search');

    await harness.wrapper.get('[data-testid="workspace-search-input"]').setValue('disk');
    await harness.wrapper.get('[data-testid="workspace-search-form"]').trigger('submit');
    await flushPromises();
    expect(harness.bridge.search).toHaveBeenCalledWith({ query: 'disk', caseSensitive: false });

    await harness.wrapper.get('[data-match-path="main.py"] [data-line="1"]').trigger('click');
    await flushPromises();

    expect(harness.bridge.read).toHaveBeenCalledWith('main.py');
    expect(harness.wrapper.findAll('[data-testid="edge-sheet-panel"]')).toHaveLength(0);
    expect(harness.wrapper.find('[data-testid="source-editor"]').exists()).toBe(true);
  });
});
