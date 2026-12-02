import { computed, ref, watch, type Ref } from 'vue';
import type { Theme, ThemeStorage } from './useTheme';
import type { ColorScheme } from '../theme/colorScheme';

export type AppearanceColor = 'accent' | 'background' | 'foreground';
export interface AppearanceColors { accent: string; background: string; foreground: string }
type Overrides = Record<Theme, Partial<AppearanceColors>>;
const STORAGE_KEY = 'sandkasten-appearance';
const colorKeys: AppearanceColor[] = ['accent', 'background', 'foreground'];
const fills: Record<ColorScheme, [string, string]> = {
  blue: ['#005fb8', '#0078d4'],
  pink: ['#f077af', '#f077af'], green: ['#176235', '#63d58a'],
  purple: ['#5b21b6', '#b79bfd'], white: ['#4f4f4f', '#ffffff'], black: ['#000000', '#9a9a9a'],
};
const validColor = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
function rgb(value: string): number[] { return [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16)); }
function mix(a: string, b: string, weight: number): string {
  const other = rgb(b);
  return `#${rgb(a).map((part, index) => Math.round(part * (1 - weight) + other[index] * weight).toString(16).padStart(2, '0')).join('')}`;
}
function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((part) => { const value = part / 255; return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const first = luminance(a); const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
function readable(color: string, background: string): string {
  if (contrast(color, background) >= 4.5) return color;
  const target = contrast('#ffffff', background) > contrast('#000000', background) ? '#ffffff' : '#000000';
  // Preserve hue when possible, but use a fully contrasting endpoint for equal colors.
  if (color === background) return target;
  for (let step = 1; step <= 20; step++) {
    const adjusted = mix(color, target, step / 20);
    if (contrast(adjusted, background) >= 4.5) return adjusted;
  }
  return target;
}
// Resolve a foreground against every surface it is actually painted on. One is
// not enough: the muted roles sit on --chrome, and body text sits on
// --accent-soft in a selected tree row. Checking only --surface let both fall
// just under AA once a user picked their own colors (measured 4.46 and 4.47).
function readableOn(color: string, backgrounds: string[]): string {
  const meets = (candidate: string) => backgrounds.every((surface) => contrast(candidate, surface) >= 4.5);
  if (meets(color)) return color;
  // Prefer an endpoint when one clears every surface: a mixed grey is harder to
  // read as body text than the theme's own white or black, and the endpoints are
  // what the single-surface resolver would have produced anyway.
  const endpoint = contrast('#ffffff', backgrounds[0]) >= contrast('#000000', backgrounds[0]) ? '#ffffff' : '#000000';
  if (meets(endpoint)) return endpoint;
  const other = endpoint === '#ffffff' ? '#000000' : '#ffffff';
  if (meets(other)) return other;
  // Neither endpoint works on every surface, so fall back to the closest mix.
  for (const target of [endpoint, other]) {
    for (let step = 1; step <= 20; step++) {
      const adjusted = mix(color, target, step / 20);
      if (meets(adjusted)) return adjusted;
    }
  }
  return endpoint;
}

export function useAppearance(theme: Readonly<Ref<Theme>>, scheme: Readonly<Ref<ColorScheme>>, environment: { root?: HTMLElement; storage?: ThemeStorage } = {}) {
  const root = environment.root ?? document.documentElement;
  let storage = environment.storage;
  try { storage ??= window.localStorage; } catch { /* Storage may be blocked. */ }
  const overrides = ref<Overrides>({ light: {}, dark: {} });
  try {
    const stored = JSON.parse(storage?.getItem(STORAGE_KEY) ?? '{}');
    for (const mode of ['light', 'dark'] as const) {
      for (const key of colorKeys) {
        if (validColor(stored?.[mode]?.[key])) overrides.value[mode][key] = stored[mode][key].toLowerCase();
      }
    }
  } catch { /* Invalid or unavailable preferences fall back to the theme. */ }
  const colors = computed<AppearanceColors>(() => ({
    // Match the default surfaces, including the supplied dark VS Code reference.
    background: theme.value === 'light' ? '#ffffff' : '#121314',
    foreground: theme.value === 'light' ? '#3b3b3b' : '#bfbfbf',
    accent: fills[scheme.value][theme.value === 'light' ? 0 : 1],
    ...overrides.value[theme.value],
  }));
  const applied = new Set<string>();
  function apply(): void {
    for (const key of applied) root.style.removeProperty(key);
    applied.clear();
    const custom = overrides.value[theme.value];
    if (!Object.keys(custom).length) return;
    const { background, foreground, accent } = colors.value;
    const soft = mix(background, accent, 0.12);
    // Body text is painted on --accent-soft in a selected tree row and on
    // --chrome in the shaded rows, so it has to clear AA on those too. The
    // shaded surface is derived from the text, so settle both together.
    let text = readable(foreground, background);
    for (let pass = 0; pass < 3; pass++) {
      text = readableOn(foreground, [background, mix(background, text, 0.045), soft]);
    }
    const shaded = mix(background, text, 0.045);
    const set = (key: string, value: string) => { applied.add(key); root.style.setProperty(key, value); };
    if (custom.background || custom.foreground) {
      set('--surface', background);
      set('--canvas', mix(background, text, 0.045));
      set('--chrome', mix(background, text, 0.045));
      set('--surface-subtle', mix(background, text, 0.035));
      set('--surface-raised', mix(background, text, 0.015));
      set('--text', text);
      set('--text-bright', text);
      set('--git-ignored', readableOn(mix(text, background, 0.3), [background, shaded, soft]));
      set('--tab-inactive-background', shaded);
      set('--editor-active-line', mix(background, text, 0.08));
      set('--control-border', mix(background, text, 0.16));
      // Resolve against whichever surface is harder to read on, so a muted
      // label clears AA on the shaded rows as well as on the plain surface.
      const muted = mix(text, background, 0.25);
      const faint = mix(text, background, 0.4);
      set('--text-muted', readableOn(muted, [background, shaded, soft]));
      set('--text-faint', readableOn(faint, [background, shaded, soft]));
      set('--border', mix(background, text, 0.12));
      set('--border-strong', mix(background, text, 0.25));
    }
    // `--accent` is painted as an icon and as text on the plain surface, on the
    // shaded rows, and on `--accent-soft` in a selected tree row, so it is resolved
    // against all three the way the muted roles are. Resolving it against
    // `background` alone left it at 4.16:1 on the derived `--chrome` for a mid-grey
    // pair, which the sweep in `appearance.test.ts` caught.
    set('--accent', readableOn(accent, [background, shaded, soft]));
    const strong = readable(accent, soft);
    set('--accent-strong', strong);
    // The label that sits on --accent-strong, chosen against that same colour.
    set('--on-accent-strong', contrast('#ffffff', strong) > contrast('#000000', strong) ? '#ffffff' : '#000000');
    set('--accent-soft', soft);
    set('--accent-fill', accent);
    set('--on-accent', contrast('#ffffff', accent) > contrast('#000000', accent) ? '#ffffff' : '#000000');
  }
  function persist(): void { try { storage?.setItem(STORAGE_KEY, JSON.stringify(overrides.value)); } catch { /* Apply even without storage. */ } }
  function setColor(key: AppearanceColor, value: string): boolean {
    if (!colorKeys.includes(key) || !validColor(value)) return false;
    overrides.value[theme.value] = { ...overrides.value[theme.value], [key]: value.toLowerCase() };
    persist(); return true;
  }
  function resetColor(key: AppearanceColor): boolean {
    if (!colorKeys.includes(key)) return false;
    const next = { ...overrides.value[theme.value] };
    delete next[key];
    overrides.value[theme.value] = next;
    persist();
    return true;
  }
  function resetColors(): void { overrides.value[theme.value] = {}; persist(); }
  const dispose = watch([theme, scheme, overrides], apply, { deep: true, immediate: true, flush: 'sync' });
  // Which of the three colors the user has overridden for the active theme, so a
  // settings row can carry the same "modified" marker VS Code uses.
  const customized = computed<Record<AppearanceColor, boolean>>(() => {
    const overridesForTheme = overrides.value[theme.value];
    return {
      accent: 'accent' in overridesForTheme,
      background: 'background' in overridesForTheme,
      foreground: 'foreground' in overridesForTheme,
    };
  });
  return { colors, customized, setColor, resetColor, resetColors, dispose };
}
