import { describe, expect, test, vi } from 'vitest';
import { useLocalRunner, type LocalRunRequest } from '../src/composables/useLocalRunner';
import { useRunHistory } from '../src/composables/useRunHistory';
import type { DesktopBridge, LocalRunOutput } from '../src/services/desktopBridge';
import { runProblemCounts } from '../src/state/diagnostics';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function request(overrides: Partial<LocalRunRequest> = {}): LocalRunRequest {
  return { path: 'main.py', language: 'python', source: 'print("local")', ...overrides };
}

function output(jobId: string, overrides: Partial<LocalRunOutput> = {}): LocalRunOutput {
  return {
    jobId,
    status: 'JOB_STATUS_SUCCEEDED',
    language: 'python',
    stdout: 'done',
    stderr: '',
    stdoutEncoding: 'utf8',
    stderrEncoding: 'utf8',
    exitCode: 0,
    ...overrides,
  };
}

function harness() {
  const localRun = vi.fn<DesktopBridge['runner']['run']>();
  const localStop = vi.fn<DesktopBridge['runner']['stop']>(async () => true);
  const isolatedRun = vi.fn<NonNullable<DesktopBridge['isolated']>['run']>();
  const isolatedStop = vi.fn<NonNullable<DesktopBridge['isolated']>['stop']>(async () => true);
  const bridge = {
    runner: { detect: vi.fn(async () => []), run: localRun, stop: localStop },
    isolated: {
      detect: vi.fn(async () => ({ available: true, distro: 'Ubuntu', pidIsolated: true, networkBlocked: true })),
      run: isolatedRun,
      stop: isolatedStop,
    },
  } as unknown as DesktopBridge;
  const history = useRunHistory();
  const runner = useLocalRunner({ bridge, history });
  return { runner, history, localRun, localStop, isolatedRun, isolatedStop };
}

describe('useLocalRunner', () => {
  test('does not let an older completion overwrite the latest run or its history', async () => {
    const older = deferred<LocalRunOutput>();
    const latest = deferred<LocalRunOutput>();
    const { runner, history, localRun } = harness();
    localRun.mockReturnValueOnce(older.promise).mockReturnValueOnce(latest.promise);

    const olderRun = runner.run(request({ path: 'old.py', source: 'old source' }));
    const olderJobId = runner.activeJobId.value!;
    const latestRun = runner.run(request({ path: 'new.py', source: 'new source' }));
    const latestJobId = runner.activeJobId.value!;
    expect(latestJobId).not.toBe(olderJobId);
    expect(localRun.mock.calls.map(([runRequest]) => runRequest.jobId)).toEqual([olderJobId, latestJobId]);

    const latestOutput = output(latestJobId, { stdout: 'latest output' });
    latest.resolve(latestOutput);
    await latestRun;
    expect(runner.result.value).toEqual(latestOutput);
    expect(runner.activeJobId.value).toBeUndefined();
    expect(history.history.value).toHaveLength(1);

    older.resolve(output(olderJobId, { stdout: 'stale output' }));
    await olderRun;
    expect(runner.result.value).toEqual(latestOutput);
    expect(runner.phase.value).toBe('completed');
    expect(runner.activeJobId.value).toBeUndefined();
    expect(history.history.value).toHaveLength(1);
    expect(history.history.value[0]).toMatchObject({
      source: 'new source',
      jobId: latestJobId,
      result: latestOutput,
    });
  });

  test('stops the active local or isolated backend and never stops a completed job', async () => {
    const localPending = deferred<LocalRunOutput>();
    const isolatedPending = deferred<LocalRunOutput>();
    const { runner, localRun, localStop, isolatedRun, isolatedStop } = harness();
    localRun.mockReturnValueOnce(localPending.promise);
    isolatedRun.mockReturnValueOnce(isolatedPending.promise);
    await runner.load();

    await runner.stop();
    expect(localStop).not.toHaveBeenCalled();
    expect(isolatedStop).not.toHaveBeenCalled();

    const local = runner.run(request());
    const localJobId = runner.activeJobId.value!;
    await runner.stop();
    expect(localStop).toHaveBeenCalledExactlyOnceWith(localJobId);
    expect(isolatedStop).not.toHaveBeenCalled();
    localPending.resolve(output(localJobId));
    await local;

    const isolated = runner.runIsolated(request({ language: 'javascript' }));
    const isolatedJobId = runner.activeJobId.value!;
    await runner.stop();
    expect(isolatedStop).toHaveBeenCalledExactlyOnceWith(isolatedJobId);
    expect(localStop).toHaveBeenCalledTimes(1);
    isolatedPending.resolve(output(isolatedJobId, { language: 'javascript' }));
    await isolated;

    await runner.stop();
    expect(localStop).toHaveBeenCalledTimes(1);
    expect(isolatedStop).toHaveBeenCalledTimes(1);
  });

  test('clears the active job when either backend rejects and does not record the failure as a completion', async () => {
    const { runner, history, localRun, localStop, isolatedRun, isolatedStop } = harness();
    localRun.mockRejectedValueOnce(new Error('local process failed'));
    isolatedRun.mockRejectedValueOnce(new Error('isolated process failed'));
    await runner.load();

    await runner.run(request());
    expect(runner.activeJobId.value).toBeUndefined();
    expect(runner.phase.value).toBe('error');
    expect(runner.error.value).toBe('local process failed');
    expect(runner.result.value).toBeUndefined();

    await runner.runIsolated(request({ language: 'javascript' }));
    expect(runner.activeJobId.value).toBeUndefined();
    expect(runner.phase.value).toBe('error');
    expect(runner.error.value).toBe('isolated process failed');
    expect(runner.result.value).toBeUndefined();

    await runner.stop();
    expect(localStop).not.toHaveBeenCalled();
    expect(isolatedStop).not.toHaveBeenCalled();
    expect(history.history.value).toEqual([]);
  });

  test('inserts local and isolated completions newest first with their source and returned result', async () => {
    const { runner, history, localRun, isolatedRun } = harness();
    const localOutput = output('local-result', { stdout: 'local output' });
    const isolatedOutput = output('isolated-result', {
      language: '',
      status: 'JOB_STATUS_RUNTIME_FAILED',
      errorMessage: 'isolated failure',
    });
    localRun.mockResolvedValueOnce(localOutput);
    isolatedRun.mockResolvedValueOnce(isolatedOutput);
    await runner.load();

    await runner.run(request({ source: 'local source', timeoutMs: 4000 }));
    await runner.runIsolated(request({
      path: 'main.js',
      language: 'javascript',
      source: 'isolated source',
      timeoutMs: 7000,
    }));

    expect(history.history.value).toHaveLength(2);
    expect(history.history.value[0]).toMatchObject({
      source: 'isolated source',
      language: 'javascript',
      jobId: 'isolated-result',
      status: 'JOB_STATUS_RUNTIME_FAILED',
      result: isolatedOutput,
    });
    expect(history.history.value[1]).toMatchObject({
      source: 'local source',
      language: 'python',
      jobId: 'local-result',
      status: 'JOB_STATUS_SUCCEEDED',
      result: localOutput,
    });
    for (const item of history.history.value) {
      expect(Date.parse(item.startedAt)).not.toBeNaN();
      expect(Date.parse(item.completedAt)).not.toBeNaN();
    }
  });

  test('keeps completed warning and neutral statuses out of requestError', async () => {
    const { runner, history, localRun, isolatedRun } = harness();
    const timeout = output('timeout-job', {
      status: 'JOB_STATUS_TIME_LIMIT_EXCEEDED',
      errorMessage: 'time limit exceeded',
    });
    const canceled = output('canceled-job', {
      language: 'javascript',
      status: 'JOB_STATUS_CANCELED',
      errorMessage: 'canceled by user',
    });
    const failed = output('failed-job', {
      status: 'JOB_STATUS_RUNTIME_FAILED',
      errorMessage: 'runtime failure',
    });
    localRun.mockResolvedValueOnce(timeout).mockResolvedValueOnce(failed);
    isolatedRun.mockResolvedValueOnce(canceled);
    await runner.load();

    await runner.run(request());
    expect(runner.result.value).toEqual(timeout);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');
    expect(runProblemCounts(runner.result.value, runner.error.value)).toEqual({ errors: 0, warnings: 1 });

    await runner.runIsolated(request({ language: 'javascript' }));
    expect(runner.result.value).toEqual(canceled);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');
    expect(runProblemCounts(runner.result.value, runner.error.value)).toEqual({ errors: 0, warnings: 0 });

    await runner.run(request());
    expect(runner.result.value).toEqual(failed);
    // Only a thrown request failure becomes requestError; the job's own
    // errorMessage stays on the result and is counted by its status.
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('error');
    expect(runProblemCounts(runner.result.value, runner.error.value)).toEqual({ errors: 1, warnings: 0 });

    expect(history.history.value.map((item) => item.status)).toEqual([
      'JOB_STATUS_RUNTIME_FAILED',
      'JOB_STATUS_CANCELED',
      'JOB_STATUS_TIME_LIMIT_EXCEEDED',
    ]);
  });

  test('selects a history item for the local or isolated view and restores the live result when cleared', async () => {
    const { runner, history, localRun, isolatedRun } = harness();
    const first = output('local-first', { stdout: 'first output' });
    const second = output('local-second', { stdout: 'second output' });
    const isolatedFailure = output('isolated-failure', {
      language: 'javascript',
      status: 'JOB_STATUS_RUNTIME_FAILED',
      errorMessage: 'isolated failure',
    });
    localRun.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    isolatedRun.mockResolvedValueOnce(isolatedFailure);
    await runner.load();

    await runner.run(request({ source: 'first source' }));
    await runner.run(request({ source: 'second source' }));
    await runner.runIsolated(request({ language: 'javascript', source: 'isolated source' }));
    expect(history.history.value).toHaveLength(3);

    const firstItem = history.history.value.find((item) => item.jobId === 'local-first')!;
    runner.selectHistoryItem(firstItem);
    expect(runner.result.value).toEqual(first);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');

    const failedItem = history.history.value.find((item) => item.jobId === 'isolated-failure')!;
    runner.selectHistoryItem(failedItem);
    expect(runner.result.value).toEqual(isolatedFailure);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('error');
    expect(runProblemCounts(runner.result.value, runner.error.value)).toEqual({ errors: 1, warnings: 0 });

    runner.selectHistoryItem(firstItem);
    expect(runner.result.value).toEqual(first);
    runner.clearHistorySelection();
    expect(runner.result.value).toEqual(isolatedFailure);
    expect(runner.phase.value).toBe('error');
  });

  test('keeps a selected history result while an active local run completes', async () => {
    const pending = deferred<LocalRunOutput>();
    const { runner, history, localRun } = harness();
    const older = output('older-job', { stdout: 'older' });
    localRun.mockResolvedValueOnce(older).mockReturnValueOnce(pending.promise);
    await runner.load();
    await runner.run(request({ source: 'older source' }));

    const latestRun = runner.run(request({ source: 'newer source' }));
    runner.selectHistoryItem(history.history.value[0]);
    expect(runner.result.value).toEqual(older);
    expect(runner.phase.value).toBe('running');

    const newer = output('newer-job', { stdout: 'newer' });
    pending.resolve(newer);
    await latestRun;
    expect(runner.result.value).toEqual(older);
    expect(runner.phase.value).toBe('completed');
    expect(history.history.value[0].jobId).toBe('newer-job');

    runner.clearHistorySelection();
    expect(runner.result.value).toEqual(newer);
    expect(runner.phase.value).toBe('completed');
  });

  test('does not surface a background local failure on the selected history view', async () => {
    const pending = deferred<LocalRunOutput>();
    const { runner, history, localRun } = harness();
    const older = output('older-job', { stdout: 'older' });
    localRun.mockResolvedValueOnce(older).mockReturnValueOnce(pending.promise);
    await runner.load();
    await runner.run(request({ source: 'older source' }));

    const latestRun = runner.run(request({ source: 'failing source' }));
    runner.selectHistoryItem(history.history.value[0]);
    expect(runner.result.value).toEqual(older);
    expect(runner.phase.value).toBe('running');

    pending.reject(new Error('background local failure'));
    await latestRun;
    expect(runner.result.value).toEqual(older);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');
    expect(runner.activeJobId.value).toBeUndefined();

    runner.clearHistorySelection();
    expect(runner.result.value).toBeUndefined();
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('ready');
  });

  test('does not surface a background isolated failure on the selected history view', async () => {
    const pending = deferred<LocalRunOutput>();
    const { runner, history, isolatedRun } = harness();
    const older = output('older-isolated', { language: 'javascript', stdout: 'older' });
    isolatedRun.mockResolvedValueOnce(older).mockReturnValueOnce(pending.promise);
    await runner.load();
    await runner.runIsolated(request({ language: 'javascript', source: 'older source' }));

    const latestRun = runner.runIsolated(request({ language: 'javascript', source: 'failing source' }));
    runner.selectHistoryItem(history.history.value[0]);
    expect(runner.result.value).toEqual(older);
    expect(runner.phase.value).toBe('running');

    pending.reject(new Error('background isolated failure'));
    await latestRun;
    expect(runner.result.value).toEqual(older);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');
    expect(runner.activeJobId.value).toBeUndefined();

    runner.clearHistorySelection();
    expect(runner.result.value).toBeUndefined();
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('ready');
  });

  test('clears a stale error when the history selection is cleared', async () => {
    const pending = deferred<LocalRunOutput>();
    const { runner, history, localRun, localStop } = harness();
    const older = output('older-job', { stdout: 'older' });
    localRun.mockResolvedValueOnce(older).mockReturnValueOnce(pending.promise);
    localStop.mockRejectedValueOnce(new Error('stop failed'));
    await runner.load();
    await runner.run(request({ source: 'older source' }));

    const latestRun = runner.run(request({ source: 'newer source' }));
    runner.selectHistoryItem(history.history.value[0]);
    await runner.stop();
    expect(runner.error.value).toBe('stop failed');

    runner.clearHistorySelection();
    expect(runner.error.value).toBeUndefined();
    expect(runner.result.value).toBeUndefined();
    expect(runner.phase.value).toBe('running');

    const newer = output('newer-job', { stdout: 'newer' });
    pending.resolve(newer);
    await latestRun;
    expect(runner.result.value).toEqual(newer);
    expect(runner.error.value).toBeUndefined();
    expect(runner.phase.value).toBe('completed');
  });
});
