import { mount } from '@vue/test-utils';
import { describe, expect, test } from 'vitest';
import RuntimeModeNotice from '../src/components/RuntimeModeNotice.vue';
import { createTranslator } from '../src/i18n/locale';

describe('RuntimeModeNotice', () => {
  test('explains the English editor-only contract and exposes endpoint configuration', async () => {
    const wrapper = mount(RuntimeModeNotice, {
      props: { offline: true, t: createTranslator('en') },
    });
    expect(wrapper.get('[data-testid="runtime-mode-notice"]').attributes('role')).toBe('status');
    expect(wrapper.text()).toContain('Editor-only static mode');
    expect(wrapper.text()).toContain('Edit and preview code in this browser.');
    expect(wrapper.text()).toContain('desktop app or a configured API backend');

    await wrapper.get('[data-action="configure-api-endpoint"]').trigger('click');
    expect(wrapper.emitted('configure')).toHaveLength(1);
  });

  test('shows the complete Chinese offline capability message', () => {
    const wrapper = mount(RuntimeModeNotice, {
      props: { offline: true, t: createTranslator('zh-CN') },
    });
    expect(wrapper.text()).toContain('静态编辑模式');
    expect(wrapper.text()).toContain('可在此浏览器中编辑和预览代码');
    expect(wrapper.text()).toContain('运行代码需要桌面应用或已配置的 API 后端');
  });

  test('stays out of API-backed workbenches', () => {
    const wrapper = mount(RuntimeModeNotice, { props: { offline: false } });
    expect(wrapper.find('[data-testid="runtime-mode-notice"]').exists()).toBe(false);
  });
});
