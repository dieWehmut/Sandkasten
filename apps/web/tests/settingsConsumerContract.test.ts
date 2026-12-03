import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { currentCompletions } from '@codemirror/autocomplete';
import { indentUnit } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import SourceEditor from '../src/components/SourceEditor.vue';
import { useAutoSave } from '../src/composables/useAutoSave';
import { useIdeLayout } from '../src/composables/useIdeLayout';
import { useWorkspace, type WorkspaceFile } from '../src/composables/useWorkspace';
import { PREFERENCE_ROWS, type PreferenceRow } from '../src/settings/preferenceRows';
import {
  DEFAULT_USER_SETTINGS,
  type EditorSettings,
  type FileSettings,
  type SettingKey,
} from '../src/state/editorSettings';

const mounted: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of mounted.splice(0).reverse()) wrapper.unmount();
  vi.useRealTimers();
});

function mountEditor(options: Partial<EditorSettings>, source = 'value = [[1], [2]]\n') {
  const wrapper = mount(SourceEditor, {
    attachTo: document.body,
    props: { modelValue: source, language: 'python', options },
  });
  mounted.push(wrapper);
  return { wrapper, view: wrapper.vm.editorView as EditorView };
}

function mountAutoSave(settings: FileSettings) {
  const files = ref<WorkspaceFile[]>([
    { path: 'a.py', name: 'a.py', language: 'python', source: 'new source', dirty: true },
  ]);
  const settingsRef = ref<FileSettings>(settings);
  const saveFile = vi.fn(async () => true);
  const wrapper = mount(defineComponent({
    setup() {
      useAutoSave({ files, settings: settingsRef, saveFile });
      return () => h('div');
    },
  }));
  mounted.push(wrapper);
  return { settings: settingsRef, saveFile, wrapper };
}

const groups = ['editor', 'files', 'workbench'] as const;
const definitionKeys = groups.flatMap((group) => (
  Object.keys(DEFAULT_USER_SETTINGS[group]).map((key) => `${group}.${key}` as SettingKey)
));
const panelKeys = PREFERENCE_ROWS.map(({ group, key }) => `${group}.${key}` as SettingKey);

type SettingSurface = 'drawer' | 'layout';

// A persisted setting has one canonical user-facing surface. Drawer settings are
// registered in PREFERENCE_ROWS. Layout settings are manipulated directly by the
// workbench sashes, so a drawer row would duplicate their owner.
const SETTING_SURFACES = {
  'editor.fontSize': 'drawer',
  'editor.wordWrap': 'drawer',
  'editor.tabSize': 'drawer',
  'editor.insertSpaces': 'drawer',
  'editor.lineNumbers': 'drawer',
  'editor.minimap': 'drawer',
  'editor.indentGuides': 'drawer',
  'editor.quickSuggestions': 'drawer',
  'editor.stickyScroll': 'drawer',
  'editor.bracketPairColorization': 'drawer',
  'editor.scrollBeyondLastLine': 'drawer',
  'editor.renderWhitespace': 'drawer',
  'files.autoSave': 'drawer',
  'files.autoSaveDelay': 'drawer',
  'workbench.sidebarVisible': 'drawer',
  'workbench.panelVisible': 'drawer',
  'workbench.sidebarWidth': 'layout',
  'workbench.panelHeight': 'layout',
  'workbench.excludeGitIgnore': 'drawer',
} as const satisfies Record<SettingKey, SettingSurface>;

// Each check deliberately passes a value opposite the production default. If a
// component stops reading its option, the default behavior makes the assertion fail.
type ConsumerCheck = () => void | Promise<void>;
const consumers: Record<SettingKey, ConsumerCheck> = {
  'editor.fontSize': () => {
    const { wrapper } = mountEditor({ fontSize: 19 });
    expect(wrapper.get('[data-testid="source-editor"]').attributes('style')).toContain('--editor-font-size: 19px');
  },
  'editor.wordWrap': () => {
    const { view } = mountEditor({ wordWrap: true });
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
  },
  'editor.tabSize': () => {
    const { view } = mountEditor({ tabSize: 8 });
    expect(view.state.tabSize).toBe(8);
  },
  'editor.insertSpaces': () => {
    const { view } = mountEditor({ insertSpaces: false });
    expect(view.state.facet(indentUnit)).toBe('\t');
  },
  'editor.lineNumbers': () => {
    const { wrapper } = mountEditor({ lineNumbers: false });
    expect(wrapper.find('.cm-lineNumbers').exists()).toBe(false);
  },
  'editor.minimap': () => {
    const { wrapper } = mountEditor({ minimap: false });
    expect(wrapper.find('.cm-minimap-gutter').exists()).toBe(false);
  },
  'editor.indentGuides': async () => {
    const { wrapper } = mountEditor({ indentGuides: false }, 'def outer():\n    return 1\n');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(wrapper.find('.cm-indent-guides').exists()).toBe(false);
  },
  'editor.stickyScroll': () => {
    const { wrapper } = mountEditor({ stickyScroll: false });
    expect(wrapper.find('.cm-sticky').exists()).toBe(false);
  },
  'editor.bracketPairColorization': async () => {
    const { wrapper } = mountEditor({ bracketPairColorization: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(wrapper.findAll('.cm-rainbowBracket')).toHaveLength(0);
  },
  'editor.scrollBeyondLastLine': () => {
    const { wrapper } = mountEditor({ scrollBeyondLastLine: false });
    expect(wrapper.find('.cm-scrollBeyondSpacer').exists()).toBe(false);
  },
  'editor.quickSuggestions': async () => {
    const disabled = mountEditor({ quickSuggestions: false });
    disabled.view.focus();
    disabled.view.dispatch({
      changes: { from: 0, insert: 'pri' },
      selection: { anchor: 3 },
      userEvent: 'input.type',
    });
    await new Promise((resolve) => setTimeout(resolve, 160));
    expect(currentCompletions(disabled.view.state)).toHaveLength(0);
    disabled.wrapper.unmount();
    mounted.splice(mounted.indexOf(disabled.wrapper), 1);

    const enabled = mountEditor({ quickSuggestions: true });
    enabled.view.focus();
    enabled.view.dispatch({
      changes: { from: 0, insert: 'ra' },
      selection: { anchor: 2 },
      userEvent: 'input.type',
    });
    await vi.waitFor(() => (
      expect(currentCompletions(enabled.view.state).some(({ label }) => label === 'range')).toBe(true)
    ));
  },
  'editor.renderWhitespace': () => {
    const { wrapper } = mountEditor({ renderWhitespace: 'all' }, 'a  b\n');
    expect(wrapper.find('.cm-renderSpace').exists()).toBe(true);
  },
  'files.autoSave': async () => {
    vi.useFakeTimers();
    const { settings, saveFile } = mountAutoSave({ autoSave: 'off', autoSaveDelay: 250 });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(250);
    expect(saveFile).not.toHaveBeenCalled();

    settings.value.autoSave = 'onFocusChange';
    await nextTick();
    window.dispatchEvent(new Event('blur'));
    await flushPromises();
    expect(saveFile).toHaveBeenCalledWith('a.py');
  },
  'files.autoSaveDelay': async () => {
    vi.useFakeTimers();
    const { saveFile } = mountAutoSave({ autoSave: 'afterDelay', autoSaveDelay: 400 });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(399);
    expect(saveFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(saveFile).toHaveBeenCalledWith('a.py');
  },
  'workbench.sidebarVisible': () => {
    expect(useIdeLayout({ sidebarVisible: false }).sidebarVisible.value).toBe(false);
  },
  'workbench.panelVisible': () => {
    expect(useIdeLayout({ panelVisible: false }).panelVisible.value).toBe(false);
  },
  'workbench.sidebarWidth': () => {
    expect(useIdeLayout({ sidebarWidth: 412 }).sidebarWidth.value).toBe(412);
  },
  'workbench.panelHeight': () => {
    expect(useIdeLayout({ panelHeight: 517 }).panelHeight.value).toBe(517);
  },
  'workbench.excludeGitIgnore': async () => {
    const workspace = useWorkspace({ excludeGitIgnore: ref(true) });
    const list = vi.spyOn(workspace.store, 'list').mockResolvedValue([]);
    await workspace.refreshTree();
    expect(list).toHaveBeenCalledWith({ excludeGitIgnore: true });
  },
};

function missingCoverage<K extends string>(covered: readonly K[], expected: readonly K[]): K[] {
  const present = new Set(covered);
  return expected.filter((key) => !present.has(key));
}

function drawerSurfaceErrors(
  rows: readonly Pick<PreferenceRow, 'group' | 'key'>[],
  surfaces: Readonly<Record<SettingKey, SettingSurface>>,
): string[] {
  const expectedDrawerKeys = (Object.entries(surfaces) as [SettingKey, SettingSurface][])
    .filter(([, surface]) => surface === 'drawer')
    .map(([key]) => key);
  const registeredDrawerKeys = rows.map(({ group, key }) => `${group}.${key}` as SettingKey);
  const unexpectedDrawerKeys = [...new Set(registeredDrawerKeys)]
    .filter((key) => surfaces[key] !== 'drawer');
  return [
    ...missingCoverage(registeredDrawerKeys, expectedDrawerKeys)
      .map((key) => `${key} is modeled as a drawer setting but has no row in PREFERENCE_ROWS`),
    ...unexpectedDrawerKeys
      .map((key) => `${key} has a row in PREFERENCE_ROWS but is modeled as ${surfaces[key] ?? 'an unknown surface'}`),
  ];
}

describe('settings definition and consumer contract', () => {
  test('every default and drawer key has one explicitly registered consumer check', () => {
    expect(new Set(definitionKeys).size).toBe(definitionKeys.length);
    expect(new Set(panelKeys).size).toBe(panelKeys.length);
    expect(panelKeys.filter((key) => !definitionKeys.includes(key))).toEqual([]);
    expect(missingCoverage(Object.keys(consumers) as SettingKey[], definitionKeys)).toEqual([]);
    expect(missingCoverage(Object.keys(consumers) as SettingKey[], panelKeys)).toEqual([]);
  });

  test('every persisted setting has one declared drawer or layout surface', () => {
    const surfaceKeys = Object.keys(SETTING_SURFACES) as SettingKey[];
    const layoutKeys = (Object.entries(SETTING_SURFACES) as [SettingKey, SettingSurface][])
      .filter(([, surface]) => surface === 'layout')
      .map(([key]) => key);

    expect(missingCoverage(surfaceKeys, definitionKeys)).toEqual([]);
    expect(missingCoverage(definitionKeys, surfaceKeys)).toEqual([]);
    expect(drawerSurfaceErrors(PREFERENCE_ROWS, SETTING_SURFACES)).toEqual([]);
    expect(layoutKeys).toEqual(['workbench.sidebarWidth', 'workbench.panelHeight']);
  });

  test('the surface contract rejects a removed drawer row', () => {
    const rowsWithoutStickyScroll = PREFERENCE_ROWS.filter(({ group, key }) => (
      `${group}.${key}` !== 'editor.stickyScroll'
    ));

    expect(drawerSurfaceErrors(rowsWithoutStickyScroll, SETTING_SURFACES)).toEqual([
      'editor.stickyScroll is modeled as a drawer setting but has no row in PREFERENCE_ROWS',
    ]);
  });

  test('the contract rejects a newly defined setting without behavioral coverage', () => {
    const known = 'editor.fontSize' as const;
    const added = 'editor.newSetting' as const;
    expect(missingCoverage([known], [known, added])).toEqual([added]);
  });

  test.each(Object.entries(consumers))('%s reaches its production consumer', async (_key, check) => {
    expect.hasAssertions();
    await check();
  });
});
