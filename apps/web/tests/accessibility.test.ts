import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import EdgeSheet from '../src/components/EdgeSheet.vue';
import SetupWelcome from '../src/components/SetupWelcome.vue';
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

beforeEach(() => {
  window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
  api.loadRuntimes.mockReset().mockResolvedValue([]);
  api.submitJob.mockReset();
  api.pollJob.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('Setup welcome focus management', () => {
  test('traps setup focus and stops shell shortcuts at its keyboard boundary', async () => {
    const wrapper = mount(SetupWelcome, {
      attachTo: document.body,
      props: { t: (key: string) => key },
    });
    await flushPromises();
    const welcome = wrapper.get('[data-testid="setup-welcome"]');
    const dismiss = wrapper.get('[data-testid="setup-dismiss"]');
    expect(welcome.attributes('role')).toBe('dialog');
    expect(welcome.attributes('aria-modal')).toBe('true');
    expect(welcome.attributes('aria-labelledby')).toBe('setup-title');
    (dismiss.element as HTMLElement).focus();
    await dismiss.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(welcome.get('button').element);
    await welcome.get('button').trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(dismiss.element);
    const onWindowKeydown = vi.fn();
    window.addEventListener('keydown', onWindowKeydown);
    await dismiss.trigger('keydown', { key: 'P', ctrlKey: true, shiftKey: true });
    expect(onWindowKeydown).not.toHaveBeenCalled();
    window.removeEventListener('keydown', onWindowKeydown);
    expect(wrapper.emitted('dismiss')).toBeUndefined();
    wrapper.unmount();
  });

  test('focuses the setup title on a first visit without an opening control', async () => {
    window.localStorage.clear();
    const wrapper = mount(App, { attachTo: document.body });
    await nextTick();

    const title = wrapper.get('[data-testid="setup-title"]');
    expect(title.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(title.element);

    wrapper.unmount();
  });

  test('focuses the setup title when reopened and hands focus to the search control after dismissal', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The reduced title row has no setup button, so the guide opens from the
    // command palette the way a keyboard user would reach it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    await wrapper.get('[data-command="view.toggleSetup"]').trigger('click');
    await nextTick();

    const title = wrapper.get('[data-testid="setup-title"]');
    expect(title.attributes('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(title.element);
    expect(wrapper.find('[data-testid="app-header"]').exists()).toBe(false);

    const dismiss = wrapper.get('[data-testid="setup-dismiss"]');
    (dismiss.element as HTMLElement).focus();
    await dismiss.trigger('click');
    await nextTick();

    // Dismissal rebuilds the title row; focus lands on the search control it
    // now owns instead of being dropped on a detached button.
    const search = wrapper.get('[data-action="quick-open"]');
    expect(search.element.isConnected).toBe(true);
    expect(document.activeElement).toBe(search.element);

    wrapper.unmount();
  });

});

describe('EdgeSheet', () => {
  test('traps focus, closes with Escape, and restores the opening control', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'Open history';
    document.body.append(trigger);
    trigger.focus();

    const wrapper = mount(EdgeSheet, {
      attachTo: document.body,
      props: { open: true, side: 'left', title: 'Recent runs' },
      slots: { default: '<button id="first-action">First</button><button id="last-action">Last</button>' },
    });
    await nextTick();

    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes('aria-modal')).toBe('true');
    expect(dialog.attributes('aria-labelledby')).toBeTruthy();
    expect(wrapper.get(`#${dialog.attributes('aria-labelledby')}`).text()).toBe('Recent runs');
    expect(document.activeElement).toBe(wrapper.get('button[aria-label="Close Recent runs"]').element);

    await dialog.trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(wrapper.get('#last-action').element);

    await dialog.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(wrapper.get('button[aria-label="Close Recent runs"]').element);

    await dialog.trigger('keydown', { key: 'Escape' });
    expect(wrapper.emitted('close')).toHaveLength(1);

    await wrapper.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(trigger);

    wrapper.unmount();
  });

  test('falls back to the history and inspector labels for its side', async () => {
    const cases = [
      { side: 'left' as const, title: 'Recent runs', dismiss: 'Dismiss Recent runs', close: 'Close Recent runs' },
      { side: 'right' as const, title: 'Inspector', dismiss: 'Dismiss Inspector', close: 'Close Inspector' },
    ];

    for (const expected of cases) {
      const wrapper = mount(EdgeSheet, {
        attachTo: document.body,
        props: { open: true, side: expected.side, title: expected.title },
      });
      await nextTick();

      expect(wrapper.get('.edge-sheet__backdrop').attributes('aria-label')).toBe(expected.dismiss);
      const closeButton = wrapper.get('.edge-sheet__header button');
      expect(closeButton.attributes('aria-label')).toBe(expected.close);
      expect(closeButton.attributes('title')).toBe(expected.close);

      wrapper.unmount();
    }
  });

  test('keeps the theme toggle reachable when the compact layout hides the activity bar', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The compact layouts drop the activity bar, so both app-wide leaves the
    // lane carries have to float instead; without the toggle a narrow window
    // would have no way to change the theme.
    expect(wrapper.find('[data-testid="ide-activity-bar"]').exists()).toBe(false);
    const entries = wrapper.get('.compact-entries');
    const actions = entries.findAll('button').map((button) => button.attributes('data-action'));
    expect(actions).toEqual(['toggle-theme', 'open-settings']);

    const toggle = entries.get('[data-action="toggle-theme"]');
    const before = document.documentElement.dataset.theme;
    await toggle.trigger('click');
    await nextTick();
    expect(document.documentElement.dataset.theme).not.toBe(before);
    expect(window.localStorage.getItem('sandkasten-theme')).toBe(document.documentElement.dataset.theme);
    // The label names the theme the next click moves to.
    expect(wrapper.get('[data-action="toggle-theme"]').attributes('aria-label')).toMatch(/theme/i);

    wrapper.unmount();
  });

  test('opening the palette does not stack another modal over a compact sheet', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    const runCommand = async (id: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
      await flushPromises();
      await wrapper.get(`[data-command="${id}"]`).trigger('click');
      await nextTick();
    };

    await runCommand('view.history');
    expect(wrapper.get('[role="dialog"]').text()).toContain('Recent runs');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(false);
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1);

    // Close the modal before routing to another one through the palette.
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[role="dialog"]').element.dispatchEvent(escape);
    await flushPromises();
    await runCommand('view.inspector');
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1);
    const inspectorSheet = wrapper.get('[role="dialog"]');
    expect(inspectorSheet.text()).toContain('Inspector');
    expect(wrapper.find('#history-panel').exists()).toBe(false);
    wrapper.get('#inspector-panel');
    expect(inspectorSheet.element.contains(document.activeElement)).toBe(true);

    wrapper.unmount();
  });

  test('keeps the body locked and focus inside when reopening sheets through the palette', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    const runCommand = async (id: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
      await flushPromises();
      await wrapper.get(`[data-command="${id}"]`).trigger('click');
      await nextTick();
    };

    await runCommand('view.inspector');
    expect(wrapper.get('[role="dialog"]').text()).toContain('Inspector');
    expect(document.body.style.overflow).toBe('hidden');

    const firstEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    wrapper.get('[role="dialog"]').element.dispatchEvent(firstEscape);
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);

    await runCommand('view.history');
    expect(wrapper.findAll('[role="dialog"]')).toHaveLength(1);
    const historySheet = wrapper.get('[role="dialog"]');
    expect(historySheet.text()).toContain('Recent runs');
    expect(document.body.style.overflow).toBe('hidden');
    expect(historySheet.element.contains(document.activeElement)).toBe(true);

    wrapper.unmount();
    expect(document.body.style.overflow).toBe('');
  });
});
describe('Sidebar view shortcuts', () => {
  const active = (wrapper: ReturnType<typeof mount>) =>
    wrapper.get('[data-testid="ide-activity-bar"] [aria-pressed="true"]').attributes('aria-label');

  test('opens each sidebar view from the keyboard the way the reference does', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();
    expect(active(wrapper)).toBe('Explorer');

    // The letter after Ctrl+Shift picks the view. Without the binding these keys
    // did nothing at all, so every view but the explorer was mouse-only.
    const press = async (key: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey: true }));
      await flushPromises();
    };
    await press('F');
    expect(active(wrapper)).toBe('Search');
    // Git and remote views are unavailable in an in-browser workspace.
    await press('G');
    await press('M');
    expect(active(wrapper)).toBe('Search');
    await press('I');
    expect(active(wrapper)).toBe('Inspector');
    await press('U');
    expect(active(wrapper)).toBe('Recent runs');
    await press('E');
    expect(active(wrapper)).toBe('Explorer');

    wrapper.unmount();
  });

  test('does not let Ctrl+Shift+E fall through to the plain Ctrl+E binding', async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // Ctrl+E opens the file palette; Ctrl+Shift+E has to select the explorer
    // instead of also opening it.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', ctrlKey: true, shiftKey: true }));
    await flushPromises();
    expect(wrapper.find('[data-testid="command-palette"]').exists()).toBe(false);
    expect(active(wrapper)).toBe('Explorer');

    wrapper.unmount();
  });


  test('creates a file from Ctrl+N when the compact layout has no explorer', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
    window.localStorage.setItem(
      'sandkasten-workspace-v1',
      JSON.stringify({ files: { 'alpha.py': 'print(1)\n' } }),
    );
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The compact shell has no tree, no tab strip and no new-file button, so the
    // explorer-bound form never renders there. The shortcut used to set that form
    // open and nothing appeared; it has to create the file directly instead.
    expect(wrapper.find('[data-testid="ide-activity-bar"]').exists()).toBe(false);
    await wrapper.get('[data-testid="app-shell"]').trigger('keydown', { key: 'n', ctrlKey: true });
    await flushPromises();

    const stored = JSON.parse(window.localStorage.getItem('sandkasten-workspace-v1') ?? '{}');
    expect(Object.keys(stored.files ?? {})).toContain('untitled-1.py');

    // A second press must not overwrite the first file.
    await wrapper.get('[data-testid="app-shell"]').trigger('keydown', { key: 'n', ctrlKey: true });
    await flushPromises();
    const again = JSON.parse(window.localStorage.getItem('sandkasten-workspace-v1') ?? '{}');
    expect(Object.keys(again.files ?? {})).toContain('untitled-2.py');

    wrapper.unmount();
  });

  test('hides the output panel with Ctrl+J on the compact layouts too', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => mediaQuery(query.includes('max-width: 767px'))));
    const wrapper = mount(App, { attachTo: document.body });
    await flushPromises();

    // The compact shell renders SourceWorkbench, which used to receive a
    // hard-coded panel-visible of true whenever no terminal was attached, so the
    // shortcut toggled a value nothing read: the panel could not be closed.
    expect(wrapper.find('.output-region').exists()).toBe(true);
    await wrapper.get('[data-testid="app-shell"]').trigger('keydown', { key: 'j', ctrlKey: true });
    await flushPromises();
    expect(wrapper.find('.output-region').exists()).toBe(false);

    await wrapper.get('[data-testid="app-shell"]').trigger('keydown', { key: 'j', ctrlKey: true });
    await flushPromises();
    expect(wrapper.find('.output-region').exists()).toBe(true);

    wrapper.unmount();
  });
});
