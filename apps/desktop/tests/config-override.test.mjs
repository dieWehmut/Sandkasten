import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { injectContentSecurityPolicy, prepareDistribution } from '../src/config-override.mjs';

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
