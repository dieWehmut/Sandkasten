import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, test } from 'vitest';
import DiscardChangesDialog from '../src/components/DiscardChangesDialog.vue';
import { createTranslator } from '../src/i18n/locale';

afterEach(() => { document.body.innerHTML = ''; });

describe('discard changes dialog keyboard access', () => {
  test('focuses cancellation, traps both Tab directions, and restores the opener', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const wrapper = mount(DiscardChangesDialog, {
      attachTo: document.body,
      props: { open: false, file: 'main.py', t: createTranslator('en') },
    });
    await wrapper.setProps({ open: true });
    await flushPromises();
    const dialog = wrapper.get('[data-testid="discard-dialog"]');
    const cancel = wrapper.get('[data-action="discard-cancel"]');
    const discard = wrapper.get('[data-action="discard-confirm"]');

    expect(dialog.attributes('role')).toBe('alertdialog');
    expect(dialog.attributes('aria-modal')).toBe('true');
    expect(dialog.attributes('aria-labelledby')).toBe('discard-title');
    expect(dialog.attributes('aria-describedby')).toBe('discard-body');
    expect(document.activeElement).toBe(cancel.element);
    await cancel.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(discard.element);
    await discard.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(cancel.element);
    await cancel.trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(discard.element);

    await discard.trigger('keydown', { key: 'Escape' });
    await wrapper.setProps({ open: false });
    await flushPromises();
    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(false);
    expect(document.activeElement).toBe(opener);
    wrapper.unmount();
  });
});
