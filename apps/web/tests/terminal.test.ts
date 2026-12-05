import { afterEach, describe, expect, test, vi } from 'vitest';
import { TERMINAL_FONT_SIZE, useTerminal } from '../src/composables/useTerminal';
import type { TerminalBridge } from '../src/services/desktopBridge';

const mocks = vi.hoisted(() => ({ terminals: [] as any[], fits: [] as any[] }));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; rows = 24; options: any = {}; element?: HTMLElement;
  input = (_data: string) => {}; resized = (_size: { cols: number; rows: number }) => {};
  write = vi.fn(); dispose = vi.fn(); focus = vi.fn(); refresh = vi.fn();
  loadAddon = vi.fn(); attachCustomKeyEventHandler = vi.fn();
  constructor(options: any) { this.options = options; mocks.terminals.push(this); }
  open(host: HTMLElement) { this.element = document.createElement('div'); host.append(this.element); }
  onData(handler: any) { this.input = handler; return { dispose: vi.fn() }; }
  onResize(handler: any) { this.resized = handler; return { dispose: vi.fn() }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  fit = vi.fn(); constructor() { mocks.fits.push(this); }
} }));

function fakeBridge() {
  let data = (_event: { id: string; data: string }) => {};
  let exit = (_event: { id: string; exitCode: number }) => {};
  const offData = vi.fn(); const offExit = vi.fn(); let count = 0;
  const bridge = {
    profiles: vi.fn(async () => [{ id: 'pwsh', label: 'PowerShell', isDefault: true }, { id: 'cmd', label: 'Command Prompt' }]),
    create: vi.fn(async ({ profileId }: { profileId?: string }) => ({ id: `s${++count}`, profileId: profileId ?? 'pwsh', title: profileId ?? 'PowerShell', cwd: 'C:\\workspace' })),
    attach: vi.fn(async (id: string) => { data({ id, data: 'initial prompt> ' }); }),
    write: vi.fn(async () => {}), resize: vi.fn(async () => {}), close: vi.fn(async () => {}),
    setFocused: vi.fn(async (_focused: boolean) => {}),
    onData: vi.fn((handler) => { data = handler; return offData; }),
    onExit: vi.fn((handler) => { exit = handler; return offExit; }),
  } satisfies TerminalBridge;
  return { bridge, offData, offExit, data: (id: string, text: string) => data({ id, data: text }), exit: (id: string, exitCode: number) => exit({ id, exitCode }) };
}

afterEach(() => { mocks.terminals.length = 0; mocks.fits.length = 0; });

describe('app-owned terminal sessions', () => {
  test('discovers actual profiles and installs the buffer before attach replays the prompt', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge);
    await terminal.loadProfiles(); await terminal.create('cmd');
    expect(terminal.profiles.value.map((profile) => profile.id)).toEqual(['pwsh', 'cmd']);
    expect(host.bridge.create).toHaveBeenCalledWith({ profileId: 'cmd', cols: 80, rows: 24 });
    expect(mocks.terminals[0].write).toHaveBeenCalledWith('initial prompt> ');
    expect(terminal.sessions.value[0]).toMatchObject({ id: 's1', cwd: 'C:\\workspace' });
    expect(host.bridge.attach).toHaveBeenCalledWith('s1');
    await terminal.dispose();
  });

  test('shares deferred profile discovery across concurrent first sessions', async () => {
    const host = fakeBridge();
    let resolveProfiles!: (profiles: Array<{ id: string; label: string; isDefault?: boolean }>) => void;
    host.bridge.profiles.mockImplementationOnce(() => new Promise((resolve) => { resolveProfiles = resolve; }));
    const terminal = useTerminal(host.bridge);

    const first = terminal.create();
    const second = terminal.create();
    expect(host.bridge.profiles).toHaveBeenCalledOnce();

    resolveProfiles([{ id: 'pwsh', label: 'PowerShell', isDefault: true }]);
    await Promise.all([first, second]);

    expect(terminal.profiles.value).toEqual([{ id: 'pwsh', label: 'PowerShell', isDefault: true }]);
    expect(host.bridge.create).toHaveBeenCalledTimes(2);
    await terminal.dispose();
  });

  test('does not block a session when profile discovery fails, and retries next time', async () => {
    const host = fakeBridge();
    host.bridge.profiles.mockRejectedValueOnce(new Error('profile discovery failed'));
    const terminal = useTerminal(host.bridge);

    await terminal.create();
    expect(terminal.error.value).toContain('profile discovery failed');
    expect(terminal.sessions.value).toHaveLength(1);

    await terminal.create();
    expect(host.bridge.profiles).toHaveBeenCalledTimes(2);
    expect(terminal.profiles.value.map((profile) => profile.id)).toEqual(['pwsh', 'cmd']);
    await terminal.dispose();
  });

  test('does not let a late profile failure hide the primary session error', async () => {
    const host = fakeBridge();
    let rejectProfiles!: (cause: Error) => void;
    host.bridge.profiles.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectProfiles = reject; }));
    host.bridge.create.mockRejectedValueOnce(new Error('session failed'));
    const terminal = useTerminal(host.bridge);

    const loading = terminal.loadProfiles();
    await terminal.create();
    expect(terminal.error.value).toBe('session failed');

    rejectProfiles(new Error('profile discovery failed'));
    await loading;
    expect(terminal.error.value).toBe('session failed');
    await terminal.dispose();
  });

  test('drops a late profile result after disposal', async () => {
    const host = fakeBridge();
    let resolveProfiles!: (profiles: Array<{ id: string; label: string; isDefault?: boolean }>) => void;
    host.bridge.profiles.mockImplementationOnce(() => new Promise((resolve) => { resolveProfiles = resolve; }));
    const terminal = useTerminal(host.bridge);

    const loading = terminal.loadProfiles();
    await terminal.dispose();
    resolveProfiles([{ id: 'pwsh', label: 'PowerShell', isDefault: true }]);
    await loading;

    expect(terminal.profiles.value).toEqual([]);
    expect(host.offData).toHaveBeenCalledOnce();
    expect(host.offExit).toHaveBeenCalledOnce();
  });

  test('uses the reference terminal type size', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    // The reference registers `terminal.integrated.fontSize` with a platform
    // default of `gt ? 12 : 14`, where `gt` is `platform === 'darwin'`. On Windows
    // that is 14. No stylesheet rule sets the terminal's type — xterm applies the
    // option inline — so this option is the only place the value lives.
    expect(mocks.terminals[0].options.fontSize).toBe(14);
    expect(TERMINAL_FONT_SIZE).toBe(14);
    await terminal.dispose();
  });

  test('leaves bracketed paste control sequences to the terminal emulator', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    expect(mocks.terminals[0].options.ignoreBracketedPasteMode).toBe(true);
    await terminal.dispose();
  });

  test('forwards real keyboard bytes including interrupt and fitted resize to the PTY', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    mocks.terminals[0].input('echo hello\r'); mocks.terminals[0].input('\x03');
    mocks.terminals[0].resized({ cols: 104, rows: 32 });
    expect(host.bridge.write.mock.calls).toEqual([[{ id: 's1', data: 'echo hello\r' }], [{ id: 's1', data: '\x03' }]]);
    expect(host.bridge.resize).toHaveBeenCalledWith({ id: 's1', cols: 104, rows: 32 });
    await terminal.dispose();
  });

  test('retains buffers and detached xterm elements across panel, setup, output and responsive remounts', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    const first = document.createElement('div'); const second = document.createElement('div');
    terminal.mount('s1', first); const element = first.firstElementChild;
    terminal.unmount('s1'); terminal.showOutput(); host.data('s1', 'hidden output');
    terminal.mount('s1', second); terminal.show();
    expect(second.firstElementChild).toBe(element);
    expect(mocks.terminals).toHaveLength(1);
    expect(mocks.terminals[0].write).toHaveBeenCalledWith('hidden output');
    expect(host.bridge.close).not.toHaveBeenCalled();
    await terminal.dispose();
  });

  test('creates split panes, switches sessions, closes only requested shells and cleans app subscriptions', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge);
    await terminal.create('cmd'); await terminal.split();
    expect(terminal.visibleIds.value).toEqual(['s1', 's2']);
    expect(host.bridge.create.mock.calls[1][0].profileId).toBe('cmd');
    await terminal.create('pwsh'); terminal.select('s1');
    expect(terminal.activeId.value).toBe('s1');
    await terminal.close('s1');
    expect(host.bridge.close).toHaveBeenCalledWith('s1');
    expect(terminal.sessions.value.map((item) => item.id)).toEqual(['s2', 's3']);
    expect(mocks.terminals[0].dispose).toHaveBeenCalledOnce();
    await terminal.dispose();
    expect(host.offData).toHaveBeenCalledOnce(); expect(host.offExit).toHaveBeenCalledOnce();
    expect(host.bridge.close).toHaveBeenCalledTimes(3);
  });

  test('preserves exited output and stops writing to exited processes', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    host.exit('s1', 7); mocks.terminals[0].input('ignored');
    expect(terminal.sessions.value[0].exitCode).toBe(7);
    expect(host.bridge.write).not.toHaveBeenCalled();
    expect(mocks.terminals[0].dispose).not.toHaveBeenCalled();
    await terminal.dispose();
  });

  test.each([0, 7])('closes the retained tab after exit %i even when the host no longer owns the session', async (exitCode) => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    host.exit('s1', exitCode);
    // The main process removes a naturally exited PTY before forwarding onExit.
    host.bridge.close.mockRejectedValue(new Error('Unknown terminal session'));
    await terminal.close('s1');
    expect(terminal.sessions.value).toEqual([]);
    expect(terminal.visibleIds.value).toEqual([]);
    expect(terminal.activeId.value).toBe('');
    expect(terminal.error.value).toBe('');
    expect(host.bridge.close).not.toHaveBeenCalled();
    expect(mocks.terminals[0].dispose).toHaveBeenCalledOnce();
    await terminal.dispose();
  });

  test('finishes closing a tab when natural exit wins the pending close IPC race', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    let rejectClose!: (error: Error) => void;
    host.bridge.close.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectClose = reject; }));
    const closing = terminal.close('s1');
    host.exit('s1', 0);
    rejectClose(new Error('Unknown terminal session'));
    await closing;
    expect(terminal.sessions.value).toEqual([]);
    expect(terminal.error.value).toBe('');
    expect(host.bridge.close).toHaveBeenCalledTimes(1);
    expect(mocks.terminals[0].dispose).toHaveBeenCalledOnce();
    await terminal.dispose();
  });

  test('preserves the live session and reports an actual host close failure', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    host.bridge.close.mockRejectedValueOnce(new Error('Close denied'));
    await terminal.close('s1');
    expect(terminal.sessions.value.map((session) => session.id)).toEqual(['s1']);
    expect(terminal.error.value).toBe('Close denied');
    expect(mocks.terminals[0].dispose).not.toHaveBeenCalled();
    await terminal.dispose();
  });

  test('closes a shell created while the app is disposing, without attaching it', async () => {
    const host = fakeBridge(); let resolve!: (value: any) => void;
    host.bridge.create.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const terminal = useTerminal(host.bridge); const pending = terminal.create();
    await terminal.dispose(); resolve({ id: 'late', profileId: 'cmd', title: 'cmd', cwd: 'C:\\' }); await pending;
    expect(host.bridge.close).toHaveBeenCalledWith('late'); expect(host.bridge.attach).not.toHaveBeenCalled();
    expect(terminal.sessions.value).toEqual([]);
  });

  test('cleans failed attaches and exposes failure without leaking the process', async () => {
    const host = fakeBridge(); host.bridge.attach.mockRejectedValueOnce(new Error('attach failed'));
    const terminal = useTerminal(host.bridge); await terminal.create();
    expect(terminal.error.value).toContain('attach failed');
    expect(terminal.sessions.value).toEqual([]); expect(host.bridge.close).toHaveBeenCalledWith('s1');
    await terminal.dispose();
  });

  test('hands xterm the full sixteen-slot palette, so ANSI output uses the theme', async () => {
    // Without these, xterm silently falls back to its own defaults and a program's
    // coloured output — red failures, yellow warnings — prints in colours the
    // theme never chose.
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    document.documentElement.style.setProperty('--terminal-ansi-green', '#0dbc79');
    document.documentElement.style.setProperty('--terminal-ansi-bright-red', '#f14c4c');
    terminal.syncTheme();
    const theme = mocks.terminals[0].options.theme as Record<string, string>;
    expect(theme.green).toBe('#0dbc79');
    expect(theme.brightRed).toBe('#f14c4c');
    // Every slot xterm understands is present, not just the two sampled above.
    for (const slot of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
      'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']) {
      expect(theme[slot]).toBeTruthy();
    }
    document.documentElement.style.removeProperty('--terminal-ansi-green');
    document.documentElement.style.removeProperty('--terminal-ansi-bright-red');
    await terminal.dispose();
  });

  test('updates existing xterm colors from live theme tokens without replacing the buffer', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    document.documentElement.style.setProperty('--surface', '#123456');
    document.documentElement.style.setProperty('--text', '#abcdef');
    terminal.syncTheme();
    expect(mocks.terminals[0].options.theme).toMatchObject({ background: '#123456', foreground: '#abcdef', cursor: '#abcdef' });
    expect(mocks.terminals).toHaveLength(1);
    document.documentElement.style.removeProperty('--surface'); document.documentElement.style.removeProperty('--text');
    await terminal.dispose();
  });

  test('fits attached visible hosts and skips zero-sized or detached panel hosts', async () => {
    const host = fakeBridge(); const terminal = useTerminal(host.bridge); await terminal.create();
    const container = document.createElement('div'); document.body.append(container);
    terminal.mount('s1', container);
    expect(mocks.fits[0].fit).not.toHaveBeenCalled();
    Object.defineProperties(container.firstElementChild!, { clientWidth: { value: 640 }, clientHeight: { value: 320 } });
    terminal.fit('s1'); expect(mocks.fits[0].fit).toHaveBeenCalledOnce();
    terminal.unmount('s1'); terminal.fit('s1'); expect(mocks.fits[0].fit).toHaveBeenCalledOnce();
    container.remove(); await terminal.dispose();
  });
});
