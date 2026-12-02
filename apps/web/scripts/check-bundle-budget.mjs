#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const APP_JS_GZIP_BUDGET_BYTES = 1_750_000;
export const DEFAULT_APP_JS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'dist',
  'app.js',
);

export function checkAppBundleBudget({
  appJsPath = DEFAULT_APP_JS_PATH,
  budgetBytes = APP_JS_GZIP_BUDGET_BYTES,
} = {}) {
  const gzipBytes = gzipSync(readFileSync(appJsPath), { level: 9 }).byteLength;
  if (gzipBytes > budgetBytes) {
    throw new Error(`app.js gzip budget exceeded: ${gzipBytes} bytes > ${budgetBytes} bytes`);
  }
  return { gzipBytes, budgetBytes };
}

function main() {
  try {
    const { gzipBytes, budgetBytes } = checkAppBundleBudget();
    process.stdout.write(`app.js gzip: ${gzipBytes} bytes (limit: ${budgetBytes} bytes)\n`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`bundle budget check failed: ${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
