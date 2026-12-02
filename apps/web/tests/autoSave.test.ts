import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { afterEach, expect, test, vi } from 'vitest';
import { useAutoSave } from '../src/composables/useAutoSave';
import type { WorkspaceFile } from '../src/composables/useWorkspace';
import type { FileSettings } from '../src/state/editorSettings';

const file = (path: string, source = 'old'): WorkspaceFile => ({ path, name: path, source, language: 'python', dirty: true });
afterEach(() => vi.useRealTimers());
function fixture(mode: FileSettings['autoSave'] = 'afterDelay') {
  const files = ref([file('a.py')]);
  const settings = ref<FileSettings>({ autoSave: mode, autoSaveDelay: 300 });
  const saved = vi.fn(async (_path: string) => true);
  const wrapper = mount(defineComponent({
    setup() { useAutoSave({ files, settings, saveFile: saved }); return {}; },
    template: '<div><div class="source-editor"><input data-editor /></div><button data-outside>Outside</button></div>',
  }), { attachTo: document.body });
  return { files, settings, saved, wrapper };
}

test('automatic saving debounces each edited path and preserves the identity after a tab change', async () => {
  vi.useFakeTimers();
  const { files, saved, wrapper } = fixture();
  try {
    await vi.advanceTimersByTimeAsync(200);
    files.value = [file('a.py', 'new'), file('b.py', 'second')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(299);
    expect(saved).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saved.mock.calls).toEqual([['a.py'], ['b.py']]);
  } finally { wrapper.unmount(); }
});

test('debounces changes to the same path without affecting a different file', async () => {
  vi.useFakeTimers();
  const { files, saved, wrapper } = fixture();
  files.value = [file('a.py', 'first'), file('b.py', 'other')];
  try {
    await flushPromises();
    await vi.advanceTimersByTimeAsync(100);
    files.value = [file('a.py', 'latest'), file('b.py', 'other')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(200);
    expect(saved.mock.calls).toEqual([['b.py']]);
    await vi.advanceTimersByTimeAsync(100);
    expect(saved.mock.calls).toEqual([['b.py'], ['a.py']]);
  } finally { wrapper.unmount(); }
});

test('source changes restart the delay and discard a superseded pending snapshot', async () => {
  vi.useFakeTimers();
  const { files, saved, wrapper } = fixture();
  files.value = [file('a.py', 'new')];
  try {
    await flushPromises();
    await vi.advanceTimersByTimeAsync(200);
    files.value = [file('a.py', 'latest')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(299);
    expect(saved).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith('a.py');

    files.value = [file('a.py', 'newer')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(100);
    files.value = [file('a.py', 'newer-again')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(200);
    expect(saved).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(99);
    expect(saved).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(saved).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

test('a source change while a save is pending schedules the latest snapshot once', async () => {
  vi.useFakeTimers();
  let finishFirstSave: (() => void) | undefined;
  const firstSave = new Promise<void>((resolve) => { finishFirstSave = resolve; });
  const { files, saved, wrapper } = fixture();
  saved.mockReturnValueOnce(firstSave.then(() => true));
  files.value = [file('a.py', 'first')];
  try {
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toHaveBeenCalledTimes(1);

    files.value = [file('a.py', 'latest')];
    await flushPromises();
    await vi.advanceTimersByTimeAsync(299);
    expect(saved).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(saved).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(saved).toHaveBeenCalledTimes(2);
    finishFirstSave?.();
    await flushPromises();
  } finally { wrapper.unmount(); }
});

test('turning automatic saving off cancels a pending save; enabling it schedules dirty files', async () => {
  vi.useFakeTimers();
  const { settings, saved, wrapper } = fixture();
  try {
    settings.value.autoSave = 'off';
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saved).not.toHaveBeenCalled();
    settings.value.autoSave = 'afterDelay';
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toHaveBeenCalledWith('a.py');
  } finally { wrapper.unmount(); }
});

test('focus saving only fires when focus leaves the source editor and also handles window blur', async () => {
  const { saved, wrapper } = fixture('onFocusChange');
  try {
    const input = wrapper.get('[data-editor]').element as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: input }));
    expect(saved).not.toHaveBeenCalled();
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: wrapper.get('[data-outside]').element }));
    await flushPromises();
    expect(saved).toHaveBeenCalledWith('a.py');
    window.dispatchEvent(new Event('blur'));
    await flushPromises();
    expect(saved).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

test('unmount cancels pending saves and removes focus and window listeners', async () => {
  vi.useFakeTimers();
  const documentListener = vi.spyOn(document, 'removeEventListener');
  const windowListener = vi.spyOn(window, 'removeEventListener');
  const { files, saved, wrapper } = fixture('onFocusChange');
  files.value = [file('a.py', 'new')];
  try {
    await flushPromises();
    wrapper.unmount();
    window.dispatchEvent(new Event('blur'));
    wrapper.get('[data-editor]').element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await flushPromises();
    expect(saved).not.toHaveBeenCalled();
    expect(documentListener).toHaveBeenCalledWith('focusout', expect.any(Function));
    expect(windowListener).toHaveBeenCalledWith('blur', expect.any(Function));

    const afterDelay = fixture();
    try {
      await flushPromises();
      await vi.advanceTimersByTimeAsync(299);
      afterDelay.wrapper.unmount();
      await vi.advanceTimersByTimeAsync(1000);
      expect(afterDelay.saved).not.toHaveBeenCalled();
    } finally { afterDelay.wrapper.unmount(); }
  } finally {
    wrapper.unmount();
    documentListener.mockRestore();
    windowListener.mockRestore();
  }
});

test('concurrent focus and blur notifications deduplicate the same dirty source', async () => {
  const { files, saved, wrapper } = fixture('onFocusChange');
  files.value = [file('a.py', 'new')];
  try {
    await flushPromises();
    const input = wrapper.get('[data-editor]').element as HTMLInputElement;
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: wrapper.get('[data-outside]').element }));
    window.dispatchEvent(new Event('blur'));
    await flushPromises();
    expect(saved).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(saved).toHaveBeenCalledTimes(1);
  } finally { wrapper.unmount(); }
});
