// @vitest-environment node

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { ref } from 'vue';
import { useAppearance } from '../src/composables/useAppearance';
import type { Theme } from '../src/composables/useTheme';
import { COLOR_SCHEME_IDS, type ColorScheme } from '../src/theme/colorScheme';

const stylesRoot = resolve(import.meta.dirname, '../src/styles');
const tokensSource = readFileSync(resolve(stylesRoot, 'tokens.css'), 'utf8');
const schemesSource = readFileSync(resolve(stylesRoot, 'schemes.css'), 'utf8');

interface Rule {
  selectors: string[];
  body: string;
}

interface Rgba {
  red: number;
  green: number;
  blue: number;
  alpha: number;
}

const THEMES: readonly Theme[] = ['light', 'dark'];
const CASES = THEMES.flatMap((theme) => COLOR_SCHEME_IDS.map((scheme) => ({ scheme, theme })));
const CUSTOM_ACCENT_LEVELS = Array.from({ length: 9 }, (_, index) => Math.round(index * 255 / 8));
const CUSTOM_ACCENTS = CUSTOM_ACCENT_LEVELS.flatMap((red) => CUSTOM_ACCENT_LEVELS.flatMap((green) =>
  CUSTOM_ACCENT_LEVELS.map((blue) => `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`),
));

function parseRules(source: string): Rule[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return Array.from(withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
    selectors: match[1].split(',').map((selector) => selector.trim()),
    body: match[2],
  }));
}

const rules = parseRules(`${tokensSource}\n${schemesSource}`);

function resolveProperties(activeSelectors: readonly string[], sourceRules: readonly Rule[] = rules): Map<string, string> {
  const properties = new Map<string, string>();
  for (const rule of sourceRules) {
    if (!rule.selectors.some((selector) => activeSelectors.includes(selector))) continue;
    for (const match of rule.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
      properties.set(match[1], match[2].trim());
    }
  }
  return properties;
}

function themeSelectors(theme: Theme): string[] {
  return theme === 'dark' ? [':root', ':root[data-theme="dark"]'] : [':root'];
}

function schemeSelectors(theme: Theme, scheme: ColorScheme): string[] {
  return [
    ...themeSelectors(theme),
    ':root[data-color-scheme]',
    theme === 'dark'
      ? `:root[data-theme="dark"][data-color-scheme="${scheme}"]`
      : `:root[data-color-scheme="${scheme}"]`,
  ];
}

function property(properties: ReadonlyMap<string, string>, name: string): string {
  const value = properties.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function parseColor(value: string, properties: ReadonlyMap<string, string>): Rgba {
  const hex = value.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i);
  if (hex) {
    return {
      red: Number.parseInt(hex[1], 16),
      green: Number.parseInt(hex[2], 16),
      blue: Number.parseInt(hex[3], 16),
      alpha: 1,
    };
  }

  const rgb = value.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)%\s*\)$/i);
  if (rgb) {
    return {
      red: Number(rgb[1]),
      green: Number(rgb[2]),
      blue: Number(rgb[3]),
      alpha: Number(rgb[4]) / 100,
    };
  }

  const mixed = value.match(/^color-mix\(in srgb,\s*var\((--[\w-]+)\)\s+([\d.]+)%,\s*transparent\)$/i);
  if (mixed) {
    const color = parseColor(property(properties, mixed[1]), properties);
    return { ...color, alpha: color.alpha * Number(mixed[2]) / 100 };
  }

  throw new Error(`Unsupported color value: ${value}`);
}

function composite(foreground: Rgba, background: Rgba): Rgba {
  return {
    red: foreground.red * foreground.alpha + background.red * (1 - foreground.alpha),
    green: foreground.green * foreground.alpha + background.green * (1 - foreground.alpha),
    blue: foreground.blue * foreground.alpha + background.blue * (1 - foreground.alpha),
    alpha: 1,
  };
}

function relativeLuminance(color: Rgba): number {
  const [red, green, blue] = [color.red, color.green, color.blue].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string, properties: ReadonlyMap<string, string>): number {
  const backgroundRgba = parseColor(background, properties);
  const foregroundRgba = composite(parseColor(foreground, properties), backgroundRgba);
  const foregroundLuminance = relativeLuminance(foregroundRgba);
  const backgroundLuminance = relativeLuminance(backgroundRgba);
  return (Math.max(foregroundLuminance, backgroundLuminance) + 0.05)
    / (Math.min(foregroundLuminance, backgroundLuminance) + 0.05);
}

function focusContrast(properties: ReadonlyMap<string, string>, backgroundName: string): number {
  const background = property(properties, backgroundName);
  return contrastRatio(property(properties, '--focus-ring'), background, properties);
}

function reason(category: string, scheme: ColorScheme, theme: Theme, ratio: number, minimum: number): string {
  return `${scheme}/${theme} ${category}: ${ratio.toFixed(3)}:1 (minimum ${minimum}:1)`;
}

function createStyleRoot(): { root: HTMLElement; values: Map<string, string> } {
  const values = new Map<string, string>();
  const root = {
    style: {
      getPropertyValue: (name: string) => values.get(name) ?? '',
      removeProperty: (name: string) => {
        values.delete(name);
      },
      setProperty: (name: string, value: string) => {
        values.set(name, value);
      },
    },
  };
  return { root: root as unknown as HTMLElement, values };
}

describe('theme contrast matrix', () => {
  test('has one case for every supported scheme and theme pair', () => {
    expect(CASES).toHaveLength(COLOR_SCHEME_IDS.length * THEMES.length);
    expect(new Set(CASES.map(({ scheme, theme }) => `${scheme}/${theme}`)).size).toBe(CASES.length);
  });

  test.each(CASES)('$scheme/$theme meets WCAG AA where the interface uses each role', ({ scheme, theme }) => {
    const properties = resolveProperties(schemeSelectors(theme, scheme));
    const canvas = property(properties, '--canvas');
    const surface = property(properties, '--surface');

    expect.soft(
      contrastRatio(property(properties, '--text'), canvas, properties),
      reason('body text on canvas', scheme, theme, contrastRatio(property(properties, '--text'), canvas, properties), 4.5),
    ).toBeGreaterThanOrEqual(4.5);

    // Settings labels and supporting copy use --text-muted and --text-faint at
    // 11-13px with normal weight, so both are treated as normal text and need 4.5:1.
    for (const role of ['--text-muted', '--text-faint'] as const) {
      const ratio = contrastRatio(property(properties, role), surface, properties);
      expect.soft(ratio, reason(`${role.slice(2).replaceAll('-', ' ')} text on surface`, scheme, theme, ratio, 4.5))
        .toBeGreaterThanOrEqual(4.5);
    }

    for (const [background, foreground] of [
      ['--accent-fill', '--on-accent'],
      ['--accent-strong', '--on-accent-strong'],
    ] as const) {
      const ratio = contrastRatio(property(properties, foreground), property(properties, background), properties);
      expect.soft(ratio, reason(`${foreground} on ${background}`, scheme, theme, ratio, 4.5))
        .toBeGreaterThanOrEqual(4.5);
    }

    for (const background of ['--canvas', '--surface'] as const) {
      const ratio = focusContrast(properties, background);
      expect.soft(ratio, reason(`focus ring on ${background.slice(2)}`, scheme, theme, ratio, 3))
        .toBeGreaterThanOrEqual(3);
    }
  });

  test.each(THEMES)('%s focus-ring fallback meets non-text contrast', (theme) => {
    const properties = resolveProperties(themeSelectors(theme), parseRules(tokensSource));
    for (const background of ['--canvas', '--surface'] as const) {
      const ratio = focusContrast(properties, background);
      expect.soft(ratio, `${theme} fallback focus ring on ${background.slice(2)}: ${ratio.toFixed(3)}:1`)
        .toBeGreaterThanOrEqual(3);
    }
  });

  test.each(THEMES)('%s custom accents keep their paired foregrounds and focus rings readable', (theme) => {
    const themeRef = ref<Theme>(theme);
    const schemeRef = ref<ColorScheme>('blue');
    const { root, values } = createStyleRoot();
    const controller = useAppearance(themeRef, schemeRef, {
      root,
      storage: { getItem: () => null, setItem: () => undefined },
    });
    const baseProperties = resolveProperties(schemeSelectors(theme, 'blue'));

    for (const accent of CUSTOM_ACCENTS) {
      expect(controller.setColor('accent', accent)).toBe(true);
      const properties = new Map(baseProperties);
      properties.set('--accent', values.get('--accent') ?? '');

      for (const [background, foreground] of [
        ['--accent-fill', '--on-accent'],
        ['--accent-strong', '--on-accent-strong'],
      ] as const) {
        const ratio = contrastRatio(values.get(foreground) ?? '', values.get(background) ?? '', properties);
        expect.soft(ratio, `${theme} custom accent ${accent} ${foreground} on ${background}: ${ratio.toFixed(3)}:1`)
          .toBeGreaterThanOrEqual(4.5);
      }

      for (const background of ['--canvas', '--surface'] as const) {
        const ratio = focusContrast(properties, background);
        expect.soft(ratio, `${theme} custom accent ${accent} focus ring on ${background.slice(2)}: ${ratio.toFixed(3)}:1`)
          .toBeGreaterThanOrEqual(3);
      }
    }

    controller.dispose();
  });
});
