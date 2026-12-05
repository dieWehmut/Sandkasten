import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, nextTick } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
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
  test('moves preferred focus after the control becomes enabled during opening', async () => {
    let afterEnter: (() => void) | undefined;
    const ControlledTransition = defineComponent({
      name: 'Transition',
      props: { name: String, onAfterEnter: Function },
      setup(props, { slots }) {
        afterEnter = () => (props.onAfterEnter as (() => void) | undefined)?.();
        return () => slots.default?.();
      },
    });
    const wrapper = mount(EdgeSheet, {
      attachTo: document.body,
      props: {
        open: true,
        side: 'left',
        title: 'Search',
        initialFocus: '#preferred-action',
      },
      slots: { default: '<input id="preferred-action" disabled />' },
      global: { stubs: { transition: ControlledTransition } },
    });
    mounted.push(wrapper);
    const preferred = wrapper.get('#preferred-action').element as HTMLInputElement;
    const close = wrapper.get('.edge-sheet__header button').element as HTMLButtonElement;

    // Activation sees the disabled slot and temporarily focuses the close
    // button. The enter transition then completes after the slot becomes ready.
    expect(document.activeElement).toBe(close);
    preferred.disabled = false;
    afterEnter?.();
    await nextTick();
    expect(document.activeElement).toBe(preferred);
  });

  test('keeps unhandled shell shortcuts inside the modal sheet', async () => {
    const wrapper = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();
    const dialog = wrapper.get('[role="dialog"]');
    const onWindowKeydown = vi.fn();
    window.addEventListener('keydown', onWindowKeydown);
    try {
      const shortcut = new KeyboardEvent('keydown', {
        key: 'w', ctrlKey: true, bubbles: true, cancelable: true,
      });
      dialog.element.dispatchEvent(shortcut);
      expect(onWindowKeydown).not.toHaveBeenCalled();
      expect(shortcut.defaultPrevented).toBe(false);
    } finally {
      window.removeEventListener('keydown', onWindowKeydown);
    }
  });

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

  test('restores the original opener after one sheet replaces another', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Open history';
    document.body.append(trigger);
    trigger.focus();

    const history = mountSheet({ open: true, side: 'left', title: 'Recent runs' });
    await nextTick();
    const inspector = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();

    // Opening the second sheet while the first is mounted mirrors the compact
    // command hand-off: the inspector initially sees the history sheet's close
    // button as its opener, then the history sheet is removed.
    await history.setProps({ open: false });
    await nextTick();
    const inspectorClose = inspector.get('.edge-sheet__header button');
    expect(document.activeElement).toBe(inspectorClose.element);

    await inspector.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(trigger);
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

describe('EdgeSheet focus order', () => {
  test('moves through each control, wraps both directions, and restores the opener', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const wrapper = mountSheet(
      { open: true, title: 'Keyboard test' },
      '<button data-testid="first">First</button><button data-testid="second">Second</button>',
    );
    await flushPromises();
    const first = wrapper.get('[data-testid="first"]');
    const second = wrapper.get('[data-testid="second"]');
    const close = wrapper.get('.edge-sheet__header button');
    expect(document.activeElement).toBe(close.element);

    await close.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(first.element);
    await first.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(second.element);
    await second.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(close.element);
    await close.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(first.element);
    await first.trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close.element);

    await close.trigger('keydown', { key: 'Escape' });
    await wrapper.setProps({ open: false });
    await flushPromises();
    expect(wrapper.find('[data-testid="edge-sheet-panel"]').exists()).toBe(false);
    expect(document.activeElement).toBe(opener);
    unmountSheet(wrapper);
    opener.remove();
  });
});

describe('EdgeSheet dismiss labels', () => {
  test('prefers explicit dismiss and close labels over the side defaults', async () => {
    const wrapper = mountSheet({
      open: true,
      side: 'left',
      title: 'Search',
      dismissLabel: 'Dismiss Search',
      closeLabel: 'Close Search',
    });
    await nextTick();

    expect(wrapper.get('.edge-sheet__backdrop').attributes('aria-label')).toBe('Dismiss Search');
    const close = wrapper.get('.edge-sheet__header button');
    expect(close.attributes('aria-label')).toBe('Close Search');
    expect(close.attributes('title')).toBe('Close Search');
  });

  test('falls back to the side-based labels when explicit labels are omitted', async () => {
    const left = mountSheet({ open: true, side: 'left', title: 'Recent runs' });
    await nextTick();
    expect(left.get('.edge-sheet__backdrop').attributes('aria-label')).toBe('Dismiss Recent runs');
    expect(left.get('.edge-sheet__header button').attributes('aria-label')).toBe('Close Recent runs');
    unmountSheet(left);

    const right = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();
    expect(right.get('.edge-sheet__backdrop').attributes('aria-label')).toBe('Dismiss Inspector');
    expect(right.get('.edge-sheet__header button').attributes('aria-label')).toBe('Close Inspector');
  });
});

describe('EdgeSheet body scroll lock', () => {
  test('restores the previous body overflow when a sheet unmounts', async () => {
    document.body.style.overflow = 'scroll';
    const wrapper = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();
    expect(document.body.style.overflow).toBe('hidden');

    unmountSheet(wrapper);
    expect(document.body.style.overflow).toBe('scroll');
  });

  test('keeps the body locked until every overlapping sheet is unmounted', async () => {
    document.body.style.overflow = 'auto';
    const first = mountSheet({ open: true, side: 'left', title: 'Recent runs' });
    const second = mountSheet({ open: true, side: 'right', title: 'Inspector' });
    await nextTick();
    expect(document.body.style.overflow).toBe('hidden');

    unmountSheet(first);
    expect(document.body.style.overflow).toBe('hidden');

    unmountSheet(second);
    expect(document.body.style.overflow).toBe('auto');
  });
});
