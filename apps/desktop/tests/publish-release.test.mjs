import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { main, parseArgs, planRelease, resolveNotes } from '../scripts/publish-release.mjs';

test('derives the tag, title, and asset path from the desktop version', () => {
  const plan = planRelease({ version: '0.1.0', repositoryRoot: path.resolve('/srv/sandkasten') });
  assert.equal(plan.tag, 'v0.1.0');
  assert.equal(plan.name, 'Sandkasten 0.1.0');
  assert.deepEqual(plan.files, [
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.1.0-x64-Setup.exe'),
    path.join(path.resolve('/srv/sandkasten'), 'tmp', 'desktop-dist', 'Sandkasten-0.1.0-arm64-Setup.exe'),
  ]);
});

test('prefers a notes file so multiline notes survive shell quoting', () => {
  const readFile = (file) => {
    assert.equal(file, '/tmp/notes.md');
    return 'line one\nline two\n';
  };
  assert.equal(resolveNotes({ notes: 'inline', notesFile: '/tmp/notes.md' }, { readFile }), 'line one\nline two\n');
  assert.equal(resolveNotes({ notes: 'inline' }, { readFile }), 'inline');
  assert.equal(resolveNotes({}, { readFile }), '');
});

test('requires an explicit update flag to replace a published release', () => {
  assert.equal(parseArgs([]).update, false);
  assert.equal(parseArgs(['--update']).update, true);
});

function installerFixture(t, version, architectures = ['x64', 'arm64']) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sandkasten-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const architecture of architectures) {
    const file = path.join(root, 'tmp', 'desktop-dist', `Sandkasten-${version}-${architecture}-Setup.exe`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'installer');
  }
  return root;
}

test('publish verifies every planned architecture before contacting GitHub', async (t) => {
  const root = installerFixture(t, '0.2.0', ['x64']);
  const verified = [];
  let contacted = false;
  await assert.rejects(
    () => main({ repo: 'dieWehmut/Sandkasten' }, {
      environment: { GH_TOKEN: 't' }, version: '0.2.0', root,
      verifyInstaller: async (file) => { verified.push(path.basename(file)); },
      fetchImpl: async () => { contacted = true; },
    }),
    /missing release asset:.*Sandkasten-0\.2\.0-arm64-Setup\.exe/,
  );
  assert.deepEqual(verified, ['Sandkasten-0.2.0-x64-Setup.exe']);
  assert.equal(contacted, false);
});

test('an explicit file preserves the single-architecture publish workflow', async (t) => {
  const root = installerFixture(t, '0.2.0', ['arm64']);
  const installer = planRelease({ version: '0.2.0', repositoryRoot: root }).files[1];
  const verified = [];
  await main({ repo: 'dieWehmut/Sandkasten', files: [installer], dryRun: true }, {
    version: '0.2.0', root,
    verifyInstaller: async (file) => { verified.push(file); },
  });
  assert.deepEqual(verified, [installer]);
});

test('publish checks the tag and never patches an existing release without --update', async (t) => {
  const root = installerFixture(t, '0.2.0');
  const calls = [];
  await assert.rejects(
    () => main({ repo: 'dieWehmut/Sandkasten' }, {
      environment: { GH_TOKEN: 't' }, version: '0.2.0', root,
      verifyInstaller: async () => {},
      fetchImpl: async (url, request) => {
        calls.push({ url, request });
        return new Response(JSON.stringify({ id: 7, tag_name: 'v0.2.0' }), { status: 200 });
      },
    }),
    /already exists.*--update/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.method, undefined);
});

test('publish replaces a colliding asset only through the explicit update flow', async (t) => {
  const root = installerFixture(t, '0.2.0');
  const calls = [];
  const release = {
    id: 7,
    tag_name: 'v0.2.0',
    upload_url: 'https://uploads.github.test/7{?name,label}',
    assets: [{ id: 9, name: 'Sandkasten-0.2.0-x64-Setup.exe' }],
  };
  await main({ repo: 'dieWehmut/Sandkasten', update: true, dryRun: false }, {
    environment: { GH_TOKEN: 't' }, version: '0.2.0', root,
    verifyInstaller: async () => {},
    fetchImpl: async (url, request) => {
      calls.push({ url, request });
      if (request.method === 'POST') for await (const chunk of request.body ?? []) void chunk;
      const status = request.method === 'DELETE' ? 204 : request.method === 'POST' ? 201 : 200;
      return new Response(status === 204 ? null : JSON.stringify({ ...release, name: 'asset', size: 9 }), { status });
    },
  });
  assert.deepEqual(calls.map(({ request }) => request.method), [undefined, 'PATCH', 'DELETE', 'POST', 'POST']);
  assert.equal(calls[2].url, 'https://api.github.com/repos/dieWehmut/Sandkasten/releases/assets/9');
  assert.match(calls[3].url, /Sandkasten-0\.2\.0-x64-Setup\.exe$/);
  assert.match(calls[4].url, /Sandkasten-0\.2\.0-arm64-Setup\.exe$/);
});
