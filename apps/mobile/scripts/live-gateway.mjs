// Loopback-only Python test adapter for the Android app. Reuse desktop job
// execution, but never start the desktop runner's bare host command.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createLocalRunner } from '../../desktop/src/local-runner.mjs';

const port = process.env.SANDKASTEN_LAN_BACKEND_PORT ?? '18082';
if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
  throw new Error('SANDKASTEN_LAN_BACKEND_PORT must be a decimal port from 1 to 65535');
}
const tokenPath = '/tmp/orchester-sandkasten-android.token';
const token = randomBytes(32).toString('hex');
const maxBytes = 64 * 1024;
const jobs = new Map();
const counters = { submissions: 0, cancellations: 0, reads: 0 };
let active;
process.umask(0o077);

function isolatedPython(root) {
  return [
    '--unshare-all', '--die-with-parent', '--new-session', '--cap-drop', 'ALL',
    '--ro-bind', '/usr/bin/python3', '/usr/bin/python3',
    '--ro-bind', '/usr/bin/prlimit', '/usr/bin/prlimit',
    '--ro-bind', '/usr/lib', '/usr/lib', '--symlink', 'usr/lib', '/lib',
    '--ro-bind', '/lib64', '/lib64',
    ...(root ? ['--ro-bind', root, '/project', '--chdir', '/project'] : ['--chdir', '/']),
    '--remount-ro', '/', '--clearenv', '--setenv', 'LANG', 'C.UTF-8',
    '/usr/bin/prlimit', '--nproc=1', '--as=268435456', '--cpu=30', '--nofile=64',
    '--core=0', '--fsize=0', '--', '/usr/bin/python3', '-BSu',
  ];
}

// Fail before listening if WSL cannot create the isolated environment.
const version = execFileSync('/usr/bin/bwrap', [...isolatedPython(), '--version'],
  { env: {}, timeout: 5000, encoding: 'utf8' }).trim();
const runtime = { language: 'python', version, status: 'active', default_entrypoint: 'main.py' };

function validName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,126}$/.test(name);
}

function validProject({ language, source, entrypoint = 'main.py', args = [], stdin = '', files = [], runTimeoutMs = 0 }) {
  if (language !== 'python' || typeof source !== 'string' || !source.trim() ||
      !validName(entrypoint) || !entrypoint.endsWith('.py') || typeof stdin !== 'string' ||
      !Number.isInteger(runTimeoutMs) || runTimeoutMs < 0 || runTimeoutMs > 30000 ||
      !Array.isArray(args) || args.length > 32 || !args.every(arg => typeof arg === 'string' && !arg.includes('\0')) ||
      !Array.isArray(files) || files.length > 32) return false;
  const names = new Set([entrypoint]);
  for (const file of files) {
    if (!validName(file?.name) || names.has(file.name) || typeof file.content !== 'string' ||
        (file.encoding !== undefined && file.encoding !== 'utf8')) return false;
    names.add(file.name);
  }
  return true;
}

async function execute(job, { source, entrypoint = 'main.py', args = [], stdin = '', files = [], runTimeoutMs }) {
  const runner = createLocalRunner({
    maxOutputBytes: maxBytes,
    spawnImpl(command, paths, options) {
      if (command !== 'python' || paths[0] !== join(root, entrypoint)) throw new Error('Unexpected launch plan');
      const child = spawn('/usr/bin/bwrap', [...isolatedPython(root), '/project/' + entrypoint, ...args],
        { ...options, env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdin.on('error', () => { /* The script can exit without consuming its entire input. */ });
      child.stdin.end(stdin);
      job.status = 'JOB_STATUS_RUNNING';
      // Make flushed output observable while the process is still running.
      child.stdout.on('data', chunk => {
        if (job.stdout.length < maxBytes) job.stdout += chunk.slice(0, maxBytes - job.stdout.length);
      });
      if (job.canceled) queueMicrotask(() => runner.stop(job.jobId));
      return child;
    },
  });
  active = { job, runner };
  let root;
  try {
    root = mkdtempSync(join(process.cwd(), 'project-'));
    for (const file of [{ name: entrypoint, content: source }, ...files]) {
      writeFileSync(join(root, file.name), file.content, { flag: 'wx' });
    }
    const result = await runner.run({ jobId: job.jobId, language: 'python', path: entrypoint, timeoutMs: runTimeoutMs }, { root });
    const { status, stdout, stderr, exitCode, durationMs, truncated, errorMessage } = result;
    Object.assign(job, { status, stdout, stderr, exitCode, durationMs, truncated, errorMessage });
  } catch {
    job.status = 'JOB_STATUS_SYSTEM_ERROR';
    job.errorMessage = 'Cannot launch isolated Python project';
  } finally {
    job.outputReady = true;
    active = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

async function handle(req, res) {
  function send(status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }
  if (req.method === 'GET' && req.url === '/healthz') return send(200, { service: 'android-live', pid: process.pid });
  if (req.headers.authorization !== 'Bearer ' + token) return send(401, { message: 'Unauthorized' });
  if (req.method === 'GET' && req.url === '/v1/runtimes') {
    return send(200, { runtimes: [runtime], testCounters: counters });
  }
  if (req.method === 'POST' && req.url === '/v1/run') {
    counters.submissions++;
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) return send(413, { message: 'Project exceeds 64 KiB' });
      chunks.push(chunk);
    }
    let project;
    try { project = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* Invalid request below. */ }
    if (!project || !validProject(project)) return send(400, { message: 'Use Python, flat text files and a timeout up to 30000 ms' });
    if (active) return send(429, { message: 'Wait for the active test job to finish' });
    const job = { jobId: randomUUID(), language: 'python', status: 'JOB_STATUS_QUEUED', outputReady: false, stdout: '' };
    if (jobs.size >= 32) jobs.delete(jobs.keys().next().value);
    jobs.set(job.jobId, job);
    void execute(job, project);
    return send(202, job);
  }
  const match = /^\/v1\/jobs\/([a-f0-9-]+)(\/cancel)?$/.exec(req.url);
  const job = match && jobs.get(match[1]);
  if (job && req.method === 'GET' && !match[2]) {
    counters.reads++;
    return send(200, job);
  }
  if (job && req.method === 'POST' && match[2]) {
    counters.cancellations++;
    if (active?.job === job) {
      job.canceled = true;
      await active.runner.stop(job.jobId);
      return send(200, { jobId: job.jobId, status: 'JOB_STATUS_CANCELED', outputReady: false });
    }
    return send(200, job);
  }
  send(404, { message: 'Unknown job or route' });
}

const server = createServer({ requestTimeout: 10000 }, (req, res) => {
  handle(req, res).catch(() => res.destroy());
});
server.maxConnections = 16;
server.listen(Number(port), '127.0.0.1', () => {
  if (existsSync(tokenPath)) {
    const info = lstatSync(tokenPath);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600 ||
        !/^[a-f0-9]{64}\n$/.test(readFileSync(tokenPath, 'utf8'))) throw new Error('Unexpected existing test credential file');
  }
  const temp = tokenPath + '.' + randomUUID();
  writeFileSync(temp, token + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temp, tokenPath);
  console.log(`Android live gateway ready on http://127.0.0.1:${port} (${version})`);
});
function stop() {
  server.close();
  server.closeAllConnections();
  if (active) {
    active.job.canceled = true;
    void active.runner.stopAll();
  }
  if (existsSync(tokenPath) && readFileSync(tokenPath, 'utf8').trim() === token) rmSync(tokenPath);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
