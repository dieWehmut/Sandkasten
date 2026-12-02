#!/usr/bin/env node
// Validate the deployed Pages payload after the deployment action completes.
// The public CDN may briefly serve the previous revision, so retry complete
// snapshots instead of accepting a mixture of old and new runtime files.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const runtimeFiles = ['index.html', 'config.js', 'app.js', 'styles.css'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function deployedFileUrl(pageUrl, file, token) {
  const base = new URL(pageUrl);
  assert.ok(base.protocol === 'https:' || base.protocol === 'http:', 'Pages URL must use HTTP or HTTPS');
  base.hash = '';
  base.search = '';
  base.pathname = base.pathname.endsWith('/') ? base.pathname : base.pathname + '/';
  const url = new URL(file, base);
  url.searchParams.set('sandkasten-deploy-smoke', token);
  return url.href;
}

function assertHtmlReferences(html) {
  const configReference = /<script\b[^>]*\bsrc=["']\.\/config\.js["'][^>]*>/i.exec(html);
  const appReference = /<script\b[^>]*\bsrc=["']\.\/app\.js["'][^>]*>/i.exec(html);
  const styleReference = /<link\b[^>]*\bhref=["']\.\/styles\.css["'][^>]*>/i.exec(html);
  assert.ok(configReference, 'index.html must reference relative ./config.js');
  assert.ok(appReference, 'index.html must reference relative ./app.js');
  assert.ok(styleReference, 'index.html must reference relative ./styles.css');
  assert.ok(configReference.index < appReference.index, 'index.html must load config.js before app.js');
}

export function validateDeployedFile(file, text) {
  assert.ok(text.trim().length > 0, file + ': must not be empty');
  if (file === 'index.html') assertHtmlReferences(text);
  if (file === 'config.js') {
    assert.match(
      text,
      /^\s*globalThis\.SANDKASTEN_CONFIG\s*=\s*\{\s*apiBaseUrl:\s*"(?:[^"\\]|\\.)*"\s*\};\s*$/,
      'config.js must contain the runtime apiBaseUrl assignment',
    );
  }
}

export async function verifyDeployment(pageUrl, expectedFiles, options = {}) {
  assert.ok(expectedFiles, 'the staged Pages runtime files are required to detect a stale public cache');
  assert.ok(pageUrl, 'page URL is required; use steps.deployment.outputs.page_url');
  const fetchImpl = options.fetchImpl ?? fetch;
  const attempts = options.attempts ?? 12;
  const retryDelayMs = options.retryDelayMs ?? 10000;
  const timeoutMs = options.timeoutMs ?? 10000;
  const wait = options.sleep ?? sleep;
  const deploymentId = options.deploymentId ?? 'unknown';
  assert.ok(Number.isInteger(attempts) && attempts >= 1, 'attempts must be a positive integer');
  assert.ok(Number.isInteger(retryDelayMs) && retryDelayMs >= 0, 'retryDelayMs must be a non-negative integer');
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs >= 1, 'timeoutMs must be a positive integer');
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const token = `${deploymentId}-${Date.now()}-${attempt}`;
    try {
      for (const file of runtimeFiles) {
        const url = deployedFileUrl(pageUrl, file, token);
        let response;
        try {
          response = await fetchImpl(url, {
            cache: 'no-store',
            headers: { Accept: '*/*', 'Cache-Control': 'no-cache' },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          throw new Error(`${file}: request failed (${reason})`);
        }
        assert.equal(response.status, 200, `${file}: expected HTTP 200, got ${response.status} at ${url}`);
        const text = await response.text();
        validateDeployedFile(file, text);
        if (text !== expectedFiles[file]) {
          throw new Error(`${file}: public content does not match the deployed staged file at ${url}`);
        }
      }
      console.log(`[pages-postdeploy-smoke] verified ${runtimeFiles.join(', ')} at ${pageUrl} (attempt ${attempt}/${attempts})`);
      return;
    } catch (error) {
      lastError = error;
      console.warn(`[pages-postdeploy-smoke] attempt ${attempt}/${attempts}: ${error instanceof Error ? error.message : String(error)}`);
      if (attempt < attempts) await wait(retryDelayMs);
    }
  }
  throw new Error(`Pages post-deploy smoke failed at ${pageUrl} after ${attempts} attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

if (process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url) {
  const stagedRoot = path.resolve(process.env.PAGES_ARTIFACT_DIR ?? '_site');
  assert.ok(process.env.PAGE_URL, 'page URL is required; use steps.deployment.outputs.page_url');
  Promise.all(runtimeFiles.map(async (file) => [file, await readFile(path.join(stagedRoot, file), 'utf8')]))
    .then(Object.fromEntries)
    .then((expectedFiles) => verifyDeployment(process.env.PAGE_URL, expectedFiles, { deploymentId: process.env.GITHUB_SHA }))
    .catch((error) => {
    console.error(`[pages-postdeploy-smoke] ${error instanceof Error ? error.stack : String(error)}`);
    process.exitCode = 1;
  });
}
