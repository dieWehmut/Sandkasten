import { mount } from '@vue/test-utils';
import { ref } from 'vue';
import { describe, expect, test } from 'vitest';
import SettingsView from '../src/components/SettingsView.vue';
import { useAppearance } from '../src/composables/useAppearance';
import { createTranslator, type Translator } from '../src/i18n/locale';
import { DEFAULT_COLOR_SCHEME } from '../src/theme/colorScheme';
import type { Theme } from '../src/composables/useTheme';

function baseProps(locale: 'en' | 'zh-CN' = 'en') {
  return {
    preference: 'system' as const,
    theme: 'light' as const,
    colors: { accent: '#f077af', background: '#ffffff', foreground: '#1a1c1f' },
    colorScheme: DEFAULT_COLOR_SCHEME,
    locale,
    t: createTranslator(locale),
    connectionState: 'connected' as const,
    apiEndpoint: '',
  };
}

function expectResetButton(
  wrapper: ReturnType<typeof mount>,
  id: string,
  label: string,
  t: Translator,
) {
  const button = wrapper.get(`[data-reset-setting="${id}"]`);
  expect(button.attributes('type')).toBe('button');
  expect(button.attributes('title')).toBe(t('settings.resetSetting'));
  expect(button.attributes('aria-label')).toBe(`${t('settings.resetSetting')}: ${label}`);
  expect(button.get('svg').attributes('aria-hidden')).toBe('true');
  return button;
}

describe('per-setting reset controls', () => {
  test('removes only the requested appearance override and persists the remaining overrides', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    };
    const theme = ref<Theme>('light');
    const scheme = ref(DEFAULT_COLOR_SCHEME);
    const appearance = useAppearance(theme, scheme, { storage });
    try {
      appearance.setColor('accent', '#123456');
      appearance.setColor('background', '#abcdef');
      appearance.setColor('foreground', '#234567');

      expect(appearance.resetColor('accent')).toBe(true);
      expect(appearance.customized.value).toEqual({ accent: false, background: true, foreground: true });
      expect(JSON.parse(values.get('sandkasten-appearance') ?? '{}')).toEqual({ light: { background: '#abcdef', foreground: '#234567' }, dark: {} });

      expect(appearance.resetColor('invalid' as never)).toBe(false);
      expect(appearance.customized.value).toEqual({ accent: false, background: true, foreground: true });
      appearance.resetColors();
    } finally {
      appearance.dispose();
    }
  });

  test('advertises localized reset actions only for modified settings and emits each default', async () => {
    const chinese = createTranslator('zh-CN');
    const wrapper = mount(SettingsView, {
      props: {
        ...baseProps('zh-CN'),
        t: chinese,
        preference: 'dark' as const,
        colorScheme: 'green' as const,
        customized: { accent: true, background: true, foreground: false },
      },
    });

    const themeReset = expectResetButton(wrapper, 'workbench.colorTheme', '主题', chinese);
    const schemeReset = expectResetButton(wrapper, 'workbench.colorScheme', '配色方案', chinese);
    const accentReset = expectResetButton(wrapper, 'workbench.colorCustomizations.accent', '强调色', chinese);
    const backgroundReset = expectResetButton(wrapper, 'workbench.colorCustomizations.background', '背景', chinese);
    expect(wrapper.find('[data-reset-setting="workbench.colorCustomizations.foreground"]').exists()).toBe(false);

    await themeReset.trigger('click');
    await schemeReset.trigger('click');
    await accentReset.trigger('click');
    await backgroundReset.trigger('click');

    await wrapper.get('[data-section="general"]').trigger('click');
    const languageReset = expectResetButton(wrapper, 'workbench.language', '语言', chinese);
    await languageReset.trigger('click');

    expect(wrapper.emitted('changeTheme')).toEqual([['system']]);
    expect(wrapper.emitted('changeColorScheme')).toEqual([[DEFAULT_COLOR_SCHEME]]);
    expect(wrapper.emitted('resetColor')).toEqual([['accent'], ['background']]);
    expect(wrapper.emitted('changeLocale')).toEqual([['en']]);
    expect(wrapper.emitted('changeColor')).toBeUndefined();

    const english = createTranslator('en');
    await wrapper.setProps({ t: english });
    expect(wrapper.get('[data-reset-setting="workbench.language"]').attributes('aria-label')).toBe('Reset setting: Language');

    await wrapper.get('[data-section="appearance"]').trigger('click');
    expect(wrapper.get('[data-reset-setting="workbench.colorTheme"]').attributes('aria-label')).toBe('Reset setting: Theme');
    expect(wrapper.get('[data-reset-setting="workbench.colorCustomizations.accent"]').attributes('aria-label')).toBe('Reset setting: Accent color');
    expect(wrapper.get('[data-reset-setting="workbench.colorCustomizations.background"]').attributes('aria-label')).toBe('Reset setting: Background');

    wrapper.unmount();
  });

  test('does not expose reset controls when the appearance settings are already at defaults', () => {
    const wrapper = mount(SettingsView, {
      props: { ...baseProps(), customized: { accent: false, background: false, foreground: false } },
    });
    expect(wrapper.findAll('[data-reset-setting]')).toHaveLength(0);
    wrapper.unmount();
  });
});
