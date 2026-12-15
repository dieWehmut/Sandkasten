import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig, normalizePath } from 'vite';
import { hostedFileIcons } from './scripts/hosted-icons.ts';
import baseConfig from './vite.config.ts';

const iconTable = normalizePath(fileURLToPath(new URL('./src/editor/fileIconTable.ts', import.meta.url)));

export default mergeConfig(baseConfig, defineConfig({
  build: { outDir: 'deploy/dist' },
  plugins: [{
    name: 'sandkasten-hosted-icons',
    apply: 'build',
    enforce: 'pre',
    load(id) {
      if (normalizePath(id) !== iconTable) return;
      return Object.entries(hostedFileIcons())
        .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
        .join('\n');
    },
  }],
}));
