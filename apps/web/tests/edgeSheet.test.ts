import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, describe, expect, test } from 'vitest';
import EdgeSheet from '../src/components/EdgeSheet.vue';

type MountedSheet = { unmount(): void };

const mounted: MountedSheet[] = [];

function mountSheet(
  props: {
    open: boolean;
    side?: 'left' | 'right';
    title: string;
    dismissLabel?: string;
    closeLabel?: string;
  },
  slot = '<button id="first-action">First</button><button id="last-action">Last</button>',
) {
  const wrapper = mount(EdgeSheet, {
    attachTo: document.body,
    props,
    slots: { default: slot },
  });
  mounted.push(wrapper);
  return wrapper;
}

function unmountSheet(wrapper: MountedSheet): void {
  const index = mounted.indexOf(wrapper);
  if (index !== -1) mounted.splice(index, 1);
  wrapper.unmount();
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.style.overflow = '';
  document.body.innerHTML = '';
});

describe('EdgeSheet dialog semantics', () => {
  test('exposes a modal dialog named by its rendered heading and emits close on Escape', async () => {
    const wrapper = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();

    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes('aria-modal')).toBe('true');

    const labelledBy = dialog.attributes('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const heading = wrapper.get(`#${labelledBy}`);
    expect(heading.element.tagName).toBe('H2');
    expect(heading.text()).toBe('Inspector');
    expect(dialog.element.contains(heading.element)).toBe(true);

    await dialog.trigger('keydown', { key: 'Escape' });
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});

describe('EdgeSheet focus containment', () => {
  test('cycles Tab inside the sheet and wraps at both ends', async () => {
    const wrapper = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();

    const dialog = wrapper.get('[role="dialog"]');
    const close = wrapper.get('.edge-sheet__header button');
    const last = wrapper.get<HTMLButtonElement>('#last-action');

    expect(document.activeElement).toBe(close.element);

    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last.element);
    expect(dialog.element.contains(document.activeElement)).toBe(true);

    await dialog.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(close.element);
    expect(dialog.element.contains(document.activeElement)).toBe(true);

    last.element.focus();
    await dialog.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(close.element);
  });

  test('keeps the backdrop button out of the tab order', async () => {
    const wrapper = mountSheet({ open: true, side: 'left', title: 'Recent runs' });
    await nextTick();

    const backdrop = wrapper.get<HTMLButtonElement>('.edge-sheet__backdrop');
    expect(backdrop.attributes('tabindex')).toBe('-1');
    expect(backdrop.element.tabIndex).toBe(-1);

    const dialog = wrapper.get('[role="dialog"]');
    const last = wrapper.get<HTMLButtonElement>('#last-action');
    last.element.focus();
    await dialog.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).not.toBe(backdrop.element);
    expect(dialog.element.contains(document.activeElement)).toBe(true);
  });
});
