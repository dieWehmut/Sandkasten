// The verify workflow has to call things that exist. This repository has no YAML
// dependency, so the file is read as text and every command it runs is resolved
// against the package.json of the directory it runs in. A workflow that drifts
// from the scripts is a red build nobody asked for, and a gate that quietly
// drops a suite is worse than no gate at all.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(appRoot, '..', '..');
const workflowPath = path.join(repositoryRoot, '.github', 'workflows', 'verify.yml');
const gatePath = path.join(repositoryRoot, 'werkzeug', 'quality', 'test.sh');

function workflowText() {
  return readFileSync(workflowPath, 'utf8');
}

function gateText() {
  return readFileSync(gatePath, 'utf8');
}

function jobText(name) {
  const text = workflowText();
  const marker = `  ${name}:\n`;
  const start = text.indexOf(marker);
  assert.notEqual(start, -1, `workflow job ${name} must exist`);
  const bodyStart = start + marker.length;
  const next = text.slice(bodyStart).search(/^  [a-z][\w-]*:\n/m);
  return marker + text.slice(bodyStart, next === -1 ? undefined : bodyStart + next);
}

// `working-directory:` applies to the steps after it until it changes again, and
// a `run:` step is either one line or a block of them. Steps that leave the
// directory unset run from the repository root.
function steps() {
  const found = [];
  let directory = repositoryRoot;
  let block;
  const capture = (text) => {
    const command = /^npm\s+(ci|test|run\s+[\w:.-]+)$/.exec(text.trim());
    if (command) found.push({ directory, command: `npm ${command[1]}` });
    const script = /^bash\s+(\S+)/.exec(text.trim());
    if (script) found.push({ directory, command: `bash ${script[1]}` });
  };
  for (const line of workflowText().split(/\r?\n/)) {
    const working = /^\s+working-directory:\s*(\S+)\s*$/.exec(line);
    if (working) {
      directory = path.resolve(repositoryRoot, working[1]);
      block = undefined;
      continue;
    }
    const run = /^(\s+)run:\s*(.*)$/.exec(line);
    if (run) {
      if (['|', '>'].includes(run[2].trim())) block = { indent: run[1].length };
      else {
        capture(run[2]);
        block = undefined;
      }
      continue;
    }
    if (!block) continue;
    const indented = /^(\s*)(\S.*)$/.exec(line);
    if (!indented || indented[1].length <= block.indent) {
      block = undefined;
      continue;
    }
    capture(indented[2]);
  }
  return found;
}

function manifest(directory) {
  return JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
}

function relative(directory) {
  return path.relative(repositoryRoot, directory).replaceAll('\\', '/');
}

test('the verify workflow exists and gates pull requests on the pinned toolchain', () => {
  assert.equal(existsSync(workflowPath), true, 'the verify workflow must exist');
  const text = workflowText();
  assert.match(text, /^name: Verify$/m);
  // A gate that only runs after the merge is not a gate.
  assert.match(text, /^ {2}pull_request:$/m, 'the workflow must run on pull requests');
  assert.match(text, /^ {4}branches:\n {6}- main$/m, 'the workflow must also run on pushes to main');
  assert.match(text, /runs-on: ubuntu-latest/);
  // The same Node major the Pages workflow and the engines fields require.
  assert.match(text, /node-version: 22\.18\.0/);
  assert.match(text, /^permissions:\n {2}contents: read$/m);
  assert.match(text, /concurrency:\n {2}group: verify-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true/);
});

test('every command the workflow runs is a script of the directory it runs in', () => {
  const commands = steps().filter((step) => step.command.startsWith('npm '));
  assert.ok(commands.length >= 4, `the workflow should run several commands, saw ${commands.length}`);
  const directories = new Set(commands.map((step) => step.directory));
  assert.deepEqual(
    [...directories].sort().map(relative),
    ['apps/cli', 'apps/desktop', 'apps/web'],
  );

  for (const { directory, command } of commands) {
    const name = relative(directory);
    assert.equal(existsSync(path.join(directory, 'package.json')), true, `${name} must be a package`);
    if (command === 'npm ci') {
      // apps/cli has no dependencies, so the workflow must not call npm ci there.
      assert.equal(existsSync(path.join(directory, 'package-lock.json')), true, `${name} must lock its dependencies for npm ci`);
      continue;
    }
    const script = command === 'npm test' ? 'test' : command.replace(/^npm run\s+/, '');
    assert.ok(manifest(directory).scripts?.[script], `${name} must define the ${script} script`);
  }
});

test('every shell script the workflow runs exists in the repository', () => {
  const scripts = steps()
    .filter((step) => step.command.startsWith('bash '))
    .map((step) => step.command.slice('bash '.length));
  for (const expected of [
    'scripts/webui-build-test.sh',
    'scripts/apps-layout-test.sh',
    'scripts/pages-artifact-test.sh',
    'scripts/repository-path-test.sh',
  ]) {
    assert.ok(scripts.includes(expected), `the workflow must run ${expected}, saw: ${scripts.join(', ') || 'none'}`);
  }
  for (const script of scripts) {
    assert.equal(existsSync(path.join(repositoryRoot, script)), true, `${script} must exist`);
  }
});

test('the workflow runs the machine checks, not just the unit suites', () => {
  const machine = steps().filter((step) => step.command === 'npm run verify');
  assert.deepEqual(machine.map((step) => relative(step.directory)), ['apps/desktop']);
  assert.ok(manifest(path.join(repositoryRoot, 'apps', 'desktop')).scripts?.verify, 'npm run verify must exist');
  // The runner has no WSL2, so the workflow has to say that an absent backend is
  // reported as unavailable rather than failing the job.
  assert.match(workflowText(), /unavailable/);
});

test('the workflow drives the built WebUI in a real browser', () => {
  const webui = steps()
    .filter((step) => path.basename(step.directory) === 'web' && step.command.startsWith('npm '))
    .map((step) => step.command);
  assert.ok(
    webui.includes('npm run test:browser'),
    `the WebUI steps must include the browser smoke, saw: ${webui.join(', ') || 'none'}`,
  );
  assert.ok(manifest(path.join(repositoryRoot, 'apps', 'web')).scripts?.['test:browser']);
});

test('the workflow type-checks the WebUI sources and tests', () => {
  const webui = steps()
    .filter((step) => path.basename(step.directory) === 'web' && step.command.startsWith('npm '))
    .map((step) => step.command);
  assert.ok(
    webui.includes('npm run typecheck'),
    `the WebUI steps must include the type check, saw: ${webui.join(', ') || 'none'}`,
  );
  assert.equal(
    manifest(path.join(repositoryRoot, 'apps', 'web')).scripts?.typecheck,
    'tsc --noEmit',
    'the type check must run the compiler over the whole project',
  );
});

test('the quality gate runs the WebUI type check the workflow requires', () => {
  // A green local gate must not hide a red workflow: whenever the workflow
  // type-checks the WebUI, the gate has to run the same compiler pass.
  const workflowChecksTypes = steps().some(
    (step) => path.basename(step.directory) === 'web' && step.command === 'npm run typecheck',
  );
  const gate = gateText();
  const typecheckStep = `run_or_fail "WebUI type diagnostics" bash -c 'cd "$1" && npm run typecheck' bash "$ROOT/apps/web"`;
  const typecheck = gate.indexOf(typecheckStep);
  assert.equal(
    typecheck !== -1,
    workflowChecksTypes,
    'the quality gate must run the WebUI type check whenever the workflow does',
  );

  if (workflowChecksTypes) {
    // The gate reports an absent npm instead of failing, and it keeps the type
    // check with the rest of the WebUI npm steps: after the tests, before the build.
    const unit = gate.indexOf('run_or_fail "WebUI unit tests"');
    const build = gate.indexOf('run_or_fail "WebUI production build"');
    assert.ok(unit !== -1 && build !== -1, 'the gate must still run the WebUI unit tests and build');
    assert.ok(
      unit < typecheck && typecheck < build,
      'the type check must run after the WebUI unit tests and before the production build',
    );
    assert.match(gate, /missing npm "Install the pinned Node\.js major used by the Pages workflow\."/);
  }
});

test('the workflow keeps the distribution contract and the quality gate in step', () => {
  // The gate and the workflow both ship the same four-file payload, so the step
  // that proves the payload is fresh has to be the same script in both.
  assert.match(gateText(), /scripts\/webui-build-test\.sh/);
  const contracts = steps().filter((step) => step.command === 'bash scripts/webui-build-test.sh');
  assert.equal(contracts.length, 1, 'the workflow must run the distribution contract exactly once');
  // The gate rebuilds before it checks, so the workflow tells the script that the
  // build already ran instead of rebuilding a second time.
  assert.match(workflowText(), /SANDKASTEN_BUILD_ALREADY_RUN: '1'/);

  // Every repository contract the gate runs has to run here too.
  const gateContracts = [...gateText().matchAll(/scripts\/([\w-]+-test\.sh)/g)].map((match) => `scripts/${match[1]}`);
  const workflowContracts = steps()
    .filter((step) => step.command.startsWith('bash scripts/'))
    .map((step) => step.command.slice('bash '.length));
  const uncovered = gateContracts.filter((contract) => !workflowContracts.includes(contract));
  assert.deepEqual([...new Set(uncovered)], [], 'the workflow must run every repository contract the gate runs');
});

test('the workflow and quality gate audit every production dependency tree', () => {
  const workflow = workflowText();
  const gate = gateText();
  const auditStep = /- name: Production dependency audit\n\s+run: \|\n(?<body>(?:\s{10,}.+\n?)+)/.exec(workflow);

  assert.ok(auditStep, 'the workflow must run the production dependency audit');
  assert.match(auditStep.groups.body, /node --test scripts\/tests\/dependency-audit-gate\.test\.mjs/);
  assert.match(auditStep.groups.body, /node scripts\/dependency-audit-gate\.mjs/);
  assert.doesNotMatch(auditStep.groups.body, /\bnpm (?:ci|install|audit)\b/, 'the audit gate must reuse committed lockfiles');

  assert.match(gate, /run_or_fail "Dependency audit gate script tests" node --test "\$ROOT\/scripts\/tests\/dependency-audit-gate\.test\.mjs"/);
  assert.match(gate, /run_or_fail "Production dependency audit \(Web, Desktop, Mobile\)" node "\$ROOT\/scripts\/dependency-audit-gate\.mjs"/);
});

test('the machine checks report an absent backend as unavailable, not as a failure', async () => {
  // The isolated backend needs WSL2. Where the launcher is missing the check has
  // to come back unavailable, which is the verdict the workflow relies on.
  const { verifyIsolated, summarize } = await import('../scripts/verify.mjs');
  const report = await verifyIsolated({
    createRunner: () => ({
      detect: async () => ({ available: false, distro: '', pidIsolated: false, networkBlocked: false }),
    }),
  });
  assert.equal(report.status, 'unavailable');
  assert.deepEqual(summarize(report), { ok: 0, unavailable: 1, failed: 0 });
});

test('a runtime that prints the marker passes and one that does not fails', async () => {
  const { runtimeVerdict, RUNTIME_MARKER } = await import('../scripts/verify.mjs');
  assert.deepEqual(
    runtimeVerdict({ status: 'JOB_STATUS_SUCCEEDED', stdout: `${RUNTIME_MARKER}:python\n` }, 'python'),
    { status: 'ok', reason: '' },
  );
  const failed = runtimeVerdict({ status: 'JOB_STATUS_RUNTIME_FAILED', stderr: 'boom\n', errorMessage: 'Process exited with code 1' }, 'python');
  assert.equal(failed.status, 'failed');
  assert.match(failed.reason, /Process exited with code 1/);
});

test('every discovered shell is asked for the marker with its own one-shot flag', async () => {
  const { oneShotArgs, verifyShells, SHELL_MARKER } = await import('../scripts/verify.mjs');
  assert.deepEqual(oneShotArgs({ executable: '/bin/bash', args: ['-l'] }, 'echo x'), ['-l', '-c', 'echo x']);
  assert.deepEqual(oneShotArgs({ executable: 'C:\\Windows\\System32\\cmd.exe', args: ['/d'] }, 'echo x'), ['/d', '/c', 'echo x']);

  const report = await verifyShells({
    discover: async () => [{ id: 'bash', label: 'bash', executable: '/bin/sh', args: [] }],
  });
  assert.equal(report.status, 'ok');
  assert.equal(report.results[0].status, 'ok');
  assert.equal(report.results[0].label, 'bash');
  // The marker is what decides the row, so it is named in the module the test drives.
  assert.ok(SHELL_MARKER.startsWith('SANDKASTEN_'));
});

test('the desktop E2E job builds once and runs both Electron suites under Xvfb', () => {
  const job = jobText('desktop-e2e');
  assert.match(job, /needs: unit/);
  assert.match(job, /runs-on: ubuntu-latest/);
  assert.match(job, /timeout-minutes: 25/);
  assert.match(job, /apps\/web\/package-lock\.json/);
  assert.match(job, /apps\/desktop\/package-lock\.json/);
  assert.equal((job.match(/\bnpm ci\b/g) ?? []).length, 2, 'install each dependency tree once');
  assert.equal((job.match(/\bnpm install\b/g) ?? []).length, 0);
  assert.match(job, /- name: Install WebUI dependencies\n\s+working-directory: apps\/web\n\s+run: npm ci/);
  assert.match(job, /- name: Build WebUI for Electron\n\s+working-directory: apps\/web\n\s+run: npm run build/);
  assert.match(job, /- name: Install desktop dependencies\n\s+working-directory: apps\/desktop\n\s+run: npm ci/);

  const ide = /- name: Run desktop IDE E2E under Xvfb\n(?<body>(?:\s{8,}.+\n?)+)/.exec(job);
  const refinement = /- name: Run desktop refinement E2E under Xvfb\n(?<body>(?:\s{8,}.+\n?)+)/.exec(job);
  assert.ok(ide, 'the real IDE E2E must run');
  assert.ok(refinement, 'the refinement E2E must run');
  assert.doesNotMatch(ide.groups.body, /^\s+if:/m, 'the IDE E2E must not be conditionally skipped');
  assert.doesNotMatch(refinement.groups.body, /^\s+if:/m, 'the refinement E2E must not be conditionally skipped');
  assert.equal((job.match(/timeout --signal=TERM --kill-after=15s 10m/g) ?? []).length, 2);
  assert.equal((job.match(/xvfb-run --auto-servernum/g) ?? []).length, 2);
  assert.equal((job.match(/--server-args="-screen 0 1920x1080x24 -ac"/g) ?? []).length, 2);
  assert.match(ide.groups.body, /npm run e2e /);
  assert.match(refinement.groups.body, /npm run e2e:refinement /);
  assert.match(job, /desktop-ide-e2e\.log/);
  assert.match(job, /desktop-refinement-e2e\.log/);
  assert.match(job, /if: always\(\)\n\s+uses: actions\/upload-artifact@[0-9a-f]{40} # v4/);
  assert.match(job, /\.sandkasten\/desktop-ci/);
  assert.match(job, /tmp\/desktop-\*\.png/);
  assert.match(job, /tmp\/desktop-refinement-e2e\.json/);
  assert.doesNotMatch(job, /continue-on-error:/);
});
