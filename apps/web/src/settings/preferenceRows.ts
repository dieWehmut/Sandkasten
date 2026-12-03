import type { MessageKey } from '../i18n/messages';
import type { EditorSettings, FileSettings, WorkbenchSettings } from '../state/editorSettings';

export type PreferenceGroup = 'editor' | 'files' | 'workbench';

export interface PreferenceRow {
  group: PreferenceGroup;
  key: keyof EditorSettings | keyof FileSettings | keyof WorkbenchSettings;
  id: string;
  label: MessageKey;
  description: MessageKey;
  kind: 'number' | 'boolean' | 'select';
  min?: number;
  max?: number;
  /** Choice rows carry their own ordered options; each value names its label. */
  options?: { value: string; label: MessageKey }[];
}

function row(
  group: PreferenceGroup,
  key: PreferenceRow['key'],
  id: string,
  kind: PreferenceRow['kind'],
  min?: number,
  max?: number,
): PreferenceRow {
  return {
    group,
    key,
    id,
    kind,
    min,
    max,
    label: `settings.${key}` as MessageKey,
    description: `settings.${key}Description` as MessageKey,
  };
}

/** The settings drawer is the complete user-facing catalog for persisted preferences. */
export const PREFERENCE_ROWS: readonly PreferenceRow[] = [
  row('editor', 'fontSize', 'editor.fontSize', 'number', 10, 32),
  row('editor', 'wordWrap', 'editor.wordWrap', 'boolean'),
  row('editor', 'tabSize', 'editor.tabSize', 'number', 1, 8),
  row('editor', 'insertSpaces', 'editor.insertSpaces', 'boolean'),
  row('editor', 'lineNumbers', 'editor.lineNumbers', 'boolean'),
  row('editor', 'minimap', 'editor.minimap.enabled', 'boolean'),
  row('editor', 'indentGuides', 'editor.guides.indentation', 'boolean'),
  row('editor', 'stickyScroll', 'editor.stickyScroll.enabled', 'boolean'),
  row('editor', 'bracketPairColorization', 'editor.bracketPairColorization.enabled', 'boolean'),
  row('editor', 'scrollBeyondLastLine', 'editor.scrollBeyondLastLine', 'boolean'),
  row('editor', 'quickSuggestions', 'editor.quickSuggestions', 'boolean'),
  { ...row('editor', 'renderWhitespace', 'editor.renderWhitespace', 'select'), options: [
    { value: 'none', label: 'settings.renderWhitespaceNone' },
    { value: 'boundary', label: 'settings.renderWhitespaceBoundary' },
    { value: 'selection', label: 'settings.renderWhitespaceSelection' },
    { value: 'trailing', label: 'settings.renderWhitespaceTrailing' },
    { value: 'all', label: 'settings.renderWhitespaceAll' },
  ] },
  { ...row('files', 'autoSave', 'files.autoSave', 'select'), options: [
    { value: 'off', label: 'settings.autoSaveOff' },
    { value: 'afterDelay', label: 'settings.autoSaveAfterDelay' },
    { value: 'onFocusChange', label: 'settings.autoSaveOnFocusChange' },
  ] },
  row('files', 'autoSaveDelay', 'files.autoSaveDelay', 'number', 100, 10000),
  row('workbench', 'sidebarVisible', 'workbench.sideBar.visible', 'boolean'),
  row('workbench', 'panelVisible', 'workbench.panel.visible', 'boolean'),
  // Mirrors `explorer.excludeGitIgnore`, whose default is false: ignored entries
  // stay in the Explorer and are tinted, and this hides them instead.
  row('workbench', 'excludeGitIgnore', 'settings.excludeGitIgnore', 'boolean'),
];
