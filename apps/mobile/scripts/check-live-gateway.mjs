// Exercise the same HTTP paths and JSON fields as RemoteClient. Never print the credential.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const base = 'http://127.0.0.1:18082';
const path = '/tmp/orchester-sandkasten-android.token';
assert.equal(statSync(path).mode & 0o777, 0o600);
const token = readFileSync(path, 'utf8').trim();
assert.equal((await fetch(base + '/v1/runtimes', { redirect: 'error' })).status, 401);
async function request(url, method = 'GET', data, status = 200) {
  const response = await fetch(base + url, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(data), redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, status, method + ' ' + url + ' returned ' + response.status);
  return response.json();
}
const submit = (source, options = {}, status = 202) =>
  request('/v1/run', 'POST', { language: 'python', source, wait: false, ...options }, status);
async function poll({ jobId }, ready = job => job.outputReady) {
  for (let i = 0; i < 100; i++) {
    const job = await request('/v1/jobs/' + jobId);
    assert.equal(job.jobId, jobId);
    if (ready(job)) return job;
    await delay(50);
  }
  assert.fail('Timed out waiting for ' + jobId);
}

const catalog = await request('/v1/runtimes');
assert.equal(catalog.runtimes[0].language, 'python');
await submit('print(0)', { entrypoint: '../invalid.py' }, 400);
await submit('print(0)', { files: [{ name: '../invalid', content: '' }] }, 400);
const nonce = randomUUID();
const success = await poll(await submit(
  'import sys, os\nassert not os.path.exists("/home") and not os.path.exists("/tmp")\n' +
  'assert os.getcwd() == "/project" and not os.access(".", os.W_OK)\n' +
  'print(input().upper(), sys.argv[1], open("message.txt").read())',
  { stdin: 'sandkasten\n', args: [nonce], files: [{ name: 'message.txt', content: '手机' }] }));
assert.equal(success.status, 'JOB_STATUS_SUCCEEDED', success.stderr);
assert.equal(success.stdout, 'SANDKASTEN ' + nonce + ' 手机\n');
assert.equal(success.exitCode, 0);
const failed = await poll(await submit('print('));
assert.equal(failed.status, 'JOB_STATUS_RUNTIME_FAILED');
assert.match(failed.stderr, /SyntaxError/);
const expired = await poll(await submit('import time\ntime.sleep(10)', { runTimeoutMs: 1000 }));
assert.equal(expired.status, 'JOB_STATUS_TIME_LIMIT_EXCEEDED');
const running = await poll(await submit('import time\nprint("started", flush=True)\ntime.sleep(12)\nprint("unexpected")'),
  job => job.status === 'JOB_STATUS_RUNNING' && job.stdout === 'started\n');
await submit('print(0)', {}, 429);
const cancel = await request('/v1/jobs/' + running.jobId + '/cancel', 'POST');
assert.equal(cancel.status, 'JOB_STATUS_CANCELED');
const stopped = await poll(cancel);
assert.equal(stopped.status, 'JOB_STATUS_CANCELED');
assert.equal(stopped.stdout, 'started\n');
const before = (await request('/v1/runtimes')).testCounters;
assert.deepEqual(await poll(success), success);
assert.deepEqual(await poll(stopped), stopped);
const after = (await request('/v1/runtimes')).testCounters;
assert.deepEqual(after, { ...before, reads: before.reads + 2 });
console.log('PASS auth, paths, isolation, stdin/args/file, syntax error, timeout, busy, stop, final output, reconnect');
console.log('Success ' + success.jobId + ' / canceled ' + stopped.jobId);
