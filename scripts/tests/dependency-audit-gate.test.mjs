import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  AUDITED_PACKAGES,
  AUDIT_ARGS,
  auditProductionDependencies,
} from '../dependency-audit-gate.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function cleanReport() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
  };
}

function vulnerableReport() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {
      vue: {
        name: 'vue',
        severity: 'high',
        isDirect: true,
        via: [{
          title: 'Example production advisory',
          url: 'https://example.test/advisories/SA-1',
        }],
      },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
  };
}

function capture() {
  let text = '';
  return {
    stream: { write(chunk) { text += String(chunk); return true; } },
    read() { return text; },
  };
}

test('audits Web, Desktop, and Mobile as production dependency trees', async () => {
  assert.deepEqual(AUDITED_PACKAGES.map(({ directory }) => directory), [
    'apps/web',
    'apps/desktop',
    'apps/mobile',
  ]);
  assert.deepEqual(AUDIT_ARGS, ['audit', '--omit=dev', '--json']);

  const calls = [];
  const stdout = capture();
  const stderr = capture();
  const result = await auditProductionDependencies({
    root: repositoryRoot,
    runAudit: async (directory) => {
      calls.push(directory);
      return { status: 0, signal: null, stdout: JSON.stringify(cleanReport()), stderr: '' };
    },
    stdout: stdout.stream,
    stderr: stderr.stream,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(calls, AUDITED_PACKAGES.map(({ directory }) => path.join(repositoryRoot, directory)));
  assert.equal(stderr.read(), '');
  assert.match(stdout.read(), /PASS: Web \(apps\/web\)/);
  assert.match(stdout.read(), /PASS: Desktop \(apps\/desktop\)/);
  assert.match(stdout.read(), /PASS: Mobile \(apps\/mobile\)/);
  assert.match(stdout.read(), /passed for Web, Desktop, and Mobile/);
});

test('reports each vulnerable package with its advisories and keeps auditing the rest', async () => {
  const calls = [];
  const stdout = capture();
  const stderr = capture();
  const result = await auditProductionDependencies({
    root: repositoryRoot,
    runAudit: async (directory) => {
      calls.push(directory);
      const report = directory.endsWith(`${path.sep}web`) ? vulnerableReport() : cleanReport();
      return { status: directory.endsWith(`${path.sep}web`) ? 1 : 0, signal: null, stdout: JSON.stringify(report), stderr: '' };
    },
    stdout: stdout.stream,
    stderr: stderr.stream,
  });

  assert.equal(result.ok, false);
  assert.equal(calls.length, 3);
  assert.match(stderr.read(), /FAIL: Web \(apps\/web\): 1 production vulnerability/);
  assert.match(stderr.read(), /HIGH vue \(direct\): Example production advisory/);
  assert.match(stderr.read(), /https:\/\/example\.test\/advisories\/SA-1/);
  assert.match(stderr.read(), /failed for Web\n$/);
  assert.match(stdout.read(), /PASS: Desktop/);
  assert.match(stdout.read(), /PASS: Mobile/);
});

test('turns npm execution and malformed-report errors into package failures', async () => {
  const stdout = capture();
  const stderr = capture();
  const result = await auditProductionDependencies({
    root: repositoryRoot,
    runAudit: async (directory) => {
      if (directory.endsWith(`${path.sep}desktop`)) {
        return { status: null, signal: null, stdout: '', stderr: '', error: new Error('npm unavailable') };
      }
      return { status: 1, signal: null, stdout: 'registry response was not JSON', stderr: 'registry unavailable' };
    },
    stdout: stdout.stream,
    stderr: stderr.stream,
  });

  assert.equal(result.ok, false);
  assert.match(stderr.read(), /FAIL: Web \(apps\/web\): npm audit returned invalid JSON/);
  assert.match(stderr.read(), /registry unavailable/);
  assert.match(stderr.read(), /FAIL: Desktop \(apps\/desktop\): unable to run npm audit: npm unavailable/);
  assert.match(stderr.read(), /FAIL: Mobile \(apps\/mobile\): npm audit returned invalid JSON/);
  assert.match(stderr.read(), /failed for Web, Desktop, Mobile/);
});

test('keeps npm JSON errors actionable when the registry summary is blank', async () => {
  const stdout = capture();
  const stderr = capture();
  const result = await auditProductionDependencies({
    root: repositoryRoot,
    runAudit: async (directory) => {
      const report = directory.endsWith(`${path.sep}mobile`)
        ? { error: { code: '', summary: '', detail: '' } }
        : cleanReport();
      return {
        status: directory.endsWith(`${path.sep}mobile`) ? 1 : 0,
        signal: null,
        stdout: JSON.stringify(report),
        stderr: '',
      };
    },
    stdout: stdout.stream,
    stderr: stderr.stream,
  });

  assert.equal(result.ok, false);
  assert.match(stderr.read(), /FAIL: Mobile \(apps\/mobile\): npm audit failed: npm audit exited with status 1/);
});
