import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, test, vi } from 'vitest';
import { DEFAULT_COLOR_SCHEME } from '../src/theme/colorScheme';
import SettingsView from '../src/components/SettingsView.vue';
import { createTranslator } from '../src/i18n/locale';
import { normalizeUserSettings } from '../src/state/editorSettings';

const props = { preference: 'system' as const, theme: 'light' as const, colors: { accent: '#f077af', background: '#ffffff', foreground: '#1a1c1f' }, colorScheme: DEFAULT_COLOR_SCHEME, locale: 'en' as const, t: createTranslator('en'), connectionState: 'connected' as const, apiEndpoint: '' };

describe('settings view', () => {
  test('has one settings heading and one search field', () => {
    const wrapper = mount(SettingsView, { props });
    expect(wrapper.findAll('input[type="search"]')).toHaveLength(1);
    expect(wrapper.findAll('h1')).toHaveLength(1);
  });
  test('chooses a theme, edits validated colors and resets the active theme', async () => {
    const wrapper = mount(SettingsView, { props, attachTo: document.body });
    await wrapper.get('[data-theme-choice="dark"]').trigger('click');
    expect(wrapper.emitted('changeTheme')).toEqual([['dark']]);
    await wrapper.get('[data-color="background"]').setValue('#faf0ff');
    expect(wrapper.emitted('changeColor')).toEqual([['background', '#faf0ff']]);
    await wrapper.get('[data-color="background"]').setValue('invalid');
    expect(wrapper.emitted('changeColor')).toHaveLength(1);
    expect(wrapper.get('[data-color="background"]').attributes('aria-invalid')).toBe('true');
    const resetColors = wrapper.get('[data-action="reset-colors"]');
    (resetColors.element as HTMLElement).focus();
    await resetColors.trigger('click');
    await flushPromises();
    expect(wrapper.emitted('resetColors')).toHaveLength(1);
    expect(document.activeElement).toBe(resetColors.element);
  });

  test('moves focus to the system theme control when the theme reset disappears', async () => {
    const wrapper = mount(SettingsView, {
      props: { ...props, preference: 'dark', theme: 'dark' },
      attachTo: document.body,
    });
    const reset = wrapper.get('[data-reset-setting="workbench.colorTheme"]');
    (reset.element as HTMLElement).focus();
    await reset.trigger('click');
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-theme-choice="system"]').element);
  });

  test('moves focus to English when the language reset disappears', async () => {
    const wrapper = mount(SettingsView, {
      props: { ...props, locale: 'zh-CN', t: createTranslator('zh-CN') },
      attachTo: document.body,
    });
    await wrapper.get('[data-section="general"]').trigger('click');
    const reset = wrapper.get('[data-reset-setting="workbench.language"]');
    (reset.element as HTMLElement).focus();
    await reset.trigger('click');
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-locale="en"]').element);
  });

  test('reveals a focused section in the compact horizontal rail', async () => {
    const wrapper = mount(SettingsView, { props, attachTo: document.body });
    const section = wrapper.get('[data-section="files"]');
    const scrollIntoView = vi.fn();
    Object.defineProperty(section.element, 'scrollIntoView', { configurable: true, value: scrollIntoView });

    (section.element as HTMLElement).focus();

    expect(document.activeElement).toBe(section.element);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'center' });
  });

  test('search matches translated control labels and reveals the containing real section', async () => {
    const wrapper = mount(SettingsView, { props });
    await wrapper.get('input[type="search"]').setValue('API');
    expect(wrapper.find('[data-section="appearance"]').exists()).toBe(false);
    expect(wrapper.find('[data-section="connection"]').exists()).toBe(true);
    await wrapper.get('[data-action="open-api-endpoint"]').trigger('click');
    expect(wrapper.emitted('openApiEndpoint')).toHaveLength(1);
    await wrapper.get('input[type="search"]').setValue('missing setting');
    expect(wrapper.get('[role="status"]').text()).toContain('No settings');
    await wrapper.get('input[type="search"]').setValue('');
    await wrapper.get('[data-section="general"]').trigger('click');
    await wrapper.get('[data-locale="zh-CN"]').trigger('click');
    expect(wrapper.emitted('changeLocale')).toEqual([['zh-CN']]);
    await wrapper.get('[data-action="settings-back"]').trigger('click');
    expect(wrapper.emitted('back')).toHaveLength(1);
  });

  test('search matches setting IDs, raw values, translated choices and controls', async () => {
    const wrapper = mount(SettingsView, {
      props: {
        ...props,
        userSettings: normalizeUserSettings({
          editor: { fontSize: 20, wordWrap: false, renderWhitespace: 'all' },
          files: { autoSave: 'afterDelay', autoSaveDelay: 250 },
        }),
      },
    });
    const search = wrapper.get('input[type="search"]');

    await search.setValue('EDITOR.FONTSIZE');
    expect(wrapper.find('[data-setting-row="editor.fontSize"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="files"]').exists()).toBe(false);

    await search.setValue('font size 20');
    expect(wrapper.find('[data-setting-row="editor.fontSize"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="files"]').exists()).toBe(false);

    await search.setValue('afterDelay');
    expect(wrapper.find('[data-setting-row="files.autoSave"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="editor"]').exists()).toBe(false);
    expect(wrapper.get('[data-search-value="files.autoSave"]').text()).toContain('Current value');
    expect(wrapper.get('[data-search-value="files.autoSave"] mark').text()).toBe('afterDelay');

    await search.setValue('false');
    expect(wrapper.find('[data-setting-row="editor.wordWrap"]').exists()).toBe(true);
    expect(wrapper.find('[data-setting-row="editor.fontSize"]').exists()).toBe(false);
    expect(wrapper.get('[data-search-value="editor.wordWrap"] mark').text()).toBe('false');

    await search.setValue('all');
    expect(wrapper.find('[data-setting-row="editor.renderWhitespace"]').exists()).toBe(true);

    await search.setValue('blue');
    expect(wrapper.find('[data-testid="settings-color-scheme"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="files"]').exists()).toBe(false);

    await search.setValue('#f077af');
    expect(wrapper.find('[data-color="accent"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="editor"]').exists()).toBe(false);
  });

  test('search matches a configured API endpoint and localized setting values', async () => {
    const wrapper = mount(SettingsView, { props: { ...props, apiEndpoint: 'https://run.example.test' } });
    const search = wrapper.get('input[type="search"]');
    await search.setValue('run.example.test');
    expect(wrapper.find('[data-action="open-api-endpoint"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="appearance"]').exists()).toBe(false);

    await wrapper.setProps({ userSettings: normalizeUserSettings({ files: { autoSave: 'onFocusChange' } }) });
    await wrapper.setProps({ locale: 'zh-CN', t: createTranslator('zh-CN') });
    await search.setValue('失去焦点');
    expect(wrapper.find('[data-setting-row="files.autoSave"]').exists()).toBe(true);
    expect(wrapper.find('[data-section="appearance"]').exists()).toBe(false);
    expect(wrapper.get('[data-search-value="files.autoSave"]').text()).toContain('当前值');
    expect(wrapper.get('[data-search-value="files.autoSave"] mark').text()).toBe('失去焦点');
  });

  test('clear search is keyboard reachable, labelled and restores focus to the input', async () => {
    const wrapper = mount(SettingsView, { props, attachTo: document.body });
    try {
      const search = wrapper.get('input[type="search"]');
      expect(wrapper.find('[data-action="settings-search-clear"]').exists()).toBe(false);
      await search.setValue('minimap');

      const clear = wrapper.get('[data-action="settings-search-clear"]');
      expect(clear.attributes('type')).toBe('button');
      expect(clear.attributes('aria-label')).toBe('Clear settings search');
      expect(clear.attributes('title')).toBe('Clear settings search');
      expect(clear.find('svg').attributes('aria-hidden')).toBe('true');
      expect(clear.find('svg').element.hasAttribute('focusable')).toBe(false);

      (clear.element as HTMLElement).focus();
      await clear.trigger('click');
      expect((search.element as HTMLInputElement).value).toBe('');
      expect(document.activeElement).toBe(search.element);
      expect(wrapper.find('[data-action="settings-search-clear"]').exists()).toBe(false);
      expect(wrapper.find('[data-section="appearance"]').exists()).toBe(true);

      await wrapper.setProps({ locale: 'zh-CN', t: createTranslator('zh-CN') });
      await search.setValue('@modified');
      expect(wrapper.get('[data-action="settings-search-clear"]').attributes('aria-label')).toBe('清空设置搜索');
    } finally {
      wrapper.unmount();
    }
  });
  test('marks the settings the user changed from their default', async () => {
    const plain = mount(SettingsView, { props });
    // Nothing is overridden yet, so no row carries the modified marker.
    expect(plain.findAll('.settings-row--modified')).toHaveLength(0);

    const changed = mount(SettingsView, {
      props: { ...props, colorScheme: 'green', customized: { accent: true, background: false, foreground: false } },
    });
    // The overridden accent row and the non-default colour scheme row carry it.
    const marked = changed.findAll('.settings-row--modified');
    expect(marked).toHaveLength(2);
    expect(marked[0].text()).toContain(props.t('header.colorScheme'));
    expect(marked[1].text()).toContain(props.t('settings.accent'));
  });

  test('shows the live connection state that the title row no longer carries', async () => {
    const connected = mount(SettingsView, { props });
    await connected.get('[data-section="connection"]').trigger('click');
    expect(connected.get('.settings-connection').attributes('data-state')).toBe('connected');
    expect(connected.get('.settings-connection').text()).toBe(props.t('connection.connected'));

    const unavailable = mount(SettingsView, { props: { ...props, connectionState: 'unavailable' } });
    await unavailable.get('[data-section="connection"]').trigger('click');
    expect(unavailable.get('.settings-connection').attributes('data-state')).toBe('unavailable');
    expect(unavailable.get('.settings-connection').text()).toBe(props.t('connection.unavailable'));
  });
});

test('search renders only the matching setting rows across groups and supports modified filtering', async () => {
  const { normalizeUserSettings } = await import('../src/state/editorSettings');
  const settings = normalizeUserSettings({ editor: { fontSize: 20, wordWrap: true }, files: { autoSave: 'afterDelay' } });
  const wrapper = mount(SettingsView, { props: { ...props, userSettings: settings } });
  await wrapper.get('input[type="search"]').setValue('save');
  expect(wrapper.find('[data-setting="files.autoSave"]').exists()).toBe(true);
  expect(wrapper.find('[data-setting="files.autoSaveDelay"]').exists()).toBe(true);
  expect(wrapper.find('[data-setting="editor.fontSize"]').exists()).toBe(false);
  await wrapper.get('input[type="search"]').setValue('@modified');
  expect(wrapper.findAll('[data-setting-row]').map((row) => row.attributes('data-setting-row'))).toEqual(['editor.fontSize', 'editor.wordWrap', 'files.autoSave']);
  await wrapper.get('input[type="search"]').setValue('editor.fontSize');
  expect(wrapper.findAll('[data-setting-row]')).toHaveLength(1);
  expect(wrapper.get('[data-setting-row]').text()).toContain('Font Size');
  await wrapper.get('input[type="search"]').setValue('@modified 20');
  expect(wrapper.findAll('[data-setting-row]').map((row) => row.attributes('data-setting-row'))).toEqual(['editor.fontSize']);
  wrapper.unmount();
});

test('numeric settings reject unusable input and changed settings can be reset individually', async () => {
  const { normalizeUserSettings } = await import('../src/state/editorSettings');
  const wrapper = mount(SettingsView, { props: { ...props, userSettings: normalizeUserSettings({ editor: { fontSize: 20 } }) }, attachTo: document.body });
  await wrapper.get('[data-section="editor"]').trigger('click');
  await wrapper.get('[data-setting="editor.fontSize"]').setValue('0');
  expect(wrapper.emitted('changeEditorSetting')).toBeUndefined();
  expect(wrapper.get('[data-setting="editor.fontSize"]').attributes('aria-invalid')).toBe('true');
  await wrapper.get('[data-setting="editor.fontSize"]').setValue('18');
  expect(wrapper.emitted('changeEditorSetting')).toEqual([['fontSize', 18]]);
  const setting = wrapper.get('[data-setting="editor.fontSize"]');
  const reset = wrapper.get('[data-reset-setting="editor.fontSize"]');
  (reset.element as HTMLElement).focus();
  await reset.trigger('click');
  await flushPromises();
  expect(wrapper.emitted('changeEditorSetting')).toEqual([['fontSize', 18], ['fontSize', 14]]);
  expect(document.activeElement).toBe(setting.element);
  await wrapper.get('[data-setting="editor.quickSuggestions"]').setValue(false);
  expect(wrapper.emitted('changeEditorSetting')?.at(-1)).toEqual(['quickSuggestions', false]);
  wrapper.unmount();
});
