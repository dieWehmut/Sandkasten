#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const APP_JS_GZIP_BUDGET_BYTES = 1_750_000;
export const DIST_GZIP_BUDGET_BYTES = 1_800_000;
export const DISTRIBUTION_FILE_NAMES = ['app.js', 'config.js', 'index.html', 'styles.css'];
export const DEFAULT_DIST_DIRECTORY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'dist',
);
export const DEFAULT_APP_JS_PATH = path.join(DEFAULT_DIST_DIRECTORY, 'app.js');

function gzipFile(filePath) {
  return gzipSync(readFileSync(filePath), { level: 9 }).byteLength;
}

export function checkAppBundleBudget({
  appJsPath = DEFAULT_APP_JS_PATH,
  budgetBytes = APP_JS_GZIP_BUDGET_BYTES,
} = {}) {
  const gzipBytes = gzipFile(appJsPath);
  if (gzipBytes > budgetBytes) {
    throw new Error(`app.js gzip budget exceeded: ${gzipBytes} bytes > ${budgetBytes} bytes`);
  }
  return { gzipBytes, budgetBytes };
}

export function checkDistributionBudget({
  distDirectory = DEFAULT_DIST_DIRECTORY,
  budgetBytes = DIST_GZIP_BUDGET_BYTES,
  appJsBudgetBytes = APP_JS_GZIP_BUDGET_BYTES,
} = {}) {
  const appJs = checkAppBundleBudget({
    appJsPath: path.join(distDirectory, 'app.js'),
    budgetBytes: appJsBudgetBytes,
  });
  const files = Object.fromEntries(
    DISTRIBUTION_FILE_NAMES.map((name) => [
      name,
      name === 'app.js' ? appJs.gzipBytes : gzipFile(path.join(distDirectory, name)),
    ]),
  );
  const gzipBytes = Object.values(files).reduce((total, size) => total + size, 0);
  if (gzipBytes > budgetBytes) {
    throw new Error(`distribution gzip budget exceeded: ${gzipBytes} bytes > ${budgetBytes} bytes`);
  }
  return { appJs, files, gzipBytes, budgetBytes };
}

function main() {
  try {
    const hosted = process.argv.includes('--hosted');
    const { appJs, files, gzipBytes, budgetBytes } = checkDistributionBudget(hosted ? {
      distDirectory: path.resolve(DEFAULT_DIST_DIRECTORY, '..', 'deploy', 'dist'),
      appJsBudgetBytes: 800_000,
      budgetBytes: 850_000,
    } : {});
    for (const [name, size] of Object.entries(files)) {
      const limit = name === 'app.js' ? ` (limit: ${appJs.budgetBytes} bytes)` : '';
      process.stdout.write(`${name} gzip: ${size} bytes${limit}\n`);
    }
    process.stdout.write(`distribution gzip: ${gzipBytes} bytes (limit: ${budgetBytes} bytes)\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`bundle budget check failed: ${message}
`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
