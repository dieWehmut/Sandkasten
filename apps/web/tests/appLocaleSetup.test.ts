import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from '../src/App.vue';
import { LOCALE_STORAGE_KEY } from '../src/i18n/locale';
import { SETUP_WELCOME_STORAGE_KEY } from '../src/composables/useSetupWelcome';
import { API_ENDPOINT_STORAGE_KEY } from '../src/services/apiEndpoint';
import type { DesktopBridge, WorkspaceRepositoryStatus } from '../src/services/desktopBridge';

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

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(API_ENDPOINT_STORAGE_KEY, 'https://api.test.invalid');
  globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: 'https://api.test.invalid' };
  document.documentElement.lang = '';
  api.loadRuntimes.mockReset().mockResolvedValue([]);
  api.submitJob.mockReset();
  api.pollJob.mockReset();
});

// The reduced title row dropped the setup button, so the palette command is
// the user's route back into the guide.
async function openSetupFromPalette(wrapper: ReturnType<typeof mount>): Promise<void> {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
  await flushPromises();
  await wrapper.get('[data-command="view.toggleSetup"]').trigger('click');
  await flushPromises();
}

describe('App setup and locale integration', () => {
  test('keeps connection settings available without a standalone runtime failure banner', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    api.loadRuntimes.mockRejectedValue(new Error('Failed to fetch'));
    const wrapper = mount(App);
    try {
      await flushPromises();
      // The header no longer carries the status line, so the run bar owns it
      // and the failure still must not add a standalone banner.
      expect(wrapper.find('.connection-error').exists()).toBe(false);
      expect(wrapper.find('[data-testid="runtime-mode-notice"]').exists()).toBe(false);
      expect(wrapper.get('.ide-status__badge').attributes('data-connection')).toBe('unavailable');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', ctrlKey: true, shiftKey: true }));
      await flushPromises();
      await wrapper.get('[data-command="apiEndpoint.open"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[role="dialog"]').exists()).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  test('keeps an unconfigured browser in editor-only mode without requesting the same-origin API', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.removeItem(API_ENDPOINT_STORAGE_KEY);
    globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: '' };
    const wrapper = mount(App);
    try {
      await flushPromises();
      expect(api.loadRuntimes).not.toHaveBeenCalled();
      expect(wrapper.get('.ide-status__badge').attributes('data-connection')).toBe('offline');
      const notice = wrapper.get('[data-testid="runtime-mode-notice"]');
      expect(notice.text()).toContain('Editor-only static mode');
      expect(notice.text()).toContain('desktop app or a configured API backend');
      expect(wrapper.get('[data-action="run-source"]').attributes('disabled')).toBeDefined();

      await notice.get('[data-action="configure-api-endpoint"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[data-testid="api-endpoint-dialog"]').exists()).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  test('traps endpoint-dialog focus and returns it to the configure action', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.removeItem(API_ENDPOINT_STORAGE_KEY);
    globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: '' };
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      const opener = wrapper.get('[data-testid="runtime-mode-notice"] [data-action="configure-api-endpoint"]');
      (opener.element as HTMLElement).focus();
      await opener.trigger('click');
      await flushPromises();

      const input = wrapper.get('[data-testid="api-endpoint-input"]');
      const cancel = wrapper.get('[data-action="api-endpoint-cancel"]');
      const save = wrapper.get('[data-action="api-endpoint-save"]');
      expect(document.activeElement).toBe(input.element);

      (save.element as HTMLElement).focus();
      save.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(input.element);
      input.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
      expect(document.activeElement).toBe(save.element);

      await cancel.trigger('click');
      await flushPromises();
      await vi.waitFor(() => expect(document.activeElement).toBe(opener.element));
    } finally {
      wrapper.unmount();
    }
  });

  test('persists, reloads, and clears a configured endpoint', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.removeItem(API_ENDPOINT_STORAGE_KEY);
    globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: '' };
    api.loadRuntimes.mockResolvedValue([
      { language: 'python', version: '3.13', status: 'ready' },
      { language: 'rust', version: '1.93', status: 'ready' },
    ]);
    let wrapper = mount(App, { attachTo: document.body });
    try {
      expect(wrapper.get('[data-testid="runtime-mode-notice"]').text()).toContain('Editor-only static mode');
      await wrapper.get('[data-action="configure-api-endpoint"]').trigger('click');
      await wrapper.get('[data-testid="api-endpoint-input"]').setValue(' https://run.example.com/ ');
      await wrapper.get('[data-testid="api-endpoint-form"]').trigger('submit');
      await flushPromises();
      expect(window.localStorage.getItem(API_ENDPOINT_STORAGE_KEY)).toBe('https://run.example.com');
      expect(wrapper.find('[data-testid="api-endpoint-dialog"]').exists()).toBe(false);
      expect(api.loadRuntimes).toHaveBeenCalledOnce();
      expect(wrapper.get('[role="combobox"][aria-label="Runtime"]').text()).toContain('python 3.13');
    } finally {
      wrapper.unmount();
    }

    wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      expect(wrapper.get('[role="combobox"][aria-label="Runtime"]').text()).toContain('python 3.13');
      await wrapper.get('[role="combobox"][aria-label="Runtime"]').trigger('click');
      await wrapper.get('[role="option"][data-value="rust"]').trigger('click');
      expect(wrapper.get('[role="combobox"][aria-label="Runtime"]').text()).toContain('rust 1.93');

      await wrapper.get('[data-action="open-settings"]').trigger('click');
      await wrapper.get('[data-section="connection"]').trigger('click');
      await wrapper.get('[data-action="open-api-endpoint"]').trigger('click');
      await wrapper.get('[data-testid="api-endpoint-input"]').setValue('');
      await wrapper.get('[data-testid="api-endpoint-form"]').trigger('submit');
      await flushPromises();
      expect(window.localStorage.getItem(API_ENDPOINT_STORAGE_KEY)).toBeNull();
      expect(wrapper.get('[data-testid="runtime-mode-notice"]').text()).toContain('Editor-only static mode');
    } finally {
      wrapper.unmount();
    }
  });

  test('mirrors desktop endpoint changes into the main CSP bridge before loading runtimes', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.removeItem(API_ENDPOINT_STORAGE_KEY);
    globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: '' };
    api.loadRuntimes.mockResolvedValue([]);
    const endpointSet = vi.fn(async (value: string) => ({ changed: false, apiBaseUrl: value }));
    const repositoryStatus = vi.fn(async (): Promise<WorkspaceRepositoryStatus> => ({
      isRepository: false, branch: '', changes: [], stagedCount: 0, history: [],
    }));
    const bridge: DesktopBridge = {
      platform: 'linux',
      versions: { chrome: 'test', electron: 'test' },
      onMenuCommand: vi.fn(),
      apiEndpoint: { set: endpointSet },
      workspace: {
        openFolder: vi.fn(async () => null),
        root: vi.fn(async () => null),
        list: vi.fn(async () => []),
        read: vi.fn(async () => ''),
        write: vi.fn(async () => undefined),
        create: vi.fn(async () => undefined),
        createFolder: vi.fn(async () => ({ path: '' })),
        remove: vi.fn(async () => undefined),
        search: vi.fn(async () => ({
          query: '', caseSensitive: false, files: [], fileCount: 0, matchCount: 0, truncated: false,
        })),
        status: repositoryStatus,
        stage: repositoryStatus,
        commit: repositoryStatus,
      },
      runner: {
        detect: vi.fn(async () => []),
        run: vi.fn(async (request) => ({
          jobId: request.jobId,
          status: 'JOB_STATUS_SUCCEEDED',
          language: request.language,
          stdout: '',
          stderr: '',
          stdoutEncoding: 'utf8',
          stderrEncoding: 'utf8',
        })),
        stop: vi.fn(async () => true),
      },
    };
    (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop = bridge;
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      // The stored override is synced before the first runtime request.
      expect(endpointSet).toHaveBeenCalledWith('');
      expect(api.loadRuntimes).toHaveBeenCalledTimes(1);

      await wrapper.get('[data-action="open-settings"]').trigger('click');
      await wrapper.get('[data-section="connection"]').trigger('click');
      await wrapper.get('[data-action="open-api-endpoint"]').trigger('click');
      await wrapper.get('[data-testid="api-endpoint-input"]').setValue('https://team.example.com/');
      await wrapper.get('[data-testid="api-endpoint-form"]').trigger('submit');
      await flushPromises();
      expect(endpointSet).toHaveBeenLastCalledWith('https://team.example.com');
      expect(api.loadRuntimes).toHaveBeenCalledTimes(2);
    } finally {
      wrapper.unmount();
      delete (window as unknown as { sandkastenDesktop?: DesktopBridge }).sandkastenDesktop;
    }
  });

  test('releases the desktop viewport lock for first-visit and reopened setup', async () => {
    const previousWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    const wrapper = mount(App);
    try {
      expect(wrapper.get('[data-testid="app-shell"]').classes()).not.toContain('workbench-app--ide');
      await wrapper.get('[data-testid="setup-dismiss"]').trigger('click');
      await flushPromises();
      expect(wrapper.get('[data-testid="app-shell"]').classes()).toContain('workbench-app--ide');
      await openSetupFromPalette(wrapper);
      expect(wrapper.get('[data-testid="app-shell"]').classes()).not.toContain('workbench-app--ide');
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
    }
  });
  test('shows setup before loading runtimes, then persists dismissal and enters the workbench', async () => {
    const wrapper = mount(App);

    wrapper.get('[data-testid="setup-welcome"]');
    expect(wrapper.find('[data-testid="app-header"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="workbench-shell"]').exists()).toBe(false);
    expect(api.loadRuntimes).not.toHaveBeenCalled();

    await wrapper.get('[data-testid="setup-dismiss"]').trigger('click');
    await flushPromises();

    wrapper.get('[data-testid="workbench-shell"]');
    expect(window.localStorage.getItem(SETUP_WELCOME_STORAGE_KEY)).toBe('true');
    expect(api.loadRuntimes).toHaveBeenCalledTimes(1);
  });

  test('switches the whole application to Chinese, persists it, and updates html lang', async () => {
    const wrapper = mount(App);

    await wrapper.get('[data-testid="locale-switcher"] [data-locale="zh-CN"]').trigger('click');

    expect(wrapper.get('[data-testid="setup-title"]').text()).toBe('欢迎使用 Sandkasten');
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(wrapper.get('[data-testid="locale-switcher"] [data-locale="en"]').attributes('aria-pressed')).toBe('false');
  });

  test('reopens the setup guide from the workbench without clearing the seen flag', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    const wrapper = mount(App);
    await flushPromises();

    wrapper.get('[data-testid="workbench-shell"]');
    await openSetupFromPalette(wrapper);

    wrapper.get('[data-testid="setup-welcome"]');
    expect(window.localStorage.getItem(SETUP_WELCOME_STORAGE_KEY)).toBe('true');
  });

  test('names the scratch workspace in the current locale, not a literal English word', async () => {
    window.localStorage.setItem(SETUP_WELCOME_STORAGE_KEY, 'true');
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-CN');
    const wrapper = mount(App, { attachTo: document.body });
    try {
      await flushPromises();
      // The scratch store returned a literal "Scratch", which beat the translated
      // fallback in the shell, so a Chinese window kept the English word.
      expect(wrapper.get('.ide-sidebar__title').text()).toBe('草稿');
    } finally {
      wrapper.unmount();
    }
  });
});
