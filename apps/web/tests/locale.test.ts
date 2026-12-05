import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import {
  createTranslator,
  detectLocale,
  isLocale,
  LOCALE_STORAGE_KEY,
  type Locale,
} from '../src/i18n/locale';
import { messages, type MessageKey } from '../src/i18n/messages';
import { useLocale, type LocaleNavigator, type LocaleStorage } from '../src/composables/useLocale';

function createStorage(saved?: string) {
  return {
    getItem: vi.fn<(key: string) => string | null>(() => saved ?? null),
    setItem: vi.fn<(key: string, value: string) => void>(),
  } satisfies LocaleStorage;
}

function createNavigator(language: string): LocaleNavigator {
  return { language };
}

describe('locale detection', () => {
  test.each([
    ['zh', 'zh-CN'],
    ['zh-CN', 'zh-CN'],
    ['zh-TW', 'zh-CN'],
    ['zh-HK', 'zh-CN'],
    ['zh-Hant', 'zh-CN'],
    ['zh-Hans-CN', 'zh-CN'],
    [' ZH-sg ', 'zh-CN'],
    ['en-US', 'en'],
    ['ja-JP', 'en'],
    ['', 'en'],
  ])('maps browser language %s to %s', (language, expected) => {
    expect(detectLocale(language)).toBe(expected);
  });

  test('recognizes only supported locale values', () => {
    expect(isLocale('en')).toBe(true);
    expect(isLocale('zh-CN')).toBe(true);
    expect(isLocale('zh')).toBe(false);
    expect(isLocale('fr')).toBe(false);
  });
});

describe('useLocale', () => {
  test('uses English when no stored locale exists and the browser is not Chinese', () => {
    const root = document.createElement('html');
    const storage = createStorage();

    const controller = useLocale({ root, storage, navigator: createNavigator('en-US') });

    expect(controller.locale.value satisfies Locale).toBe('en');
    expect(controller.hasExplicitPreference.value).toBe(false);
    expect(root.lang).toBe('en');
    expect(LOCALE_STORAGE_KEY).toBe('sandkasten-locale');
    expect(storage.getItem).toHaveBeenCalledWith('sandkasten-locale');
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test('detects Chinese browser languages and updates html.lang', () => {
    const root = document.createElement('html');

    const controller = useLocale({ root, storage: createStorage(), navigator: createNavigator('zh-TW') });

    expect(controller.locale.value).toBe('zh-CN');
    expect(root.getAttribute('lang')).toBe('zh-CN');
  });

  test('accepts an injectable document environment for html.lang updates', () => {
    const root = document.createElement('html');

    useLocale({ document: { documentElement: root }, storage: createStorage(), navigator: createNavigator('zh') });

    expect(root.lang).toBe('zh-CN');
  });

  test('falls back to browser detection for unsupported stored values', () => {
    const root = document.createElement('html');
    const storage = createStorage('fr');

    const controller = useLocale({ root, storage, navigator: createNavigator('zh-CN') });

    expect(controller.locale.value).toBe('zh-CN');
    expect(controller.hasExplicitPreference.value).toBe(false);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  test('restores supported values, persists explicit changes, and updates html.lang', () => {
    const root = document.createElement('html');
    const storage = createStorage('en');
    const controller = useLocale({ root, storage, navigator: createNavigator('zh-CN') });

    expect(controller.locale.value).toBe('en');
    expect(controller.hasExplicitPreference.value).toBe(true);
    expect(controller.t('setup.title')).toBe('Welcome to Sandkasten');
    expect(root.lang).toBe('en');
    expect(storage.setItem).not.toHaveBeenCalled();

    controller.setLocale('zh-CN');

    expect(controller.locale.value).toBe('zh-CN');
    expect(controller.hasExplicitPreference.value).toBe(true);
    expect(controller.t('setup.title')).toBe('欢迎使用 Sandkasten');
    expect(root.lang).toBe('zh-CN');
    expect(storage.setItem).toHaveBeenCalledWith('sandkasten-locale', 'zh-CN');
  });

  test('uses an English terminal startup message', () => {
    const english = createTranslator('en');
    expect(english('terminal.starting')).toBe('Starting the terminal…');
    expect(english('terminal.starting')).not.toMatch(/[\u4e00-\u9fff]/);
  });

  test('translates catalog keys and returns the key for missing translations', () => {
    const translator = createTranslator('zh-CN');
    const fallbackTranslator = createTranslator('zh-CN', {
      en: { 'fallback.only': 'English fallback' },
      'zh-CN': {},
    });

    expect(translator('brand.name')).toBe('Sandkasten');
    expect(fallbackTranslator('fallback.only' as MessageKey)).toBe('English fallback');
    expect(fallbackTranslator('missing.translation' as MessageKey)).toBe('missing.translation');
  });
});

const messagesSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'i18n', 'messages.ts'),
  'utf8',
);

const SHEET_KEYS = [
  'sheet.history.close',
  'sheet.history.dismiss',
  'sheet.inspector.close',
  'sheet.inspector.dismiss',
  'sheet.search.close',
  'sheet.search.dismiss',
] as const;

function sheetKeys(catalog: Readonly<Record<string, string>>): string[] {
  return Object.keys(catalog).filter((key) => key.startsWith('sheet.')).sort();
}

function catalogBlock(start: string, end: string): string {
  const from = messagesSource.indexOf(start);
  const to = messagesSource.indexOf(end, from + start.length);
  expect(from, `missing ${start}`).toBeGreaterThan(-1);
  expect(to, `missing ${end}`).toBeGreaterThan(from);
  return messagesSource.slice(from, to);
}

describe('sheet.* labels', () => {
  test('defines each sheet.* key exactly once in both catalogues', () => {
    const blocks = {
      en: catalogBlock('const en = {', 'type EnglishMessages'),
      'zh-CN': catalogBlock('const zhCN:', 'export const messages'),
    };

    for (const [locale, block] of Object.entries(blocks)) {
      const keys = Array.from(block.matchAll(/^\s*'(sheet\.[^']+)':/gm), (match) => match[1]);
      const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
      expect(duplicates, `${locale} duplicates: ${duplicates.join(', ')}`).toEqual([]);
      expect(keys.length, `${locale} defines no sheet.* keys`).toBeGreaterThan(0);
    }
  });

  test('matches the complete sheet.* key set across locales', () => {
    expect(sheetKeys(messages.en)).toEqual([...SHEET_KEYS]);
    expect(sheetKeys(messages['zh-CN'])).toEqual([...SHEET_KEYS]);
  });

  test('translates every sheet.* key to a label distinct from the key', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const catalog = messages[locale] as Readonly<Record<string, string>>;
      for (const key of SHEET_KEYS) {
        const value = catalog[key];
        expect(value, `${locale} is missing ${key}`).toBeTypeOf('string');
        expect(value.trim(), `${locale} leaves ${key} empty`).not.toBe('');
        expect(value, `${locale} uses the key as the ${key} label`).not.toBe(key);
      }
    }
  });
});
