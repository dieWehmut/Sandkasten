import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  APP_JS_GZIP_BUDGET_BYTES,
  DIST_GZIP_BUDGET_BYTES,
  DISTRIBUTION_FILE_NAMES,
  checkAppBundleBudget,
  checkDistributionBudget,
} from '../scripts/check-bundle-budget.mjs';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const distDirectory = path.resolve(testDirectory, '..', 'dist');
const appJsPath = path.join(distDirectory, 'app.js');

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

test('distribution gzip budget includes CSS, HTML, and runtime config', (context) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'sandkasten-dist-budget-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const contents = {
    'app.js': 'const application = true;\n',
    'config.js': 'globalThis.SANDKASTEN_CONFIG = {};\n',
    'index.html': '<!doctype html><script src="./config.js"></script>\n',
    'styles.css': 'body { color: #123456; }\n',
  };
  const expectedSizes = {};
  for (const [name, content] of Object.entries(contents)) {
    writeFileSync(path.join(directory, name), content);
    expectedSizes[name] = gzipSync(content, { level: 9 }).byteLength;
  }
  const expectedTotal = Object.values(expectedSizes).reduce((total, size) => total + size, 0);

  const result = checkDistributionBudget({ distDirectory: directory });
  assert.deepEqual(result.files, expectedSizes);
  assert.equal(result.gzipBytes, expectedTotal);
  assert.throws(
    () => checkDistributionBudget({ distDirectory: directory, budgetBytes: expectedTotal - 1 }),
    new RegExp(`distribution gzip budget exceeded: ${expectedTotal} bytes > ${expectedTotal - 1} bytes`),
  );
});

test('the current production distribution fits both gzip budgets', () => {
  assert.equal(APP_JS_GZIP_BUDGET_BYTES, 1_750_000);
  assert.equal(DIST_GZIP_BUDGET_BYTES, 1_800_000);
  assert.deepEqual(DISTRIBUTION_FILE_NAMES, ['app.js', 'config.js', 'index.html', 'styles.css']);

  // Measure the committed payload independently so a legitimate build can change
  // its size without turning this regression test into a hardcoded size snapshot.
  const measuredFiles = Object.fromEntries(
    DISTRIBUTION_FILE_NAMES.map((name) => [
      name,
      gzipSync(readFileSync(path.join(distDirectory, name)), { level: 9 }).byteLength,
    ]),
  );
  const measuredTotal = Object.values(measuredFiles).reduce((total, size) => total + size, 0);
  const result = checkDistributionBudget({ distDirectory });

  assert.deepEqual(Object.keys(result.files), DISTRIBUTION_FILE_NAMES);
  assert.deepEqual(result.files, measuredFiles);
  assert.equal(result.files['app.js'], result.appJs.gzipBytes);
  assert.equal(result.gzipBytes, measuredTotal);
  assert.ok(result.appJs.gzipBytes <= APP_JS_GZIP_BUDGET_BYTES);
  assert.ok(result.gzipBytes <= DIST_GZIP_BUDGET_BYTES);
  assert.ok(APP_JS_GZIP_BUDGET_BYTES - result.appJs.gzipBytes > 0);
  assert.ok(DIST_GZIP_BUDGET_BYTES - result.gzipBytes > 0);
});
