import type { IdeActivity } from '../composables/useIdeLayout';

export interface KeyboardShortcut {
  readonly key: string;
  readonly primary: boolean;
  readonly shift: boolean;
}

/**
 * Global shortcuts whose labels and keyboard handling must stay in lockstep.
 * A primary modifier is Command on macOS and Control everywhere else.
 */
export const KEYBOARD_SHORTCUTS = {
  quickOpen: { key: 'p', primary: true, shift: false },
  commandCenter: { key: 'p', primary: true, shift: true },
  filePalette: { key: 'e', primary: true, shift: false },
  showExplorer: { key: 'e', primary: true, shift: true },
  showSearch: { key: 'f', primary: true, shift: true },
  showSourceControl: { key: 'g', primary: true, shift: true },
  showRuns: { key: 'u', primary: true, shift: true },
  showRemote: { key: 'm', primary: true, shift: true },
  showContext: { key: 'i', primary: true, shift: true },
  focusSettingsSearch: { key: 'f', primary: true, shift: false },
  focusSettingsSearchSlash: { key: '/', primary: false, shift: false },
} as const satisfies Record<string, KeyboardShortcut>;

export type KeyboardShortcutId = keyof typeof KEYBOARD_SHORTCUTS;

export const SETTINGS_SEARCH_SHORTCUTS = [
  'focusSettingsSearch',
  'focusSettingsSearchSlash',
] as const satisfies readonly KeyboardShortcutId[];

export const ACTIVITY_SHORTCUTS = {
  explorer: 'showExplorer',
  search: 'showSearch',
  remote: 'showRemote',
  'source-control': 'showSourceControl',
  runs: 'showRuns',
  context: 'showContext',
} as const satisfies Record<IdeActivity, KeyboardShortcutId>;

const ACTIVITY_IDS = Object.keys(ACTIVITY_SHORTCUTS) as IdeActivity[];

export function isMacPlatform(platform?: string): boolean {
  if (platform) return platform.toLowerCase() === 'darwin';
  return typeof navigator !== 'undefined' && /^Mac/i.test(navigator.platform);
}

/** Return the platform's primary modifier name used by aria-keyshortcuts. */
export function primaryShortcutModifier(platform?: string): 'Meta' | 'Control' {
  return isMacPlatform(platform) ? 'Meta' : 'Control';
}

export function ariaKeyshortcuts(
  shortcuts: readonly KeyboardShortcutId[],
  platform?: string,
): string {
  const primary = primaryShortcutModifier(platform);
  return shortcuts.map((id) => {
    const shortcut = KEYBOARD_SHORTCUTS[id];
    const shift = shortcut.shift ? '+Shift' : '';
    const modifier = shortcut.primary ? `${primary}${shift}+` : shortcut.shift ? 'Shift+' : '';
    return `${modifier}${shortcut.key.toUpperCase()}`;
  }).join(' ');
}

export function activityAriaKeyshortcuts(activity: IdeActivity, platform?: string): string {
  return ariaKeyshortcuts([ACTIVITY_SHORTCUTS[activity]], platform);
}

export function shortcutLabel(id: KeyboardShortcutId, platform?: string): string {
  const shortcut = KEYBOARD_SHORTCUTS[id];
  const key = shortcut.key.toUpperCase();
  if (!shortcut.primary) return `${shortcut.shift ? 'Shift+' : ''}${key}`;
  if (isMacPlatform(platform)) return `⌘${shortcut.shift ? '⇧' : ''}${key}`;
  return `Ctrl+${shortcut.shift ? 'Shift+' : ''}${key}`;
}

export function matchesShortcut(
  event: KeyboardEvent,
  id: KeyboardShortcutId,
  platform?: string,
): boolean {
  const shortcut = KEYBOARD_SHORTCUTS[id];
  const primaryPressed = shortcut.primary
    ? isMacPlatform(platform)
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey
    : !event.ctrlKey && !event.metaKey;
  return primaryPressed
    && !event.altKey
    && event.shiftKey === shortcut.shift
    && event.key.toLowerCase() === shortcut.key;
}

export function matchesAnyShortcut(
  event: KeyboardEvent,
  ids: readonly KeyboardShortcutId[],
  platform?: string,
): boolean {
  return ids.some((id) => matchesShortcut(event, id, platform));
}

export function activityFromKeyboardEvent(
  event: KeyboardEvent,
  platform?: string,
): IdeActivity | undefined {
  return ACTIVITY_IDS.find((activity) => matchesShortcut(event, ACTIVITY_SHORTCUTS[activity], platform));
}
