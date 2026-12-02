import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import AppHeader from '../src/components/AppHeader.vue';
import IdeActivityBar from '../src/components/ide/IdeActivityBar.vue';
import {
  ACTIVITY_SHORTCUTS,
  activityAriaKeyshortcuts,
  activityFromKeyboardEvent,
  ariaKeyshortcuts,
  KEYBOARD_SHORTCUTS,
  matchesAnyShortcut,
  matchesShortcut,
  SETTINGS_SEARCH_SHORTCUTS,
  shortcutLabel,
  type KeyboardShortcutId,
} from '../src/state/keyboardShortcuts';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import type { DesktopBridge } from '../src/services/desktopBridge';
import { WORKSPACE_STORAGE_KEY } from '../src/services/workspaceStore';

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

const primaryByPlatform = {
  win32: 'Control',
  linux: 'Control',
  darwin: 'Meta',
} as const;
const acceleratorByPlatform = {
  win32: 'Ctrl+Shift+P',
  linux: 'Ctrl+Shift+P',
  darwin: '⌘⇧P',
} as const;

function desktopBridgeFor(platform: string): DesktopBridge {
  return {
    platform,
    versions: { electron: '38.0.0' },
    workspace: {
      openFolder: vi.fn(async () => ({ path: '/workspace', name: 'workspace' })),
      root: vi.fn(async () => ({ path: '/workspace', name: 'workspace' })),
      list: vi.fn(async () => []),
      read: vi.fn(async () => ''),
      write: vi.fn(async () => {}),
      create: vi.fn(async () => {}),
      createFolder: vi.fn(async (path: string) => ({ path })),
      remove: vi.fn(async () => {}),
      search: vi.fn(async ({ query, caseSensitive = false }) => ({
        query, caseSensitive, files: [], fileCount: 0, matchCount: 0, truncated: false,
      })),
      status: vi.fn(async () => ({
        isRepository: false, branch: '', changes: [], stagedCount: 0, history: [],
      })),
      stage: vi.fn(async () => ({
        isRepository: false, branch: '', changes: [], stagedCount: 0, history: [],
      })),
      commit: vi.fn(async () => ({
        isRepository: false, branch: '', changes: [], stagedCount: 0, history: [],
      })),
    },
    runner: {
      detect: vi.fn(async () => []),
      run: vi.fn(),
      stop: vi.fn(async () => true),
    },
    onMenuCommand: vi.fn(),
  };
}

describe('platform-aware shortcut metadata and keyboard handling', () => {
  test.each(['win32', 'linux', 'darwin'] as const)('uses the primary modifier for %s', (platform) => {
    const isMac = platform === 'darwin';
    const primary = primaryByPlatform[platform];
    expect(ariaKeyshortcuts(['commandCenter'], platform)).toBe(`${primary}+Shift+P`);
    expect(ariaKeyshortcuts(['quickOpen', 'filePalette'], platform)).toBe(`${primary}+P ${primary}+E`);
    expect(shortcutLabel('commandCenter', platform)).toBe(acceleratorByPlatform[platform]);
    expect(matchesShortcut(new KeyboardEvent('keydown', {
      key: 'P', shiftKey: true, ctrlKey: !isMac, metaKey: isMac,
    }), 'commandCenter', platform)).toBe(true);
    expect(matchesShortcut(new KeyboardEvent('keydown', {
      key: 'P', shiftKey: true, ctrlKey: isMac, metaKey: !isMac,
    }), 'commandCenter', platform)).toBe(false);
  });

  test.each(['win32', 'linux', 'darwin'] as const)('keeps settings search modifiers platform-specific on %s', (platform) => {
    const isMac = platform === 'darwin';
    const primary = primaryByPlatform[platform];
    const primaryEvent = new KeyboardEvent('keydown', {
      key: 'F', ctrlKey: !isMac, metaKey: isMac,
    });

    expect(matchesAnyShortcut(primaryEvent, SETTINGS_SEARCH_SHORTCUTS, platform)).toBe(true);
    expect(matchesAnyShortcut(new KeyboardEvent('keydown', { key: '/' }), SETTINGS_SEARCH_SHORTCUTS, platform)).toBe(true);
    expect(ariaKeyshortcuts(SETTINGS_SEARCH_SHORTCUTS, platform)).toBe(`${primary}+F /`);
    expect(shortcutLabel('focusSettingsSearch', platform)).toBe(isMac ? '⌘F' : 'Ctrl+F');
    expect(shortcutLabel('focusSettingsSearchSlash', platform)).toBe('/');

    for (const init of [
      { key: 'F', ctrlKey: isMac, metaKey: !isMac },
      { key: 'F', ctrlKey: true, metaKey: true },
      { key: 'F', ctrlKey: !isMac, metaKey: isMac, altKey: true },
      { key: 'F', ctrlKey: !isMac, metaKey: isMac, shiftKey: true },
      { key: '/', ctrlKey: true },
      { key: '/', metaKey: true },
    ]) {
      expect(matchesAnyShortcut(new KeyboardEvent('keydown', init), SETTINGS_SEARCH_SHORTCUTS, platform)).toBe(false);
    }
  });

  test.each(['win32', 'linux', 'darwin'] as const)('advertises and handles every activity on %s', (platform) => {
    const isMac = platform === 'darwin';
    const primary = primaryByPlatform[platform];
    const wrapper = mount(IdeActivityBar, {
      props: { active: 'explorer', sidebarVisible: true, platform },
    });

    for (const [activity, shortcut] of Object.entries(ACTIVITY_SHORTCUTS)) {
      const binding = KEYBOARD_SHORTCUTS[shortcut as KeyboardShortcutId];
      const aria = `${primary}+Shift+${binding.key.toUpperCase()}`;
      expect(activityAriaKeyshortcuts(activity as keyof typeof ACTIVITY_SHORTCUTS, platform)).toBe(aria);
      expect(wrapper.get(`[data-activity="${activity}"]`).attributes('aria-keyshortcuts')).toBe(aria);

      const event = new KeyboardEvent('keydown', {
        key: binding.key,
        shiftKey: true,
        ctrlKey: !isMac,
        metaKey: isMac,
        cancelable: true,
      });
      expect(activityFromKeyboardEvent(event, platform)).toBe(activity);
      expect(matchesShortcut(event, shortcut as KeyboardShortcutId, platform)).toBe(true);
    }

    wrapper.unmount();
  });

  test('rejects unrelated modifiers for a declared activity shortcut', () => {
    expect(activityFromKeyboardEvent(new KeyboardEvent('keydown', {
      key: 'U', shiftKey: true, ctrlKey: true, altKey: true,
    }), 'win32')).toBeUndefined();
    expect(activityFromKeyboardEvent(new KeyboardEvent('keydown', {
      key: 'U', shiftKey: true, metaKey: true,
    }), 'win32')).toBeUndefined();
  });
});

describe('AppHeader shortcut metadata', () => {
  test.each(['win32', 'darwin'] as const)('declares the real palette shortcuts on %s', (platform) => {
    const primary = primaryByPlatform[platform];
    const wrapper = mount(AppHeader, { props: { platform } });
    const quickOpen = wrapper.get('[data-action="quick-open"]');
    expect(quickOpen.attributes('aria-keyshortcuts')).toBe(
      `${primary}+Shift+P ${primary}+P ${primary}+E`,
    );
    expect(quickOpen.attributes('title')).toContain(acceleratorByPlatform[platform]);
    wrapper.unmount();
  });
});

describe('App shortcut integration', () => {
  beforeEach(() => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ files: { 'main.py': 'print(1)' } }));
    api.loadRuntimes.mockReset().mockResolvedValue([]);
    api.submitJob.mockReset();
    api.pollJob.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop;
    window.localStorage.clear();
    document.body.innerHTML = '';
  });

  test.each(['win32', 'darwin'] as const)('dispatches command and activity shortcuts on %s', async (platform) => {
    const isMac = platform === 'darwin';
    const primary = primaryByPlatform[platform];
    const bridge = desktopBridgeFor(platform);
    (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop = bridge;
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    expect(wrapper.get('[data-action="quick-open"]').attributes('aria-keyshortcuts')).toContain(`${primary}+Shift+P`);
    for (const [activity, key] of [['runs', 'U'], ['context', 'I']] as const) {
      expect(wrapper.get(`[data-activity="${activity}"]`).attributes('aria-keyshortcuts')).toBe(`${primary}+Shift+${key}`);
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key, shiftKey: true, ctrlKey: !isMac, metaKey: isMac, cancelable: true,
      }));
      await flushPromises();
      expect(wrapper.get(`[data-activity="${activity}"]`).attributes('aria-pressed')).toBe('true');
    }

    window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'P', shiftKey: true, ctrlKey: !isMac, metaKey: isMac, cancelable: true,
    }));
    await flushPromises();
    expect((wrapper.get('[data-testid="command-palette"] input').element as HTMLInputElement).value).toBe('>');

    wrapper.unmount();
  });

  test.each(['win32', 'darwin'] as const)('handles settings search navigation only with platform shortcuts on %s', async (platform) => {
    const isMac = platform === 'darwin';
    const primary = primaryByPlatform[platform];
    (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop = desktopBridgeFor(platform);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    try {
      await wrapper.get('[data-action="open-settings"]').trigger('click');
      await flushPromises();
      const search = wrapper.get('[data-testid="settings-view"] input[type="search"]');
      const editable = wrapper.get('[data-color="accent"]');
      const hint = wrapper.get('[data-testid="settings-search-shortcuts"]');

      expect(search.attributes('aria-keyshortcuts')).toBe(`${primary}+F /`);
      expect(hint.findAll('kbd').map((keycap) => keycap.text())).toEqual([isMac ? '⌘F' : 'Ctrl+F', '/']);

      (editable.element as HTMLInputElement).focus();
      expect(document.activeElement).toBe(editable.element);
      for (const init of [
        { key: 'F', ctrlKey: !isMac, metaKey: isMac },
        { key: '/' },
      ]) {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        editable.element.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        expect(document.activeElement).toBe(editable.element);
      }

      for (const init of [
        { key: 'F', ctrlKey: !isMac, metaKey: isMac },
        { key: '/' },
      ]) {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
        await flushPromises();
        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(search.element);
      }

      for (const init of [
        { key: 'F', ctrlKey: isMac, metaKey: !isMac },
        { key: 'F', ctrlKey: true, metaKey: true },
      ]) {
        const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
    } finally {
      wrapper.unmount();
    }
  });

  test('lists every enabled palette command and opens and closes from the keyboard', async () => {
    const app = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
      await flushPromises();

      const paletteEntries = new Map(app.findAll('.command-palette__item[data-kind="command"]').map((row) => {
        const id = row.attributes('data-command');
        if (!id) throw new Error('command row has no id');
        const accelerator = row.find('kbd');
        return [id, {
          label: row.get('.command-palette__label').text(),
          accelerator: accelerator.exists() ? accelerator.text() : '',
        }] as const;
      }));
      expect(paletteEntries.size).toBeGreaterThan(0);
      expect(app.get('[data-command="help.keyboardShortcuts"] kbd').text()).toBe('Ctrl+K Ctrl+S');

      await app.get('[data-testid="command-palette"]').trigger('keydown', { key: 'Escape' });
      await flushPromises();

      const firstChordKey = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true });
      const secondChordKey = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
      window.dispatchEvent(firstChordKey);
      window.dispatchEvent(secondChordKey);
      await flushPromises();

      expect(firstChordKey.defaultPrevented).toBe(true);
      expect(secondChordKey.defaultPrevented).toBe(true);
      expect(app.find('.edge-sheet--wide').exists()).toBe(true);
      expect(app.findAll('[data-shortcut-area] h3').map((heading) => heading.text()))
        .toEqual(['View', 'File', 'Run', 'Terminal', 'Help']);

      const referenceEntries = new Map(app.findAll('.keyboard-shortcuts__command').map((row) => {
        const id = row.attributes('data-command-id');
        if (!id) throw new Error('shortcut row has no id');
        const accelerator = row.find('kbd');
        return [id, {
          label: row.attributes('data-label') ?? '',
          accelerator: accelerator.exists() ? accelerator.text() : '',
        }] as const;
      }));
      const sorted = (entries: typeof paletteEntries) => [...entries].sort(([left], [right]) => left.localeCompare(right));
      expect(referenceEntries.size).toBe(paletteEntries.size);
      expect(sorted(referenceEntries)).toEqual(sorted(paletteEntries));
      expect(app.get('[data-command-id="help.github"]').find('kbd').exists()).toBe(false);

      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      app.get('[data-testid="edge-sheet-panel"]').element.dispatchEvent(escape);
      await flushPromises();
      expect(escape.defaultPrevented).toBe(true);
      expect(app.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);
    } finally {
      app.unmount();
    }
  }, 30_000);
});
