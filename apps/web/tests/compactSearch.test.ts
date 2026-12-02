import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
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

function mediaQuery(matches: boolean): MediaQueryList {
  return {
    matches,
    media: '',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
}

const files: Record<string, string> = {
  'main.py': 'print("disk")\n',
  'pkg/util.py': 'print("util")\n',
};

function stubBridge(): DesktopBridge & { workspace: Record<string, ReturnType<typeof vi.fn>> } {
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
      read: vi.fn(async (path: string) => files[path] ?? ''),
      write: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      create: vi.fn(async (path: string, content: string) => { files[path] = content; }),
      createFolder: vi.fn(async (path: string) => ({ path })),
      remove: vi.fn(async (path: string) => { delete files[path]; }),
      search: vi.fn(async () => ({
        query: 'disk', caseSensitive: false, truncated: false, fileCount: 1, matchCount: 1,
        files: [{ path: 'main.py', name: 'main.py', matches: [{ line: 1, text: 'print("disk")' }] }],
      })),
      status: vi.fn(), stage: vi.fn(), commit: vi.fn(),
    },
    runner: { detect: vi.fn(async () => []), run: vi.fn(), stop: vi.fn() },
    onMenuCommand: vi.fn(),
  };
  return bridge as unknown as DesktopBridge & { workspace: Record<string, ReturnType<typeof vi.fn>> };
}

function installBridge(bridge: DesktopBridge): void {
  (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop = bridge;
}

function compact(): void {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
}

async function openCommands(wrapper: ReturnType<typeof mount>): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
  await flushPromises();
  expect(wrapper.find('[role="combobox"]').exists()).toBe(true);
}

describe('workspace search in the compact layouts', () => {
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

  test('opens the search sheet from the palette command', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    compact();
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The compact shell has no activity bar and no sidebar, so this surface did
    // not exist: the command was gated off and the shortcut wrote an activity
    // the compact template never reads.
    expect(wrapper.find('[data-testid="ide-activity-bar"]').exists()).toBe(false);

    await openCommands(wrapper);
    expect(wrapper.find('[data-command="view.showSearch"]').exists()).toBe(true);
    await wrapper.get('[data-command="view.showSearch"]').trigger('click');
    await flushPromises();

    const sheet = wrapper.get('[data-testid="edge-sheet-panel"]');
    expect(sheet.text()).toContain('Search');
    // This left-edge sheet must announce its own controls rather than borrow the
    // history drawer's labels, which share the same edge.
    expect(wrapper.get('.edge-sheet__backdrop').attributes('aria-label')).toBe('Dismiss Search');
    expect(sheet.get('.edge-sheet__header button').attributes('aria-label')).toBe('Close Search');
    expect(sheet.find('[data-testid="workspace-search"]').exists()).toBe(true);
    // The compact surface has to be usable, so it is not rendered as the
    // desktop-only placeholder.
    expect(sheet.find('[data-testid="workspace-search-unavailable"]').exists()).toBe(false);
    const input = sheet.get<HTMLInputElement>('[data-testid="workspace-search-input"]');
    expect(input.element.disabled).toBe(false);
    expect(document.activeElement).toBe(input.element);
  });

  test('opens the same sheet from Ctrl+Shift+F', async () => {
    installBridge(stubBridge());
    compact();
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, cancelable: true }));
    await flushPromises();

    const sheet = wrapper.get('[data-testid="edge-sheet-panel"]');
    const input = sheet.get<HTMLInputElement>('[data-testid="workspace-search-input"]');
    expect(sheet.find('[data-testid="workspace-search"]').exists()).toBe(true);
    expect(document.activeElement).toBe(input.element);

    await input.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('[data-testid="edge-sheet-panel"]').exists()).toBe(false);
  });

  test('submits through the bridge and opens a chosen match, closing the sheet', async () => {
    const bridge = stubBridge();
    installBridge(bridge);
    compact();
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, cancelable: true }));
    await flushPromises();

    await wrapper.get('[data-testid="workspace-search-input"]').setValue('disk');
    await wrapper.get('[data-testid="workspace-search-form"]').trigger('submit');
    await flushPromises();
    expect(bridge.workspace.search).toHaveBeenCalledWith({ query: 'disk', caseSensitive: false });
    expect(wrapper.get('[data-match-path="main.py"]').text()).toContain('disk');

    await wrapper.get('[data-match-path="main.py"] [data-line="1"]').trigger('click');
    await flushPromises();

    // The sheet covers the workbench, so it has to get out of the way for the
    // file the click opened.
    expect(bridge.workspace.read).toHaveBeenCalledWith('main.py');
    expect(wrapper.find('[data-testid="edge-sheet-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="source-editor"]').exists()).toBe(true);
  });

  test('keeps one sheet open at a time', async () => {
    installBridge(stubBridge());
    compact();
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', ctrlKey: true, shiftKey: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.get('[data-testid="edge-sheet-panel"]').text()).toContain('Search');

    await openCommands(wrapper);
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(false);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="edge-sheet-panel"]').element.dispatchEvent(escape);
    await flushPromises();

    await openCommands(wrapper);
    await wrapper.get('[data-command="view.history"]').trigger('click');
    await flushPromises();

    expect(wrapper.findAll('[data-testid="edge-sheet-panel"]')).toHaveLength(1);
    expect(wrapper.get('[data-testid="edge-sheet-panel"]').text()).toContain('Recent runs');
  });

  test('still renders search in the desktop sidebar', async () => {
    installBridge(stubBridge());
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The desktop shell keeps its own path: the search view lives in the
    // sidebar, and no sheet is involved.
    await wrapper.get('[data-activity="search"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="edge-sheet-panel"]').exists()).toBe(false);
    expect(wrapper.find('.ide-sidebar [data-testid="workspace-search"]').exists()).toBe(true);
  });
});
