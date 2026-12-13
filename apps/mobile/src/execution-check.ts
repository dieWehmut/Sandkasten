import { decodeOutput } from './client';
import type { JobRecord } from './composables/use-remote-control';
import { isTerminal, runState } from './presentation';
import { newProject } from './projects';

// Keep the challenge in the existing job metadata so a restored app can
// verify a fresh GET without saving stdout or touching the user's projects.
const prefix = 'python-check:';
export function executionCheck() {
  const project = newProject('python');
  const input = 'sandkasten-' + project.id.slice(0, 8);
  return {
    ...project, id: prefix + input, name: 'Python 执行验证',
    source: 'print(input().upper())\n', stdin: input + '\n',
  };
}
export function isExecutionCheck(job: JobRecord) {
  return job.projectId.startsWith(prefix) && job.language === 'python';
}
export function checkResult(job: JobRecord) {
  if (!isTerminal(job.status)) return { state: 'pending', label: runState(job.status) };
  if (job.outputReady === false || (job.status === 'JOB_STATUS_SUCCEEDED' && job.stdout === undefined && job.outputReady === undefined)) {
    return { state: 'pending', label: '等待读取输出' };
  }
  if (job.status !== 'JOB_STATUS_SUCCEEDED') return { state: 'failed', label: runState(job.status) };
  const expected = job.projectId.slice(prefix.length).toUpperCase();
  const output = decodeOutput(job.stdout, job.stdoutEncoding);
  if (output.undecodable || job.truncated?.stdout || job.truncated?.stderr ||
      (job.exitCode ?? 0) !== 0 || output.text.replace(/\r?\n$/, '') !== expected) {
    return { state: 'failed', label: '输出与预期不符' };
  }
  return { state: 'passed', label: '验证通过', output: expected };
}
