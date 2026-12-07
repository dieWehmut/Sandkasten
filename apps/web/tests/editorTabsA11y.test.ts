import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import EditorTabs from '../src/components/ide/EditorTabs.vue';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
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

const originalWidth = window.innerWidth;

function stubMatchMedia(): typeof window.matchMedia {
  return ((query: string) => ({
    matches: query === '(min-width: 1200px)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

const files = [
  { path: 'a.py', name: 'a.py', dirty: false },
  { path: 'b.py', name: 'b.py', dirty: false },
  { path: 'c.py', name: 'c.py', dirty: false },
];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
  localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({
    files: Object.fromEntries(files.map((file) => [file.path, `print("${file.name}")\n`])),
    folders: [],
  }));
  api.loadRuntimes.mockReset().mockResolvedValue([]);
  api.submitJob.mockReset();
  api.pollJob.mockReset();
  vi.stubGlobal('matchMedia', stubMatchMedia());
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
  document.body.innerHTML = '';
});

describe('editor tab keyboard semantics', () => {
  test('identifies the editor panel controlled by the tabs', () => {
    const wrapper = mount(EditorTabs, {
      props: { files, activePath: 'b.py', panelId: 'editor-panel' },
    });
    const tab = wrapper.get('[role="tab"]');
    expect(tab.attributes('aria-controls')).toBe('editor-panel');
    wrapper.unmount();
  });

  test('associates the rendered panel with the active tab', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    const tab = wrapper.get('[data-testid="editor-tabs"] [role="tab"]');
    const panel = wrapper.get(`#${tab.attributes('aria-controls')}`);
    expect(panel.attributes('role')).toBe('tabpanel');
    expect(panel.attributes('aria-labelledby')).toBe(tab.attributes('id'));
    expect(panel.attributes('tabindex')).toBe('0');
    wrapper.unmount();
  });

  test('keeps one roving tab stop and moves focus and selection with horizontal navigation', async () => {
    const wrapper = mount(EditorTabs, {
      props: { files, activePath: 'b.py' },
      attachTo: document.body,
    });

    const states = () => wrapper.findAll('[role="tab"]').map((tab) => ({
      path: tab.attributes('data-action')?.replace('ide-tab-', ''),
      selected: tab.attributes('aria-selected'),
      tabindex: tab.attributes('tabindex'),
    }));
    expect(states()).toEqual([
      { path: 'a.py', selected: 'false', tabindex: '-1' },
      { path: 'b.py', selected: 'true', tabindex: '0' },
      { path: 'c.py', selected: 'false', tabindex: '-1' },
    ]);

    const press = async (path: string, key: string) => {
      await wrapper.get(`[data-action="ide-tab-${path}"]`).trigger('keydown', { key });
      await nextTick();
    };

    await press('b.py', 'ArrowRight');
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['c.py']);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-c.py"]').element);

    await wrapper.setProps({ activePath: 'c.py' });
    await press('c.py', 'Home');
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['a.py']);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-a.py"]').element);

    await wrapper.setProps({ activePath: 'a.py' });
    await press('a.py', 'End');
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['c.py']);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-c.py"]').element);

    await press('c.py', 'ArrowRight');
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['a.py']);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-a.py"]').element);

    await press('a.py', 'ArrowLeft');
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['c.py']);
    expect(document.activeElement).toBe(wrapper.get('[data-action="ide-tab-c.py"]').element);

    wrapper.unmount();
  });

  test('the full app activates and focuses the destination tab for every navigation key', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-path="b.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    await wrapper.get('[data-path="c.py"] .ide-tree__open').trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="ide-tab-a.py"]').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('[data-testid="editor-tabs"] [role="tab"]')).toHaveLength(3);
    (wrapper.get('[data-action="ide-tab-a.py"]').element as HTMLElement).focus();

    const activeState = () => wrapper.findAll('[data-testid="editor-tabs"] [role="tab"]').map((tab) => ({
      path: tab.attributes('data-action')?.replace('ide-tab-', ''),
      selected: tab.attributes('aria-selected'),
      tabindex: tab.attributes('tabindex'),
    }));
    const expectActive = (path: string) => {
      expect(activeState()).toEqual(files.map((file) => ({
        path: file.path,
        selected: file.path === path ? 'true' : 'false',
        tabindex: file.path === path ? '0' : '-1',
      })));
      expect(document.activeElement).toBe(wrapper.get(`[data-action="ide-tab-${path}"]`).element);
    };

    expectActive('a.py');
    await wrapper.get('[data-action="ide-tab-a.py"]').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expectActive('b.py');

    await wrapper.get('[data-action="ide-tab-b.py"]').trigger('keydown', { key: 'End' });
    await flushPromises();
    expectActive('c.py');

    await wrapper.get('[data-action="ide-tab-c.py"]').trigger('keydown', { key: 'Home' });
    await flushPromises();
    expectActive('a.py');

    await wrapper.get('[data-action="ide-tab-a.py"]').trigger('keydown', { key: 'ArrowLeft' });
    await flushPromises();
    expectActive('c.py');

    await wrapper.get('[data-action="ide-tab-c.py"]').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expectActive('a.py');

    wrapper.unmount();
  });
});
