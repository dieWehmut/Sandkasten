import { expect, it } from 'vitest';
import { checkResult, executionCheck, isExecutionCheck } from '../src/execution-check';
import { newProject } from '../src/projects';
import type { JobRecord } from '../src/composables/use-remote-control';

const project = executionCheck();
const job: JobRecord = {
  jobId: 'verify', projectId: project.id, projectName: project.name, language: 'python',
  status: 'JOB_STATUS_SUCCEEDED', stdout: project.stdin.toUpperCase(), exitCode: 0, outputReady: true, submittedAt: 1,
};

it('sends a fresh Python stdin challenge and verifies the returned output after decoding', () => {
  expect(project.source).toBe('print(input().upper())\n');
  expect(project.stdin).toMatch(/^sandkasten-[a-f0-9]{8}\n$/);
  expect(executionCheck().stdin).not.toBe(project.stdin);
  expect(isExecutionCheck(job)).toBe(true);
  expect(isExecutionCheck({ ...job, projectId: newProject('python').id })).toBe(false);
  expect(checkResult(job)).toMatchObject({ state: 'passed', output: project.stdin.trim().toUpperCase() });
  expect(checkResult({ ...job, stdoutEncoding: 'base64', stdout: btoa(job.stdout!) }).state).toBe('passed');
});

it('waits for final output, including after restoring history with no saved stdout', () => {
  expect(checkResult({ ...job, status: 'JOB_STATUS_RUNNING' }).state).toBe('pending');
  expect(checkResult({ ...job, outputReady: false }).state).toBe('pending');
  expect(checkResult({ ...job, outputReady: undefined, stdout: undefined }).state).toBe('pending');
});

it.each([
  { status: 'JOB_STATUS_CANCELED' }, { status: 'JOB_STATUS_RUNTIME_FAILED' },
  { stdout: 'SANDKASTEN\n' }, { stdout: '' }, { stdout: undefined },
  { stdoutEncoding: 'base64', stdout: 'invalid!' }, { exitCode: 1 }, { truncated: { stdout: true } },
])('reports failed verification for %j', change => {
  expect(checkResult({ ...job, ...change }).state).toBe('failed');
});
