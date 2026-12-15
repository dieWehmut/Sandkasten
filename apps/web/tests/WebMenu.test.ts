import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { shallowRef } from 'vue';
import WebMenu from '../src/components/WebMenu.vue';
import { createTranslator } from '../src/i18n/locale';
import { EDITOR_MENU } from '../src/editor/editorMenu';

function render(compact = false) {
  const save = vi.fn();
  const execute = vi.fn();
  const wrapper = mount(WebMenu, {
    props: { t: createTranslator('en'), compact, editing: true, commands: [
      { id: 'file.save', label: 'Save', area: 'file', execute: save, accelerator: 'Ctrl+S' },
      { id: 'file.closeTab', label: 'Close Editor', area: 'file', execute: vi.fn(), enabled: false },
    ] },
    global: { provide: { [EDITOR_MENU]: shallowRef({
      entries: () => [{ kind: 'item', id: 'find', label: 'Find' }], execute,
    }) } },
    attachTo: document.body,
  });
  return { wrapper, save, execute };
}

afterEach(() => { document.body.innerHTML = ''; });

test('the browser menu follows keyboard focus and dispatches to the active editor', async () => {
  const { wrapper, execute } = render();
  try {
    const file = wrapper.get('[data-web-menu="file"]');
    await file.trigger('keydown', { key: 'ArrowDown' });
    await flushPromises();
    expect(wrapper.get('[role="menu"]').attributes('aria-label')).toBe('File');
    expect(wrapper.get('[data-action="context-menu-file.closeTab"]').attributes('disabled')).toBeDefined();
    await wrapper.get('[role="menu"]').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(wrapper.get('[role="menu"]').attributes('aria-label')).toBe('Edit');
    await wrapper.get('[role="menu"]').trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(execute).toHaveBeenCalledWith('find');
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-web-menu="edit"]').element);
  } finally { wrapper.unmount(); }
});

test('compact menu provides a touch route to save and to the full command list', async () => {
  const { wrapper, save } = render(true);
  try {
    const open = wrapper.get('[data-web-menu="label"]');
    await open.trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="context-menu-file.save"]').trigger('click');
    expect(save).toHaveBeenCalledOnce();
    await open.trigger('click');
    await flushPromises();
    await wrapper.get('[data-action="context-menu-palette.commands"]').trigger('click');
    expect(wrapper.emitted('commands')).toHaveLength(1);
  } finally { wrapper.unmount(); }
});
