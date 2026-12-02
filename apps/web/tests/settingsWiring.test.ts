import { describe, expect, test } from 'vitest';
import { DEFAULT_EDITOR_SETTINGS, normalizeUserSettings } from '../src/state/editorSettings';
import { USER_SETTINGS_STORAGE_KEY } from '../src/composables/useUserSettings';

describe('settings persistence contract', () => {
  test('the editor defaults match the reference', () => {
    // Measured from the reference build and recorded in the fidelity plan:
    // `editor.wordWrap` is `"off"`, `editor.lineNumbers` is `"on"`,
    // `editor.minimap.enabled` is true, `editor.renderWhitespace` is `"selection"`,
    // `editor.scrollBeyondLastLine`, `editor.stickyScroll.enabled` and
    // `editor.bracketPairColorization.enabled` are all on, and the text-model block is
    // `{tabSize: 4, indentSize: 4, insertSpaces: true}`.
    expect(DEFAULT_EDITOR_SETTINGS).toMatchObject({
      fontSize: 14,
      tabSize: 4,
      insertSpaces: true,
      wordWrap: false,
      lineNumbers: true,
      minimap: true,
      indentGuides: true,
      quickSuggestions: true,
      stickyScroll: true,
      bracketPairColorization: true,
      scrollBeyondLastLine: true,
      renderWhitespace: 'selection',
    });
  });

  test('stored settings survive a round trip', () => {
    // The panel writes through `normalizeUserSettings`, so a stored value that the
    // normalizer drops is a setting that silently resets on reload.
    const stored = {
      editor: { ...DEFAULT_EDITOR_SETTINGS, minimap: false, fontSize: 20, tabSize: 8 },
      files: { autoSave: 'afterDelay', autoSaveDelay: 500 },
      workbench: { sidebarVisible: false, panelVisible: false, sidebarWidth: 400, panelHeight: 200, excludeGitIgnore: true },
    };
    const restored = normalizeUserSettings(JSON.parse(JSON.stringify(stored)));
    expect(restored.editor.minimap).toBe(false);
    expect(restored.editor.fontSize).toBe(20);
    expect(restored.editor.tabSize).toBe(8);
    expect(restored.files.autoSave).toBe('afterDelay');
    expect(restored.files.autoSaveDelay).toBe(500);
    expect(restored.workbench.sidebarVisible).toBe(false);
    expect(restored.workbench.excludeGitIgnore).toBe(true);
  });

  test('nonsense in storage falls back instead of breaking the editor', () => {
    // `localStorage` is shared with anything else on the origin, and the normalizer is
    // the only thing standing between a bad value and CodeMirror's configuration.
    for (const bad of [null, undefined, 42, 'nope', [], { editor: 'no' }]) {
      const restored = normalizeUserSettings(bad);
      expect(restored.editor.tabSize).toBe(DEFAULT_EDITOR_SETTINGS.tabSize);
      expect(restored.editor.fontSize).toBe(DEFAULT_EDITOR_SETTINGS.fontSize);
    }
    // Out-of-range numbers are clamped rather than trusted.
    expect(normalizeUserSettings({ editor: { tabSize: 999, fontSize: 1 } }).editor.tabSize).toBeLessThanOrEqual(8);
    expect(normalizeUserSettings({ editor: { tabSize: 999, fontSize: 1 } }).editor.fontSize).toBeGreaterThanOrEqual(10);
  });

  test('the storage key is versioned', () => {
    // The `-v1` suffix is what allows `normalizeUserSettings` to be changed later
    // without silently reinterpreting everyone's stored shape.
    expect(USER_SETTINGS_STORAGE_KEY).toBe('sandkasten-user-settings-v1');
  });
});
