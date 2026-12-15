import { LANGUAGE_ALIASES } from '../src/editor/fileIcon.ts';
import * as full from '../src/editor/fileIconTable.ts';
import { EXTENSION_LANGUAGES, LANGUAGE_MODE_NAMES } from '../src/editor/language.ts';

type IconMap = Readonly<Record<string, string>>;

const commonExtensions = [
  'asm', 's', 'pas', 'pp', 'lean', 'nf', 'mojo', 'scala', 'hxx', 'fish', 'ps1',
  'cljc', 'cljs', 'hrl', 'pl', 'pro', 'f', 'for', 'f03', 'f08', 'lhs', 'ipynb', 'pyi',
  'txt', 'log', 'csv', 'tsv', 'toml', 'ini', 'cfg', 'conf', 'xml', 'jsonl', 'jsonc', 'json5',
  'sqlite', 'sqlite3', 'db', 'sass', 'less', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'ico',
  'pdf', 'zip', 'gz', 'tar', 'tgz', 'wasm', 'lock', 'cy.js', 'cy.ts', 'test.js', 'test.ts',
  'spec.js', 'spec.ts', 'd.ts',
];

const files = new Set([
  'readme', 'readme.md', 'license', 'license.md', 'changelog.md', '.env', '.env.local', '.env.example',
  '.gitignore', '.gitattributes', '.gitmodules', '.editorconfig', '.dockerignore', 'dockerfile',
  'compose.yml', 'compose.yaml', 'docker-compose.yml', 'docker-compose.yaml', 'makefile', 'cmakelists.txt',
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json', 'jsconfig.json',
  '.npmrc', '.prettierrc', '.eslintrc', 'eslint.config.js', 'vite.config.ts', 'vite.config.js',
  'requirements.txt', 'pyproject.toml', 'pipfile', 'setup.py', 'cargo.toml', 'cargo.lock',
  'go.mod', 'go.sum', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'gemfile',
]);

const folders = new Set([
  'src', 'lib', 'bin', 'test', 'tests', '__tests__', 'spec', 'docs', 'examples', 'assets', 'images',
  'public', 'static', 'scripts', 'tools', 'config', 'data', 'build', 'dist', 'out', 'target',
  'node_modules', 'vendor', '.venv', 'venv', '__pycache__', '.github', '.git', '.vscode',
  'app', 'api', 'components', 'pages', 'styles', 'types', 'utils', 'views', 'models', 'services',
]);

function pick(entries: IconMap, keys: Set<string>): IconMap {
  return Object.fromEntries(Object.entries(entries).filter(([name]) => keys.has(name.toLowerCase())));
}

/** Filter the pinned tables at build time. Both themes share the same set of inline glyphs. */
export function hostedFileIcons(): typeof full {
  const extensions = new Set([
    ...Object.keys(EXTENSION_LANGUAGES), ...Object.keys(LANGUAGE_ALIASES), ...commonExtensions,
  ]);
  const languages = new Set([
    ...extensions, ...Object.values(EXTENSION_LANGUAGES), ...Object.values(LANGUAGE_ALIASES),
    ...Object.keys(LANGUAGE_MODE_NAMES), 'tailwindcss', 'shellscript', 'plaintext', 'dotenv',
  ]);
  const light = full.LIGHT_ICON_OVERRIDES;
  const tables = {
    EXTENSION_ICONS: pick(full.EXTENSION_ICONS, extensions),
    FILE_NAME_ICONS: pick(full.FILE_NAME_ICONS, files),
    FOLDER_ICONS: pick(full.FOLDER_ICONS, folders),
    FOLDER_OPEN_ICONS: pick(full.FOLDER_OPEN_ICONS, folders),
    LANGUAGE_ICONS: pick(full.LANGUAGE_ICONS, languages),
  };
  const overrides = {
    extensions: pick(light.extensions, extensions),
    filenames: pick(light.filenames, files),
    folders: pick(light.folders, folders),
    foldersOpen: pick(light.foldersOpen, folders),
    languages: pick(light.languages, languages),
  };
  const glyphs = new Set(
    [...Object.values(full.DEFAULT_GLYPHS), ...Object.values(tables), ...Object.values(overrides)]
      .flatMap((group) => Object.values(group)),
  );
  return {
    ...full,
    ...tables,
    LIGHT_ICON_OVERRIDES: overrides,
    ICON_GLYPHS: Object.fromEntries([...glyphs].map((id) => [id, full.ICON_GLYPHS[id]])),
  };
}
