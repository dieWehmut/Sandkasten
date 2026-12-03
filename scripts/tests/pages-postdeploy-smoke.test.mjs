import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { deployedFileUrl, validateDeployedFile, verifyDeployment } from '../pages-postdeploy-smoke.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = '<script src="./config.js"></script><script type="module" src="./app.js"></script><link href="./styles.css" rel="stylesheet">';
const valid = {
  'index.html': html,
  'config.js': 'globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: "https://api.example.test" };\n',
  'app.js': 'document.querySelector("#app").textContent = "ready";\n',
  'styles.css': ':root { color-scheme: dark; }\n',
};

function snapshotFetch(files, snapshots, requests) {
  let index = 0;
  return async (url) => {
    requests.push(url);
    const file = new URL(url, 'https://example.test').pathname.split('/').at(-1);
    const snapshot = snapshots[Math.min(Math.floor(index / 4), snapshots.length - 1)];
    index += 1;
    return new Response(snapshot[file] ?? '', { status: snapshot.status ?? 200 });
  };
}

test('workflow always runs the public post-deploy check after deployment', async () => {
  const workflow = await readFile(path.join(root, '.github/workflows/pages.yml'), 'utf8');
  assert.match(workflow, /id: deployment\n\s+uses: actions\/deploy-pages@[0-9a-f]{40} # v4/);
  const step = /- name: Verify deployed public Pages URL\n(?<body>(?:\s{8,}.+\n?)+)/.exec(workflow);
  assert.ok(step, 'the deployment job must include an explicit post-deploy step');
  assert.doesNotMatch(step.groups.body, /\bif:/, 'the public smoke must not be conditionally skipped');
  assert.match(step.groups.body, /PAGE_URL: \$\{\{ steps\.deployment\.outputs\.page_url \}\}/);
  assert.match(step.groups.body, /GITHUB_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(step.groups.body, /node scripts\/pages-postdeploy-smoke\.mjs/);
});

test('a project path receives cache-busting URLs for all four runtime assets', async () => {
  const requests = [];
  await verifyDeployment('https://diewehmut.github.io/Sandkasten', valid, {
    deploymentId: 'commit-a',
    fetchImpl: snapshotFetch(valid, [valid], requests),
  });
  assert.equal(requests.length, 4);
  for (const [index, file] of ['index.html', 'config.js', 'app.js', 'styles.css'].entries()) {
    const url = new URL(requests[index]);
    assert.equal(url.pathname, `/Sandkasten/${file}`);
    assert.match(url.searchParams.get('sandkasten-deploy-smoke'), /^commit-a-\d+-1$/);
  }
  assert.equal(deployedFileUrl('https://example.test/Sandkasten/', 'app.js', 'one'), 'https://example.test/Sandkasten/app.js?sandkasten-deploy-smoke=one');
});

test('an old cached snapshot is retried until all four runtime files are fresh', async () => {
  const requests = [];
  const old = { ...valid, 'app.js': '' };
  await verifyDeployment('https://diewehmut.github.io/Sandkasten/', valid, {
    fetchImpl: snapshotFetch(valid, [old, valid], requests),
    retryDelayMs: 0,
  });
  assert.equal(requests.length, 7);
  assert.notEqual(new URL(requests[2]).search, new URL(requests[5]).search);
});

test('a non-empty stale runtime file is retried against the staged payload', async () => {
  const requests = [];
  const stale = { ...valid, 'app.js': 'old cached bundle\n' };
  await verifyDeployment('https://example.test/Sandkasten/', valid, {
    fetchImpl: snapshotFetch(valid, [stale, valid], requests),
    retryDelayMs: 0,
  });
  assert.equal(requests.length, 7);
});

test('HTTP errors and every empty runtime asset produce explicit failures', async () => {
  for (const file of ['index.html', 'config.js', 'app.js', 'styles.css']) {
    const requests = [];
    await assert.rejects(
      verifyDeployment('https://example.test/Sandkasten/', valid, {
        attempts: 1,
        fetchImpl: snapshotFetch({ ...valid, [file]: '' }, [{ ...valid, [file]: '' }], requests),
      }),
      new RegExp(`after 1 attempts: ${file}: must not be empty`),
    );
  }
  await assert.rejects(
    verifyDeployment('https://example.test/Sandkasten/', valid, {
      attempts: 1,
      fetchImpl: snapshotFetch(valid, [{ ...valid, status: 503 }], []),
    }),
    /index\.html: expected HTTP 200, got 503/,
  );
});

test('CLI verifies a real HTTP server and a missing URL exits with a clear error', async () => {
  const requested = [];
  const server = http.createServer((request, response) => {
    const file = new URL(request.url, 'http://localhost').pathname.split('/').at(-1);
    requested.push(file);
    response.writeHead(200, { 'Content-Type': 'text/plain' });
    response.end(valid[file] ?? '');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const fixtureDir = await mkdtemp(path.join(tmpdir(), 'sandkasten-pages-smoke-'));
  await Promise.all(Object.entries(valid).map(([file, text]) => writeFile(path.join(fixtureDir, file), text)));
  try {
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, [path.join(root, 'scripts/pages-postdeploy-smoke.mjs')], {
      cwd: root,
      env: { ...process.env, PAGE_URL: `http://127.0.0.1:${address.port}/Sandkasten/`, GITHUB_SHA: 'commit-a', PAGES_ARTIFACT_DIR: fixtureDir },
    });
    assert.match(stdout, /verified index\.html, config\.js, app\.js, styles\.css/);
    assert.deepEqual(requested, ['index.html', 'config.js', 'app.js', 'styles.css']);
    await assert.rejects(
      run(process.execPath, [path.join(root, 'scripts/pages-postdeploy-smoke.mjs')], { env: { ...process.env, PAGE_URL: '' } }),
      /page URL is required/,
    );
  } finally {
    await rm(fixtureDir, { recursive: true, force: true });
    await promisify(server.close.bind(server))();
  }
});

test('HTML and config must match the public runtime contract', () => {
  assert.throws(() => validateDeployedFile('index.html', html.replace('./config.js', './missing.js')), /relative \.\/config\.js/);
  assert.throws(() => validateDeployedFile('index.html', html.replace('<script src="./config.js"></script>', '')), /relative \.\/config\.js/);
  assert.throws(() => validateDeployedFile('index.html', html.replace('href="./styles.css"', 'href="/styles.css"')), /relative \.\/styles\.css/);
  assert.throws(() => validateDeployedFile('index.html', html.replace('<script src="./config.js"></script><script', '<script').replace('</script><link', '</script><script src="./config.js"></script><link')), /before app\.js/);
  assert.throws(() => validateDeployedFile('config.js', 'globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: 42 };'), /apiBaseUrl assignment/);
});

test('a missing page URL and persistent failures never become a skip', async () => {
  await assert.rejects(verifyDeployment('', valid), /page URL is required/);
  await assert.rejects(verifyDeployment('ftp://example.test/Sandkasten/', valid, { attempts: 1 }), /HTTP or HTTPS/);
  await assert.rejects(
    verifyDeployment('https://example.test/Sandkasten/', valid, {
      attempts: 2,
      retryDelayMs: 0,
      fetchImpl: async () => { throw new TypeError('offline'); },
    }),
    /after 2 attempts: index\.html: request failed \(TypeError: offline\)/,
  );
});
