import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import SourceEditor from '../src/components/SourceEditor.vue';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import { ariaKeyshortcuts, isMacPlatform, SETTINGS_SEARCH_SHORTCUTS } from '../src/state/keyboardShortcuts';

vi.mock('../src/services/sandkastenApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/sandkastenApi')>(),
  loadRuntimes: async () => [],
}));
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
});

// The workbench reads two breakpoints. jsdom has no layout, so the stub answers
// them from `innerWidth` and stands in for the rest of MediaQueryList.
function stubMatchMedia(): typeof window.matchMedia {
  return ((query: string) => ({
    matches: query === '(min-width: 1200px)'
      ? window.innerWidth >= 1200
      : query === '(max-width: 767px)' ? window.innerWidth <= 767 : false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

test.each([1440, 390])('settings preserves the editor instance and applies persistent theme changes at width %i', async (width) => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    const editor = wrapper.getComponent(SourceEditor);
    editor.vm.$emit('update:modelValue', 'print("unsaved settings test")');
    await flushPromises();
    // `wrapper.vm` is a fresh proxy on every read, so identity has to be read
    // from the component instance the proxy delegates to.
    const editorInstance = editor.vm.$;
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    expect(wrapper.get('[data-testid="settings-view"]').isVisible()).toBe(true);
    expect(wrapper.getComponent(SourceEditor).isVisible()).toBe(false);
    // The settings page opens inside the editor group, so the workbench — and with
    // it the activity bar and side bar — stays on screen beside it.
    expect(wrapper.get('[data-testid="workbench-shell"]').isVisible()).toBe(true);
    await wrapper.get('[data-theme-choice="dark"]').trigger('click');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('sandkasten-theme')).toBe('dark');
    await wrapper.get('[data-color="background"]').setValue('#222233');
    expect(document.documentElement.style.getPropertyValue('--surface')).toBe('#222233');
    await wrapper.get('[data-action="settings-back"]').trigger('click');
    expect(wrapper.getComponent(SourceEditor).vm.$).toBe(editorInstance);
    expect(editorInstance.isMounted).toBe(true);
    expect(wrapper.getComponent(SourceEditor).props('modelValue')).toBe('print("unsaved settings test")');
    expect(wrapper.get('[data-testid="workbench-shell"]').isVisible()).toBe(true);
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await wrapper.get('[data-section="workbench"]').trigger('click');
    await wrapper.get('[data-action="settings-show-history"]').trigger('click');
    expect(wrapper.find('[data-testid="settings-view"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="workbench-shell"]').isVisible()).toBe(true);
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
    document.documentElement.removeAttribute('style');
  }
});

test.each([1440, 390])('persistent editor settings reach the mounted source editor at width %i', async (width) => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    const instance = wrapper.getComponent(SourceEditor).vm.$;
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await wrapper.get('[data-section="editor"]').trigger('click');
    await wrapper.get('[data-setting="editor.fontSize"]').setValue('20');
    await wrapper.get('[data-setting="editor.wordWrap"]').setValue(true);
    await wrapper.get('[data-setting="editor.minimap.enabled"]').setValue(false);
    expect(wrapper.getComponent(SourceEditor).props('options')).toMatchObject({ fontSize: 20, wordWrap: true, minimap: false });
    expect(wrapper.getComponent(SourceEditor).vm.$).toBe(instance);
    expect(JSON.parse(localStorage.getItem('sandkasten-user-settings-v1') ?? '{}')).toMatchObject({ editor: { fontSize: 20, wordWrap: true, minimap: false } });
    await wrapper.get('[data-action="settings-back"]').trigger('click');
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});

test('workbench visibility preferences change the actual layout and survive reopening', async () => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  let wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await wrapper.get('[data-section="workbench"]').trigger('click');
    await wrapper.get('[data-setting="workbench.sideBar.visible"]').setValue(false);
    await wrapper.get('[data-setting="workbench.panel.visible"]').setValue(false);
    await wrapper.get('[data-action="settings-back"]').trigger('click');
    expect(wrapper.find('.ide-sidebar').exists()).toBe(false);
    expect(wrapper.find('.ide-panel').exists()).toBe(false);
    wrapper.unmount();
    wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find('.ide-sidebar').exists()).toBe(false);
    expect(wrapper.find('.ide-panel').exists()).toBe(false);
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});

test('settings search shortcuts focus the filter outside editable fields', async () => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await flushPromises();

    const search = wrapper.get('input[type="search"]');
    const editable = wrapper.get('[data-color="accent"]');
    const primaryModifier = isMacPlatform() ? { metaKey: true } : { ctrlKey: true };
    expect(search.attributes('aria-keyshortcuts')).toBe(ariaKeyshortcuts(SETTINGS_SEARCH_SHORTCUTS));
    expect(wrapper.get('[data-testid="settings-search-shortcuts"]').findAll('kbd').map((keycap) => keycap.text()))
      .toEqual([isMacPlatform() ? '⌘F' : 'Ctrl+F', '/']);

    (editable.element as HTMLInputElement).focus();
    for (const init of [
      { key: '/' },
      { key: 'F', ...primaryModifier },
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      editable.element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(editable.element);
    }

    for (const init of [
      { key: '/' },
      { key: 'F', ...primaryModifier },
    ]) {
      const event = new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      await flushPromises();
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(search.element);
    }
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});

test('per-setting reset returns focus to the same setting control', async () => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await wrapper.get('[data-section="editor"]').trigger('click');
    const setting = wrapper.get('[data-setting="editor.fontSize"]');
    await setting.setValue('20');
    await flushPromises();

    const reset = wrapper.get('[data-reset-setting="editor.fontSize"]');
    (reset.element as HTMLElement).focus();
    await reset.trigger('click');
    await flushPromises();

    expect((setting.element as HTMLInputElement).value).toBe('14');
    expect(document.activeElement).toBe(setting.element);
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});

test.each([1440, 1024, 390])('escape clears settings search, then closes and restores focus at width %i', async (width) => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    const opener = wrapper.get('[data-action="open-settings"]');
    (opener.element as HTMLElement).focus();
    await opener.trigger('click');
    await flushPromises();

    const search = wrapper.get('input[type="search"]');
    await search.setValue('save');
    const clear = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    search.element.dispatchEvent(clear);
    await flushPromises();
    expect(clear.defaultPrevented).toBe(true);
    expect((search.element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('[data-testid="settings-view"]').exists()).toBe(true);
    expect(document.activeElement).toBe(search.element);

    const close = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    search.element.dispatchEvent(close);
    await flushPromises();
    expect(close.defaultPrevented).toBe(true);
    expect(wrapper.find('[data-testid="settings-view"]').exists()).toBe(false);
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(wrapper.get('[data-action="open-settings"]').element);
    });
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});

test.each([1440, 1024, 390])('Reset colors keeps keyboard focus local at width %i', async (width) => {
  const previousWidth = window.innerWidth;
  const previousMatchMedia = window.matchMedia;
  window.matchMedia = stubMatchMedia();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  const wrapper = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    await wrapper.get('[data-action="open-settings"]').trigger('click');
    await flushPromises();

    const reset = wrapper.get('[data-action="reset-colors"]');
    (reset.element as HTMLButtonElement).focus();
    await reset.trigger('click');
    await flushPromises();

    await vi.waitFor(() => expect(document.activeElement).toBe(reset.element));
  } finally {
    wrapper.unmount();
    window.matchMedia = previousMatchMedia;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
  }
});
