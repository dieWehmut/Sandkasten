import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const workflows = ['verify.yml', 'mobile.yml', 'pages.yml'];
const expectedActions = new Map([
  ['actions/checkout', ['11d5960a326750d5838078e36cf38b85af677262', 'v4']],
  ['actions/setup-node', ['49933ea5288caeca8642d1e84afbd3f7d6820020', 'v4']],
  ['actions/setup-java', ['cf277c60eb25467037889841efdb72551f06f6c3', 'v4']],
  ['actions/setup-go', ['40f1582b2485089dde7abd97c1529aa768e1baff', 'v5']],
  ['actions/upload-artifact', ['ea165f8d65b6e75b540449e92b4886f43607fa02', 'v4']],
  ['actions/download-artifact', ['d3f86a106a0bac45b974a628896c90dbdf5c8093', 'v4']],
  ['actions/configure-pages', ['983d7736d9b0ae728b81ab479565c72886d7745b', 'v5']],
  ['actions/upload-pages-artifact', ['56afc609e74202658d3ffba0e8f6dda462b719fa', 'v3']],
  ['actions/deploy-pages', ['d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e', 'v4']],
  ['android-actions/setup-android', ['be39fa834029ff78f1a44aa3bb0819b8fc2bd8fd', 'v4']],
  ['reactivecircus/android-emulator-runner', ['a421e43855164a8197daf9d8d40fe71c6996bb0d', 'v2']],
]);

function workflowText(name) {
  return readFileSync(path.join(repositoryRoot, '.github', 'workflows', name), 'utf8');
}

test('workflow actions are pinned to reviewed commit SHAs with version comments', () => {
  let references = 0;
  for (const workflow of workflows) {
    const text = workflowText(workflow);
    for (const match of text.matchAll(/^\s*(?:-\s+)?uses:\s+([^@\s]+)@([^\s#]+)(?:\s+#\s+(\S+))?\s*$/gm)) {
      references += 1;
      const [, action, revision, version] = match;
      const expected = expectedActions.get(action);
      assert.ok(expected, `${workflow} uses an action without a reviewed pin: ${action}`);
      assert.match(revision, /^[0-9a-f]{40}$/, `${action} must use a full commit SHA`);
      assert.equal(revision, expected[0], `${action} moved away from its reviewed commit`);
      assert.equal(version, expected[1], `${action} must retain its human-readable version comment`);
    }
  }
  assert.equal(references, 28, 'every external action occurrence must be covered by this contract');
});

test('workflow permissions and pull request trigger remain constrained', () => {
  assert.match(workflowText('verify.yml'), /^permissions:\n  contents: read$/m);
  assert.match(workflowText('mobile.yml'), /^permissions:\n  contents: read$/m);
  assert.match(workflowText('pages.yml'), /^permissions:\n  contents: read\n  pages: write\n  id-token: write$/m);
  for (const workflow of workflows) {
    assert.doesNotMatch(workflowText(workflow), /\bpull_request_target\s*:/);
  }
});

test('checkout steps do not persist repository credentials', () => {
  const expected = new Map([
    ['verify.yml', 3],
    ['mobile.yml', 2],
    ['pages.yml', 1],
  ]);
  const checkoutStep = /uses: actions\/checkout@[0-9a-f]{40} # v4\n\s+with:\n\s+persist-credentials: false/g;
  for (const [workflow, count] of expected) {
    assert.equal(
      (workflowText(workflow).match(checkoutStep) ?? []).length,
      count,
      `${workflow} must disable persisted checkout credentials on every checkout`,
    );
  }
});

test('the mobile Postgres service image is digest-pinned', () => {
  assert.match(
    workflowText('mobile.yml'),
    /^\s+image:\s+postgres:18-bookworm@sha256:e742a2668255221388004f3a42b6150a2103f5054ab3a4a93ae9e4f01e551c35$/m,
  );
});
