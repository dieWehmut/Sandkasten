import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  desktopBridge,
  isDesktopRuntime,
  type DesktopBridge,
  type WorkspaceRepositoryStatus,
} from '../src/services/desktopBridge';

type BridgeHost = Window & typeof globalThis & { sandkastenDesktop?: unknown };
type PartialBridgeOverride = Partial<Pick<DesktopBridge, 'platform' | 'versions' | 'onMenuCommand'>> & {
  workspace?: Partial<DesktopBridge['workspace']>;
  runner?: Partial<DesktopBridge['runner']>;
};

function completeBridge(): DesktopBridge {
  const repositoryStatus = vi.fn(async (): Promise<WorkspaceRepositoryStatus> => ({
    isRepository: false, branch: '', changes: [], stagedCount: 0, history: [],
  }));
  return {
    platform: 'linux',
    versions: { chrome: 'test', electron: 'test' },
    workspace: {
      openFolder: vi.fn(async () => null),
      root: vi.fn(async () => null),
      list: vi.fn(async () => []),
      read: vi.fn(async () => ''),
      write: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
      createFolder: vi.fn(async () => ({ path: '' })),
      remove: vi.fn(async () => undefined),
      search: vi.fn(async () => ({
        query: '', caseSensitive: false, files: [], fileCount: 0, matchCount: 0, truncated: false,
      })),
      status: repositoryStatus,
      stage: repositoryStatus,
      commit: repositoryStatus,
    },
    runner: {
      detect: vi.fn(async () => []),
      run: vi.fn(async (request) => ({
        jobId: request.jobId,
        status: 'JOB_STATUS_SUCCEEDED',
        language: request.language,
        stdout: '',
        stderr: '',
        stdoutEncoding: 'utf8',
        stderrEncoding: 'utf8',
      })),
      stop: vi.fn(async () => true),
    },
    onMenuCommand: vi.fn(),
  };
}

function installBridge(candidate: unknown): void {
  (window as BridgeHost).sandkastenDesktop = candidate;
}

afterEach(() => {
  delete (window as BridgeHost).sandkastenDesktop;
});

describe('desktop bridge runtime detection', () => {
  test('accepts a complete bridge and agrees with isDesktopRuntime', () => {
    const bridge = completeBridge();
    installBridge(bridge);

    expect(desktopBridge()).toBe(bridge);
    expect(isDesktopRuntime()).toBe(true);
  });

  test.each([
    ['no bridge', undefined],
    ['null', null],
    ['a primitive', 'desktop'],
    ['an empty object', {}],
    ['empty capability objects', { workspace: {}, runner: {} }],
  ])('rejects %s', (_label, candidate) => {
    installBridge(candidate);

    expect(desktopBridge()).toBeUndefined();
    expect(isDesktopRuntime()).toBe(false);
  });

  test.each<[string, PartialBridgeOverride]>([
    ['platform', { platform: undefined }],
    ['versions', { versions: undefined }],
    ['onMenuCommand', { onMenuCommand: undefined }],
    ['workspace.openFolder', { workspace: { openFolder: undefined } }],
    ['workspace.root', { workspace: { root: undefined } }],
    ['workspace.list', { workspace: { list: undefined } }],
    ['workspace.read', { workspace: { read: undefined } }],
    ['workspace.write', { workspace: { write: undefined } }],
    ['workspace.create', { workspace: { create: undefined } }],
    ['workspace.createFolder', { workspace: { createFolder: undefined } }],
    ['workspace.remove', { workspace: { remove: undefined } }],
    ['workspace.search', { workspace: { search: undefined } }],
    ['workspace.status', { workspace: { status: undefined } }],
    ['workspace.stage', { workspace: { stage: undefined } }],
    ['workspace.commit', { workspace: { commit: undefined } }],
    ['runner.detect', { runner: { detect: undefined } }],
    ['runner.run', { runner: { run: undefined } }],
    ['runner.stop', { runner: { stop: undefined } }],
  ])('rejects a partial bridge without %s', (_label, override) => {
    const bridge = {
      ...completeBridge(),
      ...override,
      workspace: { ...completeBridge().workspace, ...override.workspace },
      runner: { ...completeBridge().runner, ...override.runner },
    };
    installBridge(bridge);

    expect(desktopBridge()).toBeUndefined();
    expect(isDesktopRuntime()).toBe(false);
  });

  test('rejects non-function members instead of exposing a throwing bridge', () => {
    installBridge({
      ...completeBridge(),
      workspace: { ...completeBridge().workspace, read: 'not a function' },
      onMenuCommand: {},
    });

    expect(desktopBridge()).toBeUndefined();
    expect(isDesktopRuntime()).toBe(false);
  });
});
