#!/usr/bin/env node

import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const AUDIT_ARGS = Object.freeze(['audit', '--omit=dev', '--json']);
export const AUDITED_PACKAGES = Object.freeze([
  Object.freeze({ label: 'Web', directory: 'apps/web' }),
  Object.freeze({ label: 'Desktop', directory: 'apps/desktop' }),
  Object.freeze({ label: 'Mobile', directory: 'apps/mobile' }),
]);

const scriptRoot = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptRoot, '..');
const severityOrder = new Map([
  ['critical', 0],
  ['high', 1],
  ['moderate', 2],
  ['low', 3],
  ['info', 4],
]);

function write(stream, text = '') {
  stream.write(`${text}\n`);
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function diagnostic(stderr, stdout, error) {
  if (error) return error.message;
  const text = (stderr.trim() || stdout.trim());
  if (!text) return 'npm audit produced no diagnostic output';
  const lines = text.split(/\r?\n/);
  return lines.slice(-20).join('\n');
}

export function parseAuditReport(stdout) {
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error('npm audit returned invalid JSON');
  }
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('npm audit did not return a JSON object');
  }
  return report;
}

function reportVulnerabilities(report) {
  if (!report.vulnerabilities || typeof report.vulnerabilities !== 'object') return [];
  return Object.values(report.vulnerabilities).sort((left, right) => {
    const leftOrder = severityOrder.get(left?.severity) ?? severityOrder.size;
    const rightOrder = severityOrder.get(right?.severity) ?? severityOrder.size;
    return leftOrder - rightOrder || String(left?.name).localeCompare(String(right?.name));
  });
}

function vulnerabilityLine(vulnerability) {
  const severity = String(vulnerability?.severity ?? 'unknown').toUpperCase();
  const name = String(vulnerability?.name ?? 'unknown package');
  const scope = vulnerability?.isDirect ? 'direct' : 'transitive';
  const advisories = Array.isArray(vulnerability?.via)
    ? vulnerability.via.filter((item) => item && typeof item === 'object')
    : [];
  const advisory = advisories.find((item) => item.title) ?? advisories[0];
  if (!advisory) {
    return `  - ${severity} ${name} (${scope})`;
  }
  const title = advisory.title ? `: ${advisory.title}` : '';
  const url = advisory.url ? ` ${advisory.url}` : '';
  return `  - ${severity} ${name} (${scope})${title}${url}`;
}

export function runNpmAudit(directory) {
  return new Promise((resolve) => {
    const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(command, AUDIT_ARGS, {
      cwd: directory,
      env: process.env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ status: null, signal: null, stdout, stderr, error }));
    child.on('close', (status, signal) => finish({ status, signal, stdout, stderr }));
  });
}

export async function auditProductionDependencies({
  root = defaultRoot,
  runAudit = runNpmAudit,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const failures = [];

  for (const pkg of AUDITED_PACKAGES) {
    const directory = path.join(root, pkg.directory);
    const manifestPath = path.join(directory, 'package.json');
    const lockfilePath = path.join(directory, 'package-lock.json');
    write(stdout, `==> ${pkg.label} production dependency audit (${pkg.directory})`);

    if (!existsSync(manifestPath) || !existsSync(lockfilePath)) {
      failures.push({ label: pkg.label, reason: 'missing package.json or package-lock.json' });
      write(stderr, `FAIL: ${pkg.label} (${pkg.directory}): missing package.json or package-lock.json`);
      continue;
    }

    const result = await runAudit(directory);
    if (result.error) {
      failures.push({ label: pkg.label, reason: result.error.message });
      write(stderr, `FAIL: ${pkg.label} (${pkg.directory}): unable to run npm audit: ${result.error.message}`);
      continue;
    }

    let report;
    try {
      report = parseAuditReport(result.stdout);
    } catch (error) {
      failures.push({ label: pkg.label, reason: error.message });
      write(stderr, `FAIL: ${pkg.label} (${pkg.directory}): ${error.message}`);
      write(stderr, diagnostic(result.stderr, result.stdout));
      continue;
    }

    if (report.error) {
      const reported = [report.error.summary, report.error.detail, report.error.code]
        .find((value) => typeof value === 'string' && value.trim() !== '');
      const statusReason = result.status === null
        ? `terminated by ${result.signal ?? 'an unknown signal'}`
        : `exited with status ${result.status}`;
      const reason = reported ?? `npm audit ${statusReason}`;
      failures.push({ label: pkg.label, reason });
      write(stderr, `FAIL: ${pkg.label} (${pkg.directory}): npm audit failed: ${reason}`);
      continue;
    }

    const vulnerabilities = reportVulnerabilities(report);
    if (vulnerabilities.length > 0) {
      failures.push({ label: pkg.label, reason: plural(vulnerabilities.length, 'production vulnerability', 'production vulnerabilities') });
      write(
        stderr,
        `FAIL: ${pkg.label} (${pkg.directory}): ${plural(vulnerabilities.length, 'production vulnerability', 'production vulnerabilities')}`,
      );
      for (const vulnerability of vulnerabilities) write(stderr, vulnerabilityLine(vulnerability));
      continue;
    }

    if (result.status !== 0) {
      const reason = result.status === null
        ? `npm audit terminated by ${result.signal ?? 'an unknown signal'}`
        : `npm audit exited with status ${result.status}`;
      failures.push({ label: pkg.label, reason });
      write(stderr, `FAIL: ${pkg.label} (${pkg.directory}): ${reason}`);
      write(stderr, diagnostic(result.stderr, result.stdout));
      continue;
    }

    write(stdout, `PASS: ${pkg.label} (${pkg.directory}) has no production vulnerabilities`);
  }

  if (failures.length > 0) {
    write(stderr, `production dependency audit failed for ${failures.map(({ label }) => label).join(', ')}`);
    return { ok: false, failures };
  }

  write(stdout, 'production dependency audit passed for Web, Desktop, and Mobile');
  return { ok: true, failures: [] };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const result = await auditProductionDependencies();
  process.exitCode = result.ok ? 0 : 1;
}
