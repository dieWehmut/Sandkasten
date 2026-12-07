import { readonly, ref, shallowRef } from 'vue';
import { Terminal, type IDisposable, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalBridge, TerminalProfile, TerminalSession } from '../services/desktopBridge';

export interface TerminalEntry extends TerminalSession { exitCode?: number }

// The reference registers `terminal.integrated.fontSize` with a platform-dependent
// default: `hLo = gt ? 12 : 14` where `gt` is `platform === 'darwin'`. The desktop
// build here targets Windows, so the default is 14, not the 13 this used to be.
// Nothing in the workbench stylesheet sets the terminal's type — xterm applies the
// option inline — so the option is the only place this value lives.
export const TERMINAL_FONT_SIZE = 14;

interface SessionView {
  terminal: Terminal;
  fit: FitAddon;
  host: HTMLElement;
  opened: boolean;
  subscriptions: IDisposable[];
}

/** The App owns this controller; panel components only borrow its DOM hosts. */
export function useTerminal(bridge: TerminalBridge) {
  const profiles = shallowRef<TerminalProfile[]>([]);
  const sessions = shallowRef<TerminalEntry[]>([]);
  const activeId = ref('');
  const visibleIds = ref<string[]>([]);
  const shown = ref(false);
  const pending = ref(0);
  const error = ref('');
  const views = new Map<string, SessionView>();
  let disposed = false;
  let focused = false;
  let profilesLoaded = false;
  let profilesRequest: Promise<void> | undefined;

  const offData = bridge.onData(({ id, data }) => { views.get(id)?.terminal.write(data); });
  const offExit = bridge.onExit(({ id, exitCode }) => {
    sessions.value = sessions.value.map((session) => session.id === id ? { ...session, exitCode } : session);
    const view = views.get(id);
    if (view) view.terminal.options.disableStdin = true;
  });

  function report(cause: unknown, priority: 'primary' | 'background' = 'primary'): void {
    if (disposed || (priority === 'background' && error.value)) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  }

  function setFocused(next: boolean): void {
    if (disposed || focused === next) return;
    focused = next;
    void bridge.setFocused(next).catch(report);
  }

  function terminalTheme(): ITheme {
    const css = getComputedStyle(document.documentElement);
    const color = (token: string, fallback: string) => css.getPropertyValue(token).trim() || fallback;
    // The full sixteen-slot palette, not just background and foreground. A
    // program colours its output through these slots, so leaving them unset let
    // xterm fall back to its own defaults and every ANSI-coloured line — a test
    // runner's red failures, a linter's yellow warnings — printed in colours the
    // theme never chose.
    return {
      background: color('--surface', '#1e1e1e'), foreground: color('--text', '#d4d4d4'),
      cursor: color('--text', '#d4d4d4'), cursorAccent: color('--surface', '#1e1e1e'),
      selectionBackground: color('--border-strong', '#535353'),
      black: color('--terminal-ansi-black', '#000000'),
      red: color('--terminal-ansi-red', '#cd3131'),
      green: color('--terminal-ansi-green', '#0dbc79'),
      yellow: color('--terminal-ansi-yellow', '#e5e510'),
      blue: color('--terminal-ansi-blue', '#2472c8'),
      magenta: color('--terminal-ansi-magenta', '#bc3fbc'),
      cyan: color('--terminal-ansi-cyan', '#11a8cd'),
      white: color('--terminal-ansi-white', '#e5e5e5'),
      brightBlack: color('--terminal-ansi-bright-black', '#666666'),
      brightRed: color('--terminal-ansi-bright-red', '#f14c4c'),
      brightGreen: color('--terminal-ansi-bright-green', '#23d18b'),
      brightYellow: color('--terminal-ansi-bright-yellow', '#f5f543'),
      brightBlue: color('--terminal-ansi-bright-blue', '#3b8eea'),
      brightMagenta: color('--terminal-ansi-bright-magenta', '#d670d6'),
      brightCyan: color('--terminal-ansi-bright-cyan', '#29b8db'),
      brightWhite: color('--terminal-ansi-bright-white', '#e5e5e5'),
    };
  }

  function syncTheme(): void {
    for (const view of views.values()) view.terminal.options.theme = terminalTheme();
  }

  function loadProfiles(): Promise<void> {
    // The bridge exposes no cancellation signal for profiles. Share one request
    // and ignore its late result once this controller is disposed instead.
    if (disposed || profilesLoaded) return Promise.resolve();
    if (profilesRequest) return profilesRequest;
    profilesRequest = (async () => {
      try {
        const discovered = await bridge.profiles();
        if (!disposed) {
          profiles.value = discovered;
          profilesLoaded = true;
        }
      } catch (cause) {
        report(cause, 'background');
      } finally {
        profilesRequest = undefined;
      }
    })();
    return profilesRequest;
  }

  function removeView(id: string): void {
    const view = views.get(id);
    if (view?.host.contains(document.activeElement)) setFocused(false);
    view?.subscriptions.forEach((subscription) => subscription.dispose());
    view?.terminal.dispose();
    view?.host.remove();
    views.delete(id);
    sessions.value = sessions.value.filter((session) => session.id !== id);
    visibleIds.value = visibleIds.value.filter((visible) => visible !== id);
    if (!visibleIds.value.length && sessions.value.length) visibleIds.value = [sessions.value.at(-1)!.id];
    if (activeId.value === id) activeId.value = visibleIds.value.at(-1) ?? '';
  }

  async function create(profileId?: string, splitFrom?: string): Promise<void> {
    if (disposed) return;
    pending.value += 1;
    error.value = '';
    shown.value = true;
    // Profile discovery is a separate IPC request. Start it only with the first
    // terminal and let it overlap PTY creation; callers that need the default
    // profile, such as Remote Explorer, still await loadProfiles() themselves.
    void loadProfiles();
    let session: TerminalSession | undefined;
    try {
      session = await bridge.create({ profileId, cols: 80, rows: 24 });
      if (disposed) { await bridge.close(session.id); return; }
      const id = session.id;
      const terminal = new Terminal({
        cols: 80, rows: 24, cursorBlink: true, fontSize: TERMINAL_FONT_SIZE,
        fontFamily: 'Cascadia Code, Consolas, monospace', scrollback: 5000,
        theme: terminalTheme(), allowProposedApi: false, screenReaderMode: true,
        ignoreBracketedPasteMode: true,
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      // Let the App handle its terminal shortcuts; all other input belongs to the shell.
      terminal.attachCustomKeyEventHandler((event) => !isTerminalShortcut(event));
      const host = document.createElement('div');
      host.className = 'terminal-host';
      const subscriptions = [
        terminal.onData((data) => {
          if (sessions.value.find((entry) => entry.id === id)?.exitCode === undefined && views.has(id)) {
            void bridge.write({ id, data }).catch(report);
          }
        }),
        terminal.onResize(({ cols, rows }) => {
          if (sessions.value.find((entry) => entry.id === id)?.exitCode === undefined && views.has(id)) {
            void bridge.resize({ id, cols, rows }).catch(report);
          }
        }),
      ];
      views.set(id, { terminal, fit, host, opened: false, subscriptions });
      sessions.value = [...sessions.value, session];
      visibleIds.value = splitFrom && views.has(splitFrom) ? [splitFrom, id] : [id];
      activeId.value = id;
      // Data/exit subscriptions and the xterm buffer exist before initial replay.
      await bridge.attach(id);
    } catch (cause) {
      if (session && !disposed) {
        removeView(session.id);
        await bridge.close(session.id).catch(() => undefined);
      }
      report(cause);
    } finally { pending.value -= 1; }
  }

  function select(id: string): void {
    if (!views.has(id)) return;
    if (!visibleIds.value.includes(id)) {
      visibleIds.value = visibleIds.value.length === 2
        ? visibleIds.value.map((visible) => visible === activeId.value ? id : visible)
        : [id];
    }
    activeId.value = id;
    shown.value = true;
    views.get(id)?.terminal.focus();
  }

  async function split(): Promise<void> {
    const active = sessions.value.find((session) => session.id === activeId.value);
    await create(active?.profileId, active?.id);
  }

  function fit(id: string): void {
    const view = views.get(id);
    if (!view?.opened || !view.host.isConnected || !view.host.clientWidth || !view.host.clientHeight) return;
    view.fit.fit();
    view.terminal.refresh(0, view.terminal.rows - 1);
  }

  function mount(id: string, container: HTMLElement): void {
    const view = views.get(id);
    if (!view) return;
    container.append(view.host);
    if (!view.opened) { view.terminal.open(view.host); view.opened = true; }
    fit(id);
    if (activeId.value === id && shown.value) view.terminal.focus();
  }

  function unmount(id: string): void {
    const view = views.get(id);
    if (view?.host.contains(document.activeElement)) setFocused(false);
    view?.host.remove();
  }

  async function close(id = activeId.value): Promise<void> {
    if (!views.has(id)) return;
    const exited = () => sessions.value.find((session) => session.id === id)?.exitCode !== undefined;
    // Natural exit removes the PTY in the host, but its output remains here until closed.
    if (exited()) { removeView(id); return; }
    try {
      await bridge.close(id);
      removeView(id);
    } catch (cause) {
      // Exit may also win the race while the close IPC is in flight.
      if (exited()) removeView(id);
      else if (views.has(id)) report(cause);
    }
  }

  // Runs one composed line in the active session. The Remote Explorer hands its
  // ssh command over this way, so it never needs a spawn surface of its own.
  async function run(command: string): Promise<void> {
    if (typeof command !== 'string') return;
    const line = command.trim();
    if (!line) return;
    let id = activeId.value;
    for (let attempt = 0; attempt < 2 && !views.has(id); attempt += 1) {
      if (pending.value) await new Promise((resolve) => setTimeout(resolve, 25));
      id = activeId.value;
    }
    if (!views.has(id)) return;
    if (sessions.value.find((entry) => entry.id === id)?.exitCode !== undefined) return;
    await bridge.write({ id, data: `${line}\r` });
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    offData(); offExit();
    const ids = [...views.keys()];
    ids.forEach(removeView);
    await Promise.allSettled([bridge.setFocused(false), ...ids.map((id) => bridge.close(id))]);
  }

  return {
    profiles: readonly(profiles), sessions: readonly(sessions), activeId: readonly(activeId),
    visibleIds: readonly(visibleIds), shown: readonly(shown), pending: readonly(pending), error: readonly(error),
    loadProfiles, create, split, select, close, mount, unmount, fit, syncTheme, dispose, setFocused, run,
    show: () => { shown.value = true; }, showOutput: () => { shown.value = false; },
    focus: () => { views.get(activeId.value)?.terminal.focus(); },
  };
}

export function isTerminalShortcut(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey
    && (event.code === 'Backquote' || event.key === '`' || event.key === '~');
}

export type TerminalController = ReturnType<typeof useTerminal>;
