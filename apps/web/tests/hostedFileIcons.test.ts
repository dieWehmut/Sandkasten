import { describe, expect, test, vi } from 'vitest';
import { hostedFileIcons } from '../scripts/hosted-icons';
import * as original from '../src/editor/fileIcon';
import * as full from '../src/editor/fileIconTable';
import { EXTENSION_LANGUAGES, LANGUAGE_MODE_NAMES } from '../src/editor/language';

const compact = hostedFileIcons();

describe('hosted file icons', () => {
  test('leaves the full release intact and only ships reachable glyphs', () => {
    expect(Object.keys(full.ICON_GLYPHS).length).toBeGreaterThan(1000);
    expect(full.ICON_GLYPHS._f_lerna).toMatch(/^<svg/);
    expect(compact.ICON_GLYPHS._f_lerna).toBeUndefined();
    expect(compact.FILE_ICONS_VERSION).toBe(full.FILE_ICONS_VERSION);
    const ids = new Set([
      ...Object.values(compact.DEFAULT_GLYPHS),
      compact.EXTENSION_ICONS, compact.LANGUAGE_ICONS, compact.FILE_NAME_ICONS,
      compact.FOLDER_ICONS, compact.FOLDER_OPEN_ICONS,
      ...Object.values(compact.LIGHT_ICON_OVERRIDES),
    ].flatMap((table) => Object.values(table)));
    expect(new Set(Object.keys(compact.ICON_GLYPHS))).toEqual(ids);
    for (const id of ids) {
      expect(compact.ICON_GLYPHS[id], id).toMatch(/^<svg/);
      expect(compact.ICON_GLYPHS[id], id).toBe(full.ICON_GLYPHS[id]);
    }
  });

  test('keeps runtime and common file associations in both themes with a neutral fallback', async () => {
    const extensions = new Set([
      ...Object.keys(EXTENSION_LANGUAGES), ...Object.keys(LANGUAGE_MODE_NAMES),
      ...Object.keys(original.LANGUAGE_ALIASES), 'asm', 'pas', 'lean', 'nf', 'hxx',
      'png', 'jpg', 'svg', 'pdf', 'zip', 'toml', 'csv', 'jsonl', 'xml', 'cy.js', 'd.ts',
    ]);
    const paths = [
      ...[...extensions].map((suffix) => 'main.' + suffix),
      'package.json', 'tsconfig.json', 'go.mod', 'Cargo.toml', 'pyproject.toml', 'Dockerfile',
      '.gitignore', 'src/index.js', 'README.md', 'settings.yaml', 'C:\\work\\MAIN.PY',
    ];
    vi.resetModules();
    vi.doMock('../src/editor/fileIconTable', () => compact);
    try {
      const hosted = await import('../src/editor/fileIcon');
      for (const theme of ['light', 'dark'] as const) {
        const fallback = full.DEFAULT_GLYPHS[theme];
        for (const path of paths) {
          expect(hosted.fileIconFor(path, theme), path).toBe(original.fileIconFor(path, theme));
          expect(hosted.fileIconGlyph(path, theme), path).toBe(original.fileIconGlyph(path, theme));
        }
        for (const expanded of [false, true]) {
          for (const name of ['src', 'node_modules', '.github', 'tests', 'assets', 'docs']) {
            expect(hosted.folderIconGlyph(name, expanded, theme), name)
              .toBe(original.folderIconGlyph(name, expanded, theme));
          }
          expect(hosted.folderIconFor('arangodb', expanded, theme))
            .toBe(expanded ? fallback.folderOpen : fallback.folder);
        }
        expect(original.fileIconFor('lerna.json', theme)).not.toBe(fallback.file);
        expect(hosted.fileIconFor('lerna.json', theme)).toBe(original.fileIconFor('normal.json', theme));
        for (const unknown of ['unknown.qqq', 'main.slim', 'constructor', 'main.__proto__']) {
          expect(hosted.fileIconGlyph(unknown, theme)).toBe(full.ICON_GLYPHS[fallback.file]);
        }
      }
    } finally {
      vi.doUnmock('../src/editor/fileIconTable');
      vi.resetModules();
    }
  });
});
