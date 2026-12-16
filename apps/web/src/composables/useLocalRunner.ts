import { computed, readonly, ref, type ComputedRef, type DeepReadonly, type Ref } from 'vue';
import type { JobResponse } from '../services/sandkastenApi';
import { desktopBridge, type DesktopBridge, type IsolationStatus, type LocalRuntimeInfo } from '../services/desktopBridge';
import { statusCategory } from '../state/status';
import { useRunHistory, type RunHistory, type RunHistoryItem } from './useRunHistory';

// Local execution runs the active workspace file with the toolchains installed
// on this machine. It is only reachable from the Electron desktop build, which
// owns the workspace folder, and it is deliberately unsandboxed: the UI labels
// it as a local run.
export type LocalRunnerPhase = 'unavailable' | 'ready' | 'running' | 'completed' | 'error';

// Languages the isolated backend can drive in the distro. The command names the
// binary inside WSL, which differs from the host names for Python and Node.
export const ISOLATED_LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['python', 'python3'],
  ['javascript', 'node'],
  ['typescript', 'node'],
  ['c', 'gcc'],
  ['cpp', 'g++'],
  ['java', 'java'],
  ['bash', 'bash'],
  ['perl', 'perl'],
]);

export function isolatedCommandFor(language: string): string {
  return ISOLATED_LANGUAGES.get(language) ?? '';
}

export interface LocalRunRequest {
  path: string;
  language: string;
  source: string;
  timeoutMs?: number;
}

export interface LocalRunnerDependencies {
  bridge?: DesktopBridge;
  history?: RunHistory;
}

export interface LocalRunnerController {
  available: ComputedRef<boolean>;
  phase: DeepReadonly<Ref<LocalRunnerPhase>>;
  runtimes: DeepReadonly<Ref<LocalRuntimeInfo[]>>;
  result: DeepReadonly<Ref<JobResponse | undefined>>;
  error: DeepReadonly<Ref<string | undefined>>;
  activeJobId: DeepReadonly<Ref<string | undefined>>;
  isolation: DeepReadonly<Ref<IsolationStatus>>;
  load(): Promise<void>;
  run(request: LocalRunRequest): Promise<void>;
  runIsolated(request: LocalRunRequest): Promise<void>;
  stop(): Promise<void>;
  selectHistoryItem(item: DeepReadonly<RunHistoryItem>): void;
  clearHistorySelection(): void;
  supports(language: string): boolean;
  supportsIsolated(language: string): boolean;
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function newJobId(): string {
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// A completed job is an error phase only for a failing status; warning and
// neutral statuses (time/memory/output limits, canceled) finish the run without
// posing as a request failure.
function phaseForResult(job: JobResponse): LocalRunnerPhase {
  return statusCategory(job.status) === 'danger' ? 'error' : 'completed';
}

export function useLocalRunner(dependencies: LocalRunnerDependencies = {}): LocalRunnerController {
  const bridge = dependencies.bridge ?? desktopBridge();
  const history = dependencies.history ?? useRunHistory(20);
  const phase = ref<LocalRunnerPhase>(bridge ? 'ready' : 'unavailable');
  const runtimes = ref<LocalRuntimeInfo[]>([]);
  const result = ref<JobResponse>();
  const error = ref<string>();
  const activeJobId = ref<string>();
  // Which bridge the active job belongs to, so `stop` cancels the same one.
  let activeBackend: 'local' | 'isolated' = 'local';
  const available = computed(() => bridge !== undefined);
  const isolation = ref<IsolationStatus>({ available: false, distro: '', pidIsolated: false, networkBlocked: false });

  let generation = 0;
  let selectedHistoryJobId: string | undefined;
  let liveResult: JobResponse | undefined;

  function supports(language: string): boolean {
    if (!language) return false;
    return runtimes.value.some((runtime) => runtime.language === language && runtime.available);
  }

  // An isolated run needs the namespace sandbox to be usable *and* the runtime
  // to exist inside the distro, which is a narrower set than the host PATH.
  function supportsIsolated(language: string): boolean {
    if (!language || !isolation.value.available) return false;
    return ISOLATED_LANGUAGES.has(language);
  }

  async function load(): Promise<void> {
    if (!bridge) {
      phase.value = 'unavailable';
      return;
    }
    phase.value = 'ready';
    try {
      runtimes.value = await bridge.runner.detect();
    } catch (cause) {
      error.value = messageFrom(cause);
      phase.value = 'error';
    }
    try {
      isolation.value = bridge.isolated
        ? await bridge.isolated.detect()
        : { available: false, distro: '', pidIsolated: false, networkBlocked: false };
    } catch {
      isolation.value = { available: false, distro: '', pidIsolated: false, networkBlocked: false };
    }
  }

  async function run(request: LocalRunRequest): Promise<void> {
    if (!bridge) {
      error.value = 'Local execution is available in the desktop app.';
      phase.value = 'unavailable';
      return;
    }
    const owner = ++generation;
    const startedAt = new Date().toISOString();
    const jobId = newJobId();
    activeBackend = 'local';
    activeJobId.value = jobId;
    selectedHistoryJobId = undefined;
    liveResult = undefined;
    result.value = undefined;
    error.value = undefined;
    phase.value = 'running';
    try {
      const output = await bridge.runner.run({
        jobId,
        path: request.path,
        language: request.language,
        timeoutMs: request.timeoutMs,
      });
      if (owner !== generation) return;
      const completed = output as unknown as JobResponse;
      liveResult = completed;
      activeJobId.value = undefined;
      if (!selectedHistoryJobId || selectedHistoryJobId === completed.jobId) {
        selectedHistoryJobId = undefined;
        result.value = completed;
        phase.value = phaseForResult(completed);
      } else {
        // Keep the history result the user selected visible while the run that
        // was already in flight completes in the background.
        phase.value = phaseForResult(result.value ?? completed);
      }
      history.add({
        source: request.source,
        language: completed.language || request.language,
        jobId: completed.jobId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: completed.status,
        result: completed,
      });
    } catch (cause) {
      if (owner !== generation) return;
      activeJobId.value = undefined;
      if (!selectedHistoryJobId) {
        result.value = undefined;
        error.value = messageFrom(cause);
        phase.value = 'error';
        return;
      }
      // Keep the history result the user selected visible while the run that
      // was already in flight fails in the background.
      phase.value = result.value ? phaseForResult(result.value) : (bridge ? 'ready' : 'unavailable');
    }
  }

  // The isolated backend reuses this controller's phase, history, and result
  // bookkeeping so the shell renders it exactly like a local run, while the
  // payload itself executes inside the WSL2 namespaces.
  async function runIsolated(request: LocalRunRequest): Promise<void> {
    if (!bridge?.isolated) {
      error.value = 'Isolated execution is available in the desktop app.';
      phase.value = 'unavailable';
      return;
    }
    if (!isolation.value.available) {
      error.value = 'Isolated execution needs WSL2 with a distro that ships unshare.';
      phase.value = 'error';
      return;
    }
    const command = isolatedCommandFor(request.language);
    if (!command) {
      error.value = `Isolated execution does not support ${request.language || 'this runtime'}.`;
      phase.value = 'error';
      return;
    }
    const owner = ++generation;
    const startedAt = new Date().toISOString();
    const jobId = newJobId();
    activeBackend = 'isolated';
    activeJobId.value = jobId;
    selectedHistoryJobId = undefined;
    liveResult = undefined;
    result.value = undefined;
    error.value = undefined;
    phase.value = 'running';
    try {
      const output = await bridge.isolated.run({
        jobId,
        path: request.path,
        language: request.language,
        command,
        args: ['{file}'],
        timeoutMs: request.timeoutMs,
      });
      if (owner !== generation) return;
      const completed = output as unknown as JobResponse;
      liveResult = completed;
      activeJobId.value = undefined;
      if (!selectedHistoryJobId || selectedHistoryJobId === completed.jobId) {
        selectedHistoryJobId = undefined;
        result.value = completed;
        phase.value = phaseForResult(completed);
      } else {
        // Keep the history result the user selected visible while the run that
        // was already in flight completes in the background.
        phase.value = phaseForResult(result.value ?? completed);
      }
      history.add({
        source: request.source,
        language: completed.language || request.language,
        jobId: completed.jobId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: completed.status,
        result: completed,
      });
    } catch (cause) {
      if (owner !== generation) return;
      activeJobId.value = undefined;
      if (!selectedHistoryJobId) {
        result.value = undefined;
        error.value = messageFrom(cause);
        phase.value = 'error';
        return;
      }
      // Keep the history result the user selected visible while the run that
      // was already in flight fails in the background.
      phase.value = result.value ? phaseForResult(result.value) : (bridge ? 'ready' : 'unavailable');
    }
  }

  function selectHistoryItem(item: DeepReadonly<RunHistoryItem>): void {
    selectedHistoryJobId = item.jobId;
    result.value = item.result;
    error.value = undefined;
    // A run in flight keeps its busy phase so Stop remains reachable; once the
    // controller is idle the status bar follows the selected run's status.
    if (!activeJobId.value) phase.value = phaseForResult(item.result);
  }

  function clearHistorySelection(): void {
    if (selectedHistoryJobId === undefined) return;
    selectedHistoryJobId = undefined;
    error.value = undefined;
    if (activeJobId.value) {
      result.value = undefined;
      phase.value = 'running';
      return;
    }
    result.value = liveResult;
    phase.value = liveResult ? phaseForResult(liveResult) : (bridge ? 'ready' : 'unavailable');
  }

  async function stop(): Promise<void> {
    const jobId = activeJobId.value;
    if (!bridge || !jobId) return;
    try {
      if (activeBackend === 'isolated') await bridge.isolated?.stop(jobId);
      else await bridge.runner.stop(jobId);
    } catch (cause) {
      error.value = messageFrom(cause);
    }
  }

  return {
    available,
    phase: readonly(phase),
    runtimes: readonly(runtimes),
    result: readonly(result),
    error: readonly(error),
    activeJobId: readonly(activeJobId),
    isolation: readonly(isolation),
    load,
    run,
    runIsolated,
    stop,
    selectHistoryItem,
    clearHistorySelection,
    supports,
    supportsIsolated,
  };
}
