import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  injectContentSecurityPolicy,
  normalizeDesktopApiBaseUrl,
  prepareDistribution,
  readStoredApiBaseUrl,
  replaceContentSecurityPolicyMeta,
  resolveApiBaseUrl,
  updateDistributionContentSecurityPolicy,
  writeStoredApiBaseUrl,
} from '../src/config-override.mjs';
import { createContentSecurityPolicy } from '../src/navigation.mjs';

async function createSource() {
  const source = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-dist-'));
  for (const name of ['index.html', 'app.js', 'styles.css', 'config.js']) {
    await writeFile(path.join(source, name), name === 'config.js' ? "globalThis.SANDKASTEN_CONFIG ??= { apiBaseUrl: '' };\n" : `content of ${name}`);
  }
  return source;
}

test('an empty base URL loads the bundled distribution directly', async () => {
  const source = await createSource();
  const stageRoot = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-stage-'));
  try {
    const unchanged = await prepareDistribution(source, { apiBaseUrl: '', stageRoot });
    assert.equal(unchanged, source);
    assert.equal(await readFile(path.join(source, 'config.js'), 'utf8'), "globalThis.SANDKASTEN_CONFIG ??= { apiBaseUrl: '' };\n");
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(stageRoot, { recursive: true, force: true });
  }
});

test('a configured base URL stages a reusable copy without rewriting the bundle', async () => {
  const source = await createSource();
  const stageRoot = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-stage-'));
  try {
    const staged = await prepareDistribution(source, { apiBaseUrl: 'https://run.example.com', stageRoot });
    assert.notEqual(staged, source);
    assert.match(await readFile(path.join(staged, 'config.js'), 'utf8'), /^globalThis\.SANDKASTEN_CONFIG = \{ apiBaseUrl: "https:\/\/run\.example\.com" \};\n$/);
    assert.equal(await readFile(path.join(staged, 'app.js'), 'utf8'), 'content of app.js');
    assert.equal(await readFile(path.join(source, 'config.js'), 'utf8'), "globalThis.SANDKASTEN_CONFIG ??= { apiBaseUrl: '' };\n");

    const again = await prepareDistribution(source, { apiBaseUrl: 'https://other.example.com', stageRoot });
    assert.equal(again, staged, 'repeated launches reuse one stable stage directory');
    assert.match(await readFile(path.join(staged, 'config.js'), 'utf8'), /other\.example\.com/);
    assert.equal((await readdir(stageRoot)).length, 1, 'staging must not accumulate directories');
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(stageRoot, { recursive: true, force: true });
  }
});

test('escapes quotes and rejects newline injection', async () => {
  const source = await createSource();
  const stageRoot = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-stage-'));
  try {
    const staged = await prepareDistribution(source, { apiBaseUrl: 'https://run.example.com/a"b', stageRoot });
    assert.match(await readFile(path.join(staged, 'config.js'), 'utf8'), /a\\"b/);
    await assert.rejects(
      () => prepareDistribution(source, { apiBaseUrl: 'https://x.example.com\nalert(1)', stageRoot }),
      /newline/i,
    );
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(stageRoot, { recursive: true, force: true });
  }
});

test('a content security policy meta tag is inserted after the head opener', () => {
  const html = '<!doctype html><html><HEAD data-x="1"><title>x</title></HEAD><body></body></html>';
  const policy = "default-src 'self'; connect-src http://127.0.0.1:8080?a=1&b=\"2\"";
  const injected = injectContentSecurityPolicy(html, policy);
  const meta = '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src http://127.0.0.1:8080?a=1&amp;b=&quot;2&quot;">';
  assert.ok(injected.includes(`<HEAD data-x="1">\n    ${meta}<title>x</title>`));
  assert.equal(injected.endsWith('</HEAD><body></body></html>'), true);

  assert.throws(() => injectContentSecurityPolicy(42, policy), /must be text/);
  assert.throws(() => injectContentSecurityPolicy(html, 42), /Content-Security-Policy string/);
  assert.throws(() => injectContentSecurityPolicy(html, '   '), /Content-Security-Policy string/);
  assert.throws(() => injectContentSecurityPolicy(html, "default-src 'self'\n<script>"), /markup or newlines/);
  assert.throws(() => injectContentSecurityPolicy('<html><body></body></html>', policy), /no <head>/);
});

test('a content security policy alone stages a copy with the injected document', async () => {
  const source = await createSource();
  const html = '<!doctype html><html><head><script src="./config.js"></script></head><body></body></html>';
  const policy = "default-src 'self'; object-src 'none'";
  await writeFile(path.join(source, 'index.html'), html);
  const stageRoot = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-stage-'));
  try {
    const staged = await prepareDistribution(source, { apiBaseUrl: '', stageRoot, contentSecurityPolicy: policy });
    assert.notEqual(staged, source);
    const stagedHtml = await readFile(path.join(staged, 'index.html'), 'utf8');
    assert.ok(stagedHtml.includes(`<meta http-equiv="Content-Security-Policy" content="${policy}">`));
    assert.equal(await readFile(path.join(source, 'index.html'), 'utf8'), html, 'the shared distribution stays untouched');
    assert.equal(await readFile(path.join(staged, 'config.js'), 'utf8'), "globalThis.SANDKASTEN_CONFIG ??= { apiBaseUrl: '' };\n");

    await assert.rejects(
      () => prepareDistribution(source, { apiBaseUrl: '', stageRoot, contentSecurityPolicy: '   ' }),
      /Content-Security-Policy string/,
    );
    await assert.rejects(
      () => prepareDistribution(source, { apiBaseUrl: '', stageRoot, contentSecurityPolicy: 7 }),
      /Content-Security-Policy string/,
    );
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(stageRoot, { recursive: true, force: true });
  }
});

test('a saved desktop endpoint is normalized, persisted, and outranks the environment', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-endpoint-'));
  const file = path.join(directory, 'api-endpoint.json');
  try {
    assert.equal(await readStoredApiBaseUrl(file), '');
    assert.equal(normalizeDesktopApiBaseUrl('  https://team.example.com/api/ '), 'https://team.example.com/api');
    assert.equal(normalizeDesktopApiBaseUrl(''), '');
    for (const invalid of ['ftp://example.com', 'javascript:alert(1)', 'https://example.com\n/api', 'not a url', 42]) {
      assert.throws(() => normalizeDesktopApiBaseUrl(invalid), /API base URL/i);
    }

    assert.equal(resolveApiBaseUrl({ SANDKASTEN_API_BASE_URL: 'http://127.0.0.1:9000/' }), 'http://127.0.0.1:9000');
    assert.equal(resolveApiBaseUrl({ SANDKASTEN_API_BASE_URL: 'http://env.example.com/' }, 'https://team.example.com/api/'), 'https://team.example.com/api');
    assert.equal(resolveApiBaseUrl({}, 'not-a-url'), '');
    assert.equal(resolveApiBaseUrl({ SANDKASTEN_API_BASE_URL: 7 }, ''), '');

    assert.equal(await writeStoredApiBaseUrl(file, 'https://team.example.com/api/'), 'https://team.example.com/api');
    assert.equal(await readStoredApiBaseUrl(file), 'https://team.example.com/api');
    assert.equal(await writeStoredApiBaseUrl(file, ''), '');
    assert.equal(await readStoredApiBaseUrl(file), '');

    await writeFile(file, '{broken');
    assert.equal(await readStoredApiBaseUrl(file), '');
    await writeFile(file, JSON.stringify({ apiBaseUrl: 'ftp://invalid.example' }));
    assert.equal(await readStoredApiBaseUrl(file), '');
    await assert.rejects(() => writeStoredApiBaseUrl('', 'https://team.example.com'), /store path/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('changing the desktop endpoint rewrites the staged CSP meta tag', async () => {
  const source = await createSource();
  const html = '<!doctype html><html><head><script src="./config.js"></script></head><body></body></html>';
  await writeFile(path.join(source, 'index.html'), html);
  const stageRoot = await mkdtemp(path.join(tmpdir(), 'sandkasten-desktop-stage-'));
  try {
    const initialPolicy = createContentSecurityPolicy({ apiBaseUrl: 'https://first.example.com' });
    const staged = await prepareDistribution(source, { apiBaseUrl: '', stageRoot, contentSecurityPolicy: initialPolicy });
    const stagedIndex = path.join(staged, 'index.html');
    assert.match(await readFile(stagedIndex, 'utf8'), /connect-src [^"]*https:\/\/first\.example\.com/);

    const nextPolicy = createContentSecurityPolicy({ apiBaseUrl: 'https://second.example.com/api' });
    assert.equal(await updateDistributionContentSecurityPolicy(staged, nextPolicy), stagedIndex);
    const updated = await readFile(stagedIndex, 'utf8');
    const escaped = nextPolicy.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    assert.ok(updated.includes(`content="${escaped}"`));
    assert.doesNotMatch(updated, /first\.example\.com/);
    assert.equal((updated.match(/http-equiv="Content-Security-Policy"/g) ?? []).length, 1, 'the meta tag is replaced, not duplicated');
    assert.doesNotMatch(updated, /second\.example\.com\/api/, 'only the endpoint origin enters connect-src');
    assert.equal(await readFile(path.join(source, 'index.html'), 'utf8'), html, 'the shared distribution stays untouched');

    // A document without the injected tag receives one instead of silently
    // losing the policy.
    const injected = replaceContentSecurityPolicyMeta('<html><head></head></html>', nextPolicy);
    assert.ok(injected.includes('http-equiv="Content-Security-Policy"'));
    assert.throws(() => replaceContentSecurityPolicyMeta(42, nextPolicy), /must be text/);
    assert.throws(() => replaceContentSecurityPolicyMeta(html, '  '), /Content-Security-Policy string/);
    await assert.rejects(() => updateDistributionContentSecurityPolicy('', nextPolicy), /distribution directory/);
    await assert.rejects(() => updateDistributionContentSecurityPolicy(staged, 'default-src\n<script>'), /markup or newlines/);
  } finally {
    await rm(source, { recursive: true, force: true });
    await rm(stageRoot, { recursive: true, force: true });
  }
});
