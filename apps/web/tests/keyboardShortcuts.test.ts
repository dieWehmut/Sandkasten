import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import { WORKSPACE_STORAGE_KEY } from '../src/services/workspaceStore';

const api = vi.hoisted(() => ({ submitJob: vi.fn(), pollJob: vi.fn() }));
vi.mock('../src/services/sandkastenApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/sandkastenApi')>(),
  loadRuntimes: vi.fn(async () => [{ language: 'python' }]),
  submitJob: api.submitJob,
  pollJob: api.pollJob,
}));

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify({ files: { 'main.py': 'print(1)' } }));
  api.submitJob.mockReset().mockResolvedValue({ jobId: 'job-1', status: 'JOB_STATUS_QUEUED' });
  api.pollJob.mockReset().mockImplementation(() => new Promise(() => {}));
});

afterEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

test('lists every enabled palette command and opens and closes from the keyboard', async () => {
  const app = mount(App, { attachTo: document.body });
  try {
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
    await flushPromises();

    const paletteEntries = new Map(app.findAll('.command-palette__item[data-kind="command"]').map((row) => {
      const id = row.attributes('data-command');
      if (!id) throw new Error('command row has no id');
      const accelerator = row.find('kbd');
      return [id, {
        label: row.get('.command-palette__label').text(),
        accelerator: accelerator.exists() ? accelerator.text() : '',
      }] as const;
    }));
    expect(paletteEntries.size).toBeGreaterThan(0);
    expect(app.get('[data-command="help.keyboardShortcuts"] kbd').text()).toBe('Ctrl+K Ctrl+S');

    await app.get('[data-testid="command-palette"]').trigger('keydown', { key: 'Escape' });
    await flushPromises();

    const firstChordKey = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true });
    const secondChordKey = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });
    window.dispatchEvent(firstChordKey);
    window.dispatchEvent(secondChordKey);
    await flushPromises();

    expect(firstChordKey.defaultPrevented).toBe(true);
    expect(secondChordKey.defaultPrevented).toBe(true);
    expect(app.find('.edge-sheet--wide').exists()).toBe(true);
    expect(app.findAll('[data-shortcut-area] h3').map((heading) => heading.text()))
      .toEqual(['View', 'File', 'Run', 'Terminal', 'Help']);

    const referenceEntries = new Map(app.findAll('.keyboard-shortcuts__command').map((row) => {
      const id = row.attributes('data-command-id');
      if (!id) throw new Error('shortcut row has no id');
      const accelerator = row.find('kbd');
      return [id, {
        label: row.attributes('data-label') ?? '',
        accelerator: accelerator.exists() ? accelerator.text() : '',
      }] as const;
    }));
    const sorted = (entries: typeof paletteEntries) => [...entries].sort(([left], [right]) => left.localeCompare(right));
    expect(referenceEntries.size).toBe(paletteEntries.size);
    expect(sorted(referenceEntries)).toEqual(sorted(paletteEntries));
    expect(app.get('[data-command-id="help.github"]').find('kbd').exists()).toBe(false);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    app.get('[data-testid="edge-sheet-panel"]').element.dispatchEvent(escape);
    await flushPromises();
    expect(escape.defaultPrevented).toBe(true);
    expect(app.find('[data-testid="keyboard-shortcuts"]').exists()).toBe(false);
  } finally {
    app.unmount();
  }
});
