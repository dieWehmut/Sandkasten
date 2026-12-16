// Local (unsandboxed) execution for the desktop app: run a workspace file with
// the toolchain installed on this machine. The remote Sandkasten API stays the
// sandboxed path; this one exists so the desktop workbench can run code without
// a deployed server.
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { resolveWorkspaceEntry, verifyWorkspaceRoot } from './workspace.mjs';

export const DEFAULT_TIMEOUT_MS = 20_000;
export const MAX_TIMEOUT_MS = 120_000;
export const MAX_OUTPUT_BYTES = 1024 * 1024;
export const DEFAULT_PROBE_TIMEOUT_MS = 5_000;

// {file} is the absolute path of the active workspace file; {exe} is the build
// output path for compiled languages.
import { LOCAL_RUNTIMES } from './local-runner-runtimes.mjs';
export { LOCAL_RUNTIMES };

export function resolveLocalPlan(language, options = {}) {
  const runtime = LOCAL_RUNTIMES[language];
  if (!runtime) throw new Error(`Local execution does not support the ${language || 'unknown'} runtime`);
  const filePath = options.filePath;
  if (typeof filePath !== 'string' || filePath === '') throw new Error('a workspace file is required');
  const jobId = typeof options.jobId === 'string' && options.jobId !== '' ? options.jobId : 'run';
  const platform = options.platform ?? process.platform;
  const tmpRoot = options.tmpRoot ?? os.tmpdir();

  const pathApi = platform === 'win32' ? path.win32 : path;
  const base = path.basename(filePath).replace(/\.[^.]+$/, '');
  const executable = pathApi.join(tmpRoot, `sandkasten-local-run-${jobId.replace(/[^\w.-]/g, '_')}`, `${base}${platform === 'win32' ? '.exe' : ''}`);
  const replacements = { '{file}': filePath, '{exe}': executable, '{outdir}': pathApi.dirname(executable), '{base}': base, '{cwd}': options.workDirectory ?? path.dirname(filePath) };
  const replace = (value) => Object.entries(replacements).reduce((text, [key, replacement]) => text.replaceAll(key, replacement), value);
  const substitute = (step) => ({
    command: replace(step.command),
    args: step.args.map((argument) => replace(argument)),
  });
  const run = runtime.run ?? { command: runtime.command, args: runtime.args };

  return {
    language,
    label: runtime.label,
    compile: runtime.compile ? substitute(runtime.compile) : undefined,
    run: substitute(run),
    executable: runtime.compile ? executable : undefined,
    workDirectory: options.workDirectory ?? path.dirname(filePath),
  };
}

export function runtimeForExtension(extension) {
  const normalized = String(extension ?? '').toLowerCase();
  for (const [language, runtime] of Object.entries(LOCAL_RUNTIMES)) {
    if (runtime.extensions.includes(normalized)) return language;
  }
  return '';
}

// In Electron process.execPath is the desktop executable. Helpers must run its
// Node mode, otherwise each probe starts another application and renderer tree.
function nodeHelperEnvironment(command, env) {
  return command === process.execPath ? { ...env, ELECTRON_RUN_AS_NODE: '1' } : env;
}

// A toolchain probe that never exits (a broken shim, a stalled WSL relay, an
// interactive binary) must not block runtime detection: the probe is bounded and
// a timeout simply reports the runtime as unavailable.
function settleAvailability(spawnImpl, command, probe, timeoutMs, env) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child?.kill('SIGKILL');
      } catch {
        // The process already exited.
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      child = spawnImpl(command, probe, { stdio: 'ignore', windowsHide: true, env: nodeHelperEnvironment(command, env) });
    } catch {
      finish(false);
      return;
    }
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

function collect(stream, limit, state) {
  if (!stream) return;
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    if (state.bytes >= limit) {
      state.truncated = true;
      return;
    }
    const remaining = limit - state.bytes;
    const text = chunk.length > remaining ? chunk.slice(0, remaining) : chunk;
    state.text += text;
    state.bytes += Buffer.byteLength(text, 'utf8');
    if (text.length < chunk.length) state.truncated = true;
  });
}

function terminateChild(child, platform, killProcess) {
  if (platform !== 'win32' && child?.pid) {
    try {
      killProcess(-child.pid, 'SIGKILL');
      return;
    } catch {
      // Fall back to the direct child if its process group has already exited.
    }
  }
  try {
    child?.kill('SIGKILL');
  } catch {
    // The process already exited.
  }
}

function runStep(step, { spawnImpl, cwd, timeoutMs, maxOutputBytes, onSpawn, env, platform, killProcess }) {
  return new Promise((resolve, reject) => {
    const stdout = { text: '', bytes: 0, truncated: false };
    const stderr = { text: '', bytes: 0, truncated: false };
    let child;
    try {
      child = spawnImpl(step.command, step.args, { cwd, windowsHide: true, detached: platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: nodeHelperEnvironment(step.command, env) });
    } catch (error) {
      reject(error);
      return;
    }
    onSpawn?.(child);
    collect(child.stdout, maxOutputBytes, stdout);
    collect(child.stderr, maxOutputBytes, stderr);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild(child, platform, killProcess);
    }, timeoutMs);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    child.on('error', (error) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.on('close', (code, signal) => {
      finish({
        code: typeof code === 'number' ? code : undefined,
        signal: typeof signal === 'number' ? signal : undefined,
        stdout: stdout.text,
        stderr: stderr.text,
        truncated: { stdout: stdout.truncated, stderr: stderr.truncated },
        timedOut,
      });
    });
  });
}

export function createLocalRunner(options = {}) {
  const spawnImpl = options.spawnImpl ?? nodeSpawn;
  const killProcess = options.killProcess ?? process.kill.bind(process);
  const env = options.env ? { ...process.env, ...options.env } : process.env;
  const platform = options.platform ?? process.platform;
  const tmpRoot = options.tmpRoot ?? os.tmpdir();
  const maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const activeRuns = new Map();
  let detection;

  async function detect({ refresh = false } = {}) {
    if (detection && !refresh) return detection;
    const entries = await Promise.all(Object.entries(LOCAL_RUNTIMES).map(async ([language, runtime]) => ({
      language,
      label: runtime.label,
      command: runtime.compile?.command ?? runtime.command,
      extensions: [...runtime.extensions],
      available: (await Promise.all([settleAvailability(spawnImpl, runtime.compile?.command ?? runtime.command, runtime.probe, probeTimeoutMs, env), ...(runtime.requirements ?? []).map((command) => settleAvailability(spawnImpl, command, command === 'erl' ? ['-noshell', '-eval', 'halt().'] : ['--version'], probeTimeoutMs, env))])).every(Boolean),
    })));
    detection = entries;
    return detection;
  }

  function timeoutFor(requested) {
    const value = Number(requested);
    if (!Number.isFinite(value) || value <= 0) return defaultTimeoutMs;
    return Math.min(Math.max(Math.trunc(value), 1000), MAX_TIMEOUT_MS);
  }

  async function run(request, context = {}) {
    const root = context.root;
    const jobId = typeof request?.jobId === 'string' && request.jobId !== '' ? request.jobId : `local-${Date.now().toString(36)}`;
    const started = Date.now();
    const relativePath = request?.path;
    const language = request?.language;
    const entry = await resolveWorkspaceEntry(root, relativePath).catch((error) => {
      if (error?.code === 'ENOENT') throw new Error(`workspace file not found: ${relativePath}`);
      throw error;
    });
    const absolute = entry.absolute;
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile()) throw new Error(`workspace file not found: ${relativePath}`);
    const confirmRoot = async () => {
      const current = await verifyWorkspaceRoot(root);
      if (current !== entry.canonicalRoot) throw new Error('workspace root changed since it was opened');
    };

    const plan = resolveLocalPlan(language, { filePath: absolute, jobId, platform, tmpRoot, workDirectory: entry.workingDirectory });
    const timeoutMs = timeoutFor(request?.timeoutMs);
    const state = { canceled: false, child: undefined };
    activeRuns.set(jobId, state);

    const result = {
      jobId,
      status: 'JOB_STATUS_RUNTIME_FAILED',
      language,
      runtime: `local:${language}`,
      stdout: '',
      stderr: '',
      stdoutEncoding: 'utf8',
      stderrEncoding: 'utf8',
      compileStdout: '',
      compileStderr: '',
      compileStdoutEncoding: 'utf8',
      compileStderrEncoding: 'utf8',
      truncated: { stdout: false, stderr: false },
      command: [plan.run.command, ...plan.run.args].join(' '),
      workingDirectory: plan.workDirectory,
    };

    try {
      if (plan.compile) {
        await confirmRoot();
        await mkdir(path.dirname(plan.executable), { recursive: true });
        const compiled = await runStep(plan.compile, { spawnImpl, cwd: plan.workDirectory, timeoutMs, maxOutputBytes, env, platform, killProcess, onSpawn: (child) => { state.child = child; } });
        result.compileStdout = compiled.stdout;
        result.compileStderr = compiled.stderr;
        if (compiled.timedOut) {
          result.status = 'JOB_STATUS_TIME_LIMIT_EXCEEDED';
          result.errorMessage = 'Compilation exceeded the local time limit';
          return result;
        }
        if (compiled.code !== 0) {
          result.status = 'JOB_STATUS_COMPILE_FAILED';
          result.exitCode = compiled.code;
          result.errorMessage = 'Compilation failed';
          return result;
        }
      }

      await confirmRoot();
      const executed = await runStep(plan.run, { spawnImpl, cwd: plan.workDirectory, timeoutMs, maxOutputBytes, env, platform, killProcess, onSpawn: (child) => { state.child = child; } });
      result.stdout = executed.stdout;
      result.stderr = executed.stderr;
      result.truncated = executed.truncated;
      result.exitCode = executed.code;
      result.signal = executed.signal;
      if (state.canceled) {
        result.status = 'JOB_STATUS_CANCELED';
        result.errorMessage = 'Local run canceled';
      } else if (executed.timedOut) {
        result.status = 'JOB_STATUS_TIME_LIMIT_EXCEEDED';
        result.errorMessage = `Local run exceeded the ${Math.round(timeoutMs / 1000)} s time limit`;
      } else if (executed.truncated.stdout || executed.truncated.stderr) {
        result.status = 'JOB_STATUS_OUTPUT_LIMIT_EXCEEDED';
      } else if (executed.code === 0) {
        result.status = 'JOB_STATUS_SUCCEEDED';
      } else {
        result.status = 'JOB_STATUS_RUNTIME_FAILED';
        result.errorMessage = `Process exited with code ${executed.code ?? 'unknown'}`;
      }
      return result;
    } catch (error) {
      if (state.canceled) {
        result.status = 'JOB_STATUS_CANCELED';
        result.errorMessage = 'Local run canceled';
        return result;
      }
      result.status = 'JOB_STATUS_SYSTEM_ERROR';
      result.errorMessage = error instanceof Error ? error.message : String(error);
      return result;
    } finally {
      activeRuns.delete(jobId);
      result.durationMs = Date.now() - started;
      if (plan.executable) await rm(path.dirname(plan.executable), { recursive: true, force: true }).catch(() => {});
    }
  }

  async function stop(jobId) {
    const state = activeRuns.get(jobId);
    if (!state) return false;
    state.canceled = true;
    terminateChild(state.child, platform, killProcess);
    return true;
  }

  async function stopAll() {
    for (const jobId of [...activeRuns.keys()]) await stop(jobId);
  }

  return { detect, run, stop, stopAll, activeRuns };
}