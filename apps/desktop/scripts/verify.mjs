#!/usr/bin/env node
// One entry point for the machine checks: the shells this machine offers, the
// local runtimes it has toolchains for, and whether the isolated backend can be
// backed here. Each check reports its own JSON and this script only aggregates.
//
// The contract is the same one the app follows: a toolchain or backend that is
// simply absent is "unavailable", and only something installed but broken
// counts as a failure. That keeps the check meaningful on a GitHub runner, where
// the WSL2-only isolated backend is legitimately absent.
//
//   node scripts/verify.mjs [--json]
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createIsolatedRunner } from '../src/isolated-runner.mjs';
import { createLocalRunner } from '../src/local-runner.mjs';
import { discoverTerminalProfiles } from '../src/terminal-profiles.mjs';

export const SHELL_MARKER = 'SANDKASTEN_SHELL_OK';
export const RUNTIME_MARKER = 'SANDKASTEN_RUNTIME_OK';

// One fixture per runtime that a stock Linux image ships. A runtime whose
// toolchain is missing is reported as unavailable by the runner's own detection,
// so this table only decides what is exercised when the toolchain is there.
export const RUNTIME_FIXTURES = {
  python: { file: 'main.py', source: `print("${RUNTIME_MARKER}:python")\n` },
  javascript: { file: 'main.mjs', source: `console.log("${RUNTIME_MARKER}:javascript");\n` },
  bash: { file: 'main.sh', source: `echo "${RUNTIME_MARKER}:bash"\n` },
  c: { file: 'main.c', source: `#include <stdio.h>\n\nint main(void) { printf("${RUNTIME_MARKER}:c\\n"); return 0; }\n` },
};

const DEFAULT_TIMEOUT_MS = 30_000;

// The profile names an executable by absolute path, and that path uses the host's
// separator, so both are stripped: a Windows profile can be read on a POSIX host.
export function executableName(file) {
  return String(file ?? '').split(/[\\/]/).filter(Boolean).at(-1)?.toLowerCase() ?? '';
}

// Each family takes a different flag to run one command and exit. The profile
// only names its executable, so the flag is chosen from that name.
export function oneShotArgs(profile, command) {
  const name = executableName(profile.executable);
  if (name === 'pwsh' || name === 'pwsh.exe' || name === 'powershell.exe') {
    return [...profile.args, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command];
  }
  if (name === 'cmd.exe') return [...profile.args, '/c', command];
  if (name === 'wsl.exe') return ['-e', 'sh', '-c', command];
  return [...profile.args, '-c', command];
}

function runOnce(executable, args, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let child;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, durationMs: Date.now() - started, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try {
        child?.kill('SIGKILL');
      } catch {
        // Already gone.
      }
      finish({ ok: false, reason: `timed out after ${timeoutMs} ms` });
    }, timeoutMs);
    try {
      child = spawn(executable, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      finish({ ok: false, reason: error instanceof Error ? error.message : String(error) });
      return;
    }
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ ok: false, reason: error.message }));
    child.on('close', (code) => finish({
      ok: code === 0,
      exitCode: code ?? undefined,
      reason: code === 0 ? '' : `exit code ${code}`,
    }));
  });
}

/** Every discovered shell has to run a one-shot command and print the marker. */
export async function verifyShells({ discover = discoverTerminalProfiles, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const profiles = await discover();
  if (!profiles.length) return { status: 'unavailable', reason: 'no shell was discovered', results: [] };
  const results = [];
  for (const profile of profiles) {
    const outcome = await runOnce(profile.executable, oneShotArgs(profile, `echo ${SHELL_MARKER}`), timeoutMs);
    const ok = outcome.ok && outcome.stdout.includes(SHELL_MARKER);
    results.push({
      id: profile.id,
      label: profile.label,
      executable: profile.executable,
      status: ok ? 'ok' : 'failed',
      reason: ok ? '' : outcome.reason || 'the marker did not reach stdout',
      durationMs: outcome.durationMs,
    });
  }
  return { status: results.every((entry) => entry.status === 'ok') ? 'ok' : 'failed', results };
}

/**
 * Every runtime whose toolchain is installed has to run its fixture through the
 * real local runner. The verdict function is exported so a test can check it
 * without a toolchain.
 */
export function runtimeVerdict(result, language) {
  const expected = `${RUNTIME_MARKER}:${language}`;
  if (result?.status === 'JOB_STATUS_SUCCEEDED' && String(result.stdout ?? '').includes(expected)) {
    return { status: 'ok', reason: '' };
  }
  const reason = result?.errorMessage || result?.compileStderr?.trim() || result?.stderr?.trim() || `status ${result?.status ?? 'unknown'}`;
  return { status: 'failed', reason: String(reason).replace(/\s+/g, ' ').slice(0, 200) };
}

export async function verifyRuntimes({ createRunner = createLocalRunner } = {}) {
  const runner = createRunner();
  const detection = await runner.detect();
  const root = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-verify-'));
  const results = [];
  try {
    for (const entry of detection) {
      const fixture = RUNTIME_FIXTURES[entry.language];
      if (!fixture) continue;
      if (!entry.available) {
        results.push({ language: entry.language, label: entry.label, status: 'unavailable', reason: 'toolchain not installed' });
        continue;
      }
      await writeFile(path.join(root, fixture.file), fixture.source);
      const result = await runner.run({ jobId: `verify-${entry.language}`, path: fixture.file, language: entry.language }, { root });
      results.push({ language: entry.language, label: entry.label, ...runtimeVerdict(result, entry.language) });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const covered = results.filter((entry) => entry.status !== 'unavailable');
  if (!covered.length) return { status: 'unavailable', reason: 'no fixture runtime has a toolchain here', results };
  return { status: covered.every((entry) => entry.status === 'ok') ? 'ok' : 'failed', results };
}

/**
 * The isolated backend needs WSL2. Where it cannot be backed it reports itself
 * unavailable, which is not a failure of this machine.
 */
export async function verifyIsolated({ createRunner = createIsolatedRunner } = {}) {
  const runner = createRunner();
  let detection;
  try {
    detection = await runner.detect();
  } catch (error) {
    return { status: 'unavailable', reason: error instanceof Error ? error.message : String(error), results: [] };
  }
  if (!detection?.available) {
    return { status: 'unavailable', reason: 'no WSL2 distro can create the isolation namespaces', results: [] };
  }
  return { status: 'ok', distro: detection.distro, networkBlocked: detection.networkBlocked, results: [] };
}

export const VERIFY_CHECKS = [
  { id: 'shells', label: 'Terminal shells', run: verifyShells },
  { id: 'runtimes', label: 'Local runtimes', run: verifyRuntimes },
  { id: 'isolated', label: 'Isolated backend', run: verifyIsolated },
];

export function summarize(report) {
  const results = Array.isArray(report?.results) ? report.results : [];
  const counts = { ok: 0, unavailable: 0, failed: 0 };
  for (const result of results) {
    if (result.status === 'ok') counts.ok += 1;
    else if (result.status === 'unavailable') counts.unavailable += 1;
    else counts.failed += 1;
  }
  if (!results.length) {
    if (report?.status === 'unavailable') counts.unavailable = 1;
    else if (report?.status === 'ok') counts.ok = 1;
    else counts.failed = 1;
  }
  return counts;
}

export async function verifyAll({ json = false, checks = VERIFY_CHECKS } = {}) {
  const reports = [];
  for (const check of checks) {
    const started = Date.now();
    let report;
    try {
      report = await check.run();
    } catch (error) {
      report = { status: 'failed', reason: error instanceof Error ? error.message : String(error), results: [] };
    }
    const counts = summarize(report);
    const status = report.status === 'unavailable' ? 'unavailable' : counts.failed ? 'failed' : 'ok';
    reports.push({ id: check.id, label: check.label, status, counts, reason: report.reason ?? '', durationMs: Date.now() - started, report });
  }
  const failed = reports.filter((entry) => entry.status === 'failed');
  if (json) {
    process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, checks: reports }, null, 2)}\n`);
  } else {
    for (const entry of reports) {
      const { ok, unavailable, failed: broken } = entry.counts;
      const detail = entry.status === 'unavailable' ? `unavailable (${entry.reason})` : `ok=${ok} unavailable=${unavailable} failed=${broken}`;
      process.stdout.write(`${entry.label}: ${entry.status} — ${detail}\n`);
      for (const result of entry.report.results ?? []) {
        if (result.status === 'ok') continue;
        process.stdout.write(`  ${result.label ?? result.language ?? result.id}: ${result.status} — ${result.reason}\n`);
      }
    }
    process.stdout.write(failed.length ? `verify: ${failed.length} check(s) failed\n` : 'verify: ok\n');
  }
  return reports;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const reports = await verifyAll({ json: process.argv.includes('--json') });
  process.exitCode = reports.some((entry) => entry.status === 'failed') ? 1 : 0;
}
