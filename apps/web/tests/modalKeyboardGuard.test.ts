import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import SourceEditor from '../src/components/SourceEditor.vue';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';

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

function installLayout(compact = false): void {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(
    query === '(min-width: 1200px)' ? !compact
      : query === '(max-width: 767px)' ? compact
        : false,
  )));
}

function press(key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, cancelable: true, ...options });
  window.dispatchEvent(event);
  return event;
}

async function openShortcutReference(): Promise<void> {
  press('k', { ctrlKey: true });
  press('s', { ctrlKey: true });
  await flushPromises();
}

async function openSearchSheet(): Promise<void> {
  press('F', { ctrlKey: true, shiftKey: true });
  await flushPromises();
}

function modalCount(wrapper: ReturnType<typeof mount>): number {
  return wrapper.findAll('[aria-modal="true"]').length;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
  installLayout();
  api.loadRuntimes.mockReset().mockResolvedValue([]);
  api.submitJob.mockReset();
  api.pollJob.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('App modal keyboard guard', () => {
  test('blocks shell shortcuts on the setup surface', async () => {
    window.localStorage.clear();
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    press('P', { ctrlKey: true, shiftKey: true });
    await flushPromises();

    expect(wrapper.find('[data-testid="setup-welcome"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(false);
  });

  test('blocks commands behind the API endpoint dialog and keeps Escape local', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="settings-section-connection"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="open-api-endpoint"]').trigger('click');
    await flushPromises();

    expect(wrapper.find('[data-testid="api-endpoint-dialog"]').exists()).toBe(true);
    press('k', { ctrlKey: true });
    press('s', { ctrlKey: true });
    await flushPromises();
    expect(wrapper.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);
    expect(modalCount(wrapper)).toBe(1);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="api-endpoint-dialog"]').element.dispatchEvent(escape);
    await flushPromises();
    expect(escape.defaultPrevented).toBe(true);
    expect(wrapper.find('[data-testid="api-endpoint-dialog"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="settings-view"]').exists()).toBe(true);
  });

  test('blocks commands behind discard and preserves its Escape action', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    const editor = wrapper.getComponent(SourceEditor);
    editor.vm.$emit('update:modelValue', 'print("dirty")\n');
    await flushPromises();
    press('w', { ctrlKey: true });
    await flushPromises();

    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(true);
    await openShortcutReference();
    expect(wrapper.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);
    expect(modalCount(wrapper)).toBe(1);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="discard-dialog"]').element.dispatchEvent(escape);
    await flushPromises();
    expect(escape.defaultPrevented).toBe(true);
    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(false);
  });

  test('shortcut reference owns the keyboard, closes itself, and releases the guard', async () => {
    installLayout(true);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await openShortcutReference();

    expect(wrapper.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(true);
    await openSearchSheet();
    expect(wrapper.find('[data-testid="workspace-search"]').exists()).toBe(false);
    expect(modalCount(wrapper)).toBe(1);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="keyboard-shortcuts"]').element.closest('[role="dialog"]')?.dispatchEvent(escape);
    await flushPromises();
    expect(wrapper.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);

    press('P', { ctrlKey: true, shiftKey: true });
    await flushPromises();
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(true);
  });

  test('compact search cannot be stacked with the shortcut reference', async () => {
    installLayout(true);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    await openSearchSheet();

    expect(wrapper.find('[data-testid="workspace-search"]').exists()).toBe(true);
    await openShortcutReference();
    expect(wrapper.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);
    expect(modalCount(wrapper)).toBe(1);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="edge-sheet-panel"]').element.dispatchEvent(escape);
    await flushPromises();
    expect(wrapper.find('[data-testid="edge-sheet-panel"]').exists()).toBe(false);
  });

  test('command palette prevents a second modal and keeps Escape local', async () => {
    installLayout(true);
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    press('P', { ctrlKey: true, shiftKey: true });
    await flushPromises();
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(true);

    await openSearchSheet();
    expect(wrapper.find('[data-testid="workspace-search"]').exists()).toBe(false);
    expect(modalCount(wrapper)).toBe(1);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[data-testid="command-palette"]').element.dispatchEvent(escape);
    await flushPromises();
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(false);
  });
});
