import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import PhonePairingSettings from '../src/components/PhonePairingSettings.vue';
import SettingsView from '../src/components/SettingsView.vue';
import { createTranslator } from '../src/i18n/locale';
import { DEFAULT_COLOR_SCHEME } from '../src/theme/colorScheme';

const PAIRING_URL = 'http://127.0.0.1:18082/pairing?embed=1';
const PAIRING_ORIGIN = 'http://127.0.0.1:18082';

const settingsProps = {
  pairingEnabled: true,
  preference: 'system' as const,
  theme: 'dark' as const,
  colors: { accent: '#f077af', background: '#1a1c1f', foreground: '#f2f3f5' },
  colorScheme: DEFAULT_COLOR_SCHEME,
  locale: 'en' as const,
  t: createTranslator('en'),
  connectionState: 'connected' as const,
  apiEndpoint: '',
};

let wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

// jsdom hands every iframe a real contentWindow but never loads its src, which
// is exactly the offline case: deliver messages as that window so the
// source === frame.contentWindow check runs against the live frame.
function postFromFrame(wrapper: VueWrapper, data: unknown, origin = PAIRING_ORIGIN): void {
  const frame = wrapper.get('iframe').element as HTMLIFrameElement;
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: frame.contentWindow }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount();
  wrappers = [];
  vi.useRealTimers();
});

describe('phone pairing settings section', () => {
  test('excludes both the pairing page and its search result on remote websites', async () => {
    const wrapper = track(mount(SettingsView, { props: { ...settingsProps, pairingEnabled: false } }));
    expect(wrapper.find('[data-section="pairing"]').exists()).toBe(false);
    await wrapper.get('input[type="search"]').setValue('pairing');
    expect(wrapper.find('[data-action="settings-open-pairing"]').exists()).toBe(false);
    expect(wrapper.find('iframe').exists()).toBe(false);
  });

  test('stays unmounted until the pairing section is opened, then embeds the fixed URL', async () => {
    const wrapper = track(mount(SettingsView, { props: settingsProps }));
    // The default section is appearance: no pairing frame may exist yet.
    expect(wrapper.find('[data-testid="settings-pairing"]').exists()).toBe(false);
    expect(wrapper.find('iframe').exists()).toBe(false);

    await wrapper.get('[data-section="pairing"]').trigger('click');
    await flushPromises();
    const panel = wrapper.get('[data-testid="settings-pairing"]');
    expect(panel.get('h2').text()).toBe('Sandkasten Phone Pairing');
    const frame = panel.get('iframe');
    expect(frame.attributes('src')).toBe(PAIRING_URL);
    expect(frame.attributes('title')).toBe('Sandkasten Phone Pairing');
    expect(panel.get('[role="status"]').attributes('data-state')).toBe('waiting');

    // Leaving the section unmounts the embed again.
    await wrapper.get('[data-section="appearance"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="settings-pairing"]').exists()).toBe(false);
  });

  test('a search hit links to the section instead of mounting the frame', async () => {
    // The catalog is searched in the active locale, like every other section.
    const chineseProps = { ...settingsProps, locale: 'zh-CN' as const, t: createTranslator('zh-CN') };
    const wrapper = track(mount(SettingsView, { props: chineseProps }));
    await wrapper.get('input[type="search"]').setValue('手机配对');
    await flushPromises();
    expect(wrapper.find('[data-section="pairing"]').exists()).toBe(true);
    expect(wrapper.find('iframe').exists()).toBe(false);
    const jump = wrapper.get('[data-action="settings-open-pairing"]');
    expect(jump.text()).toContain('Sandkasten 手机配对');
    await jump.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="settings-pairing"]').exists()).toBe(true);
    expect(wrapper.get('iframe').attributes('src')).toBe(PAIRING_URL);
    expect(wrapper.get('iframe').attributes('title')).toBe('Sandkasten 手机配对');
    expect(wrapper.get('[data-testid="settings-pairing"]').get('h2').text()).toBe('Sandkasten 手机配对');
  });

  test('searching in English finds the pairing section too', async () => {
    const wrapper = track(mount(SettingsView, { props: settingsProps }));
    await wrapper.get('input[type="search"]').setValue('pairing');
    await flushPromises();
    expect(wrapper.find('[data-section="pairing"]').exists()).toBe(true);
    expect(wrapper.find('iframe').exists()).toBe(false);
  });

  test('the pairing copy separates phone pairing from the LAN gateway and SSH remotes', async () => {
    const wrapper = track(mount(SettingsView, { props: settingsProps }));
    await wrapper.get('[data-section="pairing"]').trigger('click');
    await flushPromises();
    const text = wrapper.get('[data-testid="settings-pairing"]').text();
    expect(text).toContain('API gateway');
    expect(text).toContain('Remote Explorer');
    // The embed is the only pairing surface: no extra connection form appears.
    expect(wrapper.get('[data-testid="settings-pairing"]').findAll('input, form, select')).toHaveLength(0);
  });
});

describe('pairing embed readiness', () => {
  test('accepts the ready signal only from the exact origin, source window and type', async () => {
    const wrapper = track(mount(PhonePairingSettings, { props: { t: createTranslator('en') }, attachTo: document.body }));
    const status = () => wrapper.get('[role="status"]');

    // Wrong origin: ignored even with the right payload and window.
    postFromFrame(wrapper, { type: 'orchester-pairing-ready' }, 'http://127.0.0.1:18083');
    await flushPromises();
    expect(status().attributes('data-state')).toBe('waiting');

    // Right origin but another window (a nested frame or the page itself).
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'orchester-pairing-ready' },
      origin: PAIRING_ORIGIN,
      source: window,
    }));
    await flushPromises();
    expect(status().attributes('data-state')).toBe('waiting');

    // Right origin and window but a different signal type.
    postFromFrame(wrapper, { type: 'orchester-pairing-done' });
    postFromFrame(wrapper, 'orchester-pairing-ready');
    postFromFrame(wrapper, null);
    await flushPromises();
    expect(status().attributes('data-state')).toBe('waiting');

    postFromFrame(wrapper, { type: 'orchester-pairing-ready' });
    await flushPromises();
    expect(status().attributes('data-state')).toBe('ready');
    expect(status().text()).toContain('Pairing service ready');
  });

  test('shows the Open.cmd hint and reload button after three silent seconds', async () => {
    const wrapper = track(mount(PhonePairingSettings, { props: { t: createTranslator('en') }, attachTo: document.body }));
    await vi.advanceTimersByTimeAsync(2999);
    await flushPromises();
    expect(wrapper.find('[data-testid="pairing-fallback"]').exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    const fallback = wrapper.get('[data-testid="pairing-fallback"]');
    expect(fallback.text()).toContain('Open.cmd');
    expect(wrapper.get('[role="status"]').attributes('data-state')).toBe('unavailable');
    // The dead frame gives way to the hint instead of showing a blank box.
    expect((wrapper.get('iframe').element as HTMLIFrameElement).style.display).toBe('none');
  });

  test('reload remounts the frame and restarts the readiness window', async () => {
    const wrapper = track(mount(PhonePairingSettings, { props: { t: createTranslator('en') }, attachTo: document.body }));
    const firstWindow = (wrapper.get('iframe').element as HTMLIFrameElement).contentWindow;
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(wrapper.find('[data-testid="pairing-fallback"]').exists()).toBe(true);

    await wrapper.get('[data-action="pairing-reload"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-testid="pairing-fallback"]').exists()).toBe(false);
    expect(wrapper.get('[role="status"]').attributes('data-state')).toBe('waiting');
    const reloaded = wrapper.get('iframe').element as HTMLIFrameElement;
    expect(reloaded.style.display).not.toBe('none');
    // Compare by identity only. The vitest diff printer reads location on a
    // detached jsdom window and that getter throws once the frame is gone.
    expect(reloaded.contentWindow === firstWindow).toBe(false);

    // The stale window can no longer mark the reloaded frame ready.
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'orchester-pairing-ready' },
      origin: PAIRING_ORIGIN,
      source: firstWindow,
    }));
    await flushPromises();
    expect(wrapper.get('[role="status"]').attributes('data-state')).toBe('waiting');

    postFromFrame(wrapper, { type: 'orchester-pairing-ready' });
    await flushPromises();
    expect(wrapper.get('[role="status"]').attributes('data-state')).toBe('ready');
    // A ready panel never flips back to the hint, even much later.
    await vi.advanceTimersByTimeAsync(10000);
    await flushPromises();
    expect(wrapper.get('[role="status"]').attributes('data-state')).toBe('ready');
    expect(wrapper.find('[data-testid="pairing-fallback"]').exists()).toBe(false);
  });

  test('unmount clears the timer and message listener', async () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const wrapper = mount(PhonePairingSettings, { props: { t: createTranslator('en') }, attachTo: document.body });
    const frameWindow = (wrapper.get('iframe').element as HTMLIFrameElement).contentWindow;
    wrapper.unmount();
    expect(removeSpy).toHaveBeenCalledWith('message', expect.any(Function));
    removeSpy.mockRestore();

    // Nothing may throw or leak state after unmount, even if the service wakes late.
    await vi.advanceTimersByTimeAsync(5000);
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'orchester-pairing-ready' },
      origin: PAIRING_ORIGIN,
      source: frameWindow,
    }));
    await flushPromises();
  });
});
