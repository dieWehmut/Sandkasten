import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  APP_JS_GZIP_BUDGET_BYTES,
  checkAppBundleBudget,
} from '../scripts/check-bundle-budget.mjs';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const appJsPath = path.resolve(testDirectory, '..', 'dist', 'app.js');

test('fails when app.js gzip output exceeds the budget by one byte', (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'sandkasten-bundle-budget-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const fixturePath = path.join(directory, 'app.js');
  writeFileSync(fixturePath, 'const regressionGuard = true;\n'.repeat(10_000));
  const actualBytes = gzipSync(readFileSync(fixturePath), { level: 9 }).byteLength;

  assert.equal(checkAppBundleBudget({ appJsPath: fixturePath, budgetBytes: actualBytes }).gzipBytes, actualBytes);
  assert.throws(
    () => checkAppBundleBudget({ appJsPath: fixturePath, budgetBytes: actualBytes - 1 }),
    new RegExp(`app\\.js gzip budget exceeded: ${actualBytes} bytes > ${actualBytes - 1} bytes`),
  );
});

test('the current production app.js fits the 1,750,000-byte gzip budget', () => {
  assert.equal(APP_JS_GZIP_BUDGET_BYTES, 1_750_000);
  const result = checkAppBundleBudget({ appJsPath });
  assert.ok(result.gzipBytes <= APP_JS_GZIP_BUDGET_BYTES);
});
