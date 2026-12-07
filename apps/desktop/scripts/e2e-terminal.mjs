import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { selectTheme } from './e2e-theme.mjs';

const commandPromptLabel = /command prompt|\bcmd\b/i;
const posixShellLabel = /^(?:ba|z)?sh$/i;

export async function terminalTestEnvironment(scratch) {
  if (process.platform === 'win32') return process.env;
  const bash = ['/bin/bash', '/usr/bin/bash'].find(existsSync);
  if (!bash) return process.env;
  // Keep the session independent of shell startup files that can change CWD.
  const shell = path.join(scratch, 'bash');
  await writeFile(shell, `#!/bin/sh\nexec "${bash}" --noprofile --norc -i\n`, { mode: 0o700 });
  return { ...process.env, SHELL: shell };
}

// The refinement terminal checks drive a real Windows Command Prompt. On a
// Windows host a missing profile means a broken installation and must fail.
// POSIX hosts run the same interactions through an installed POSIX shell.
export function resolveTerminalProfile({ platform = process.platform, profiles }) {
  assert.ok(profiles.length, 'at least one installed shell profile must be offered');
  const profile = profiles.find((candidate) => platform === 'win32'
    ? commandPromptLabel.test(candidate.label)
    : posixShellLabel.test(candidate.id));
  if (profile) return { profile };
  if (platform === 'win32') {
    assert.fail('Windows validation needs the installed Command Prompt profile');
  }
  return {
    unavailable: `The terminal refinement checks require bash, zsh, or sh; this ${platform} host does not offer one.`,
  };
}

// This drives xterm through its real input element. Output assertions read its
// accessibility tree, which represents the same screen painted on the canvas.
export async function verifyTerminal({ page, app, outputRoot, platform = process.platform }) {
  const profiles = await page.evaluate(() => window.sandkastenDesktop.terminal.profiles());
  const { profile: shell, unavailable } = resolveTerminalProfile({ platform, profiles });
  if (unavailable) {
    return { status: 'skipped', reason: unavailable, profiles: profiles.map((profile) => profile.label) };
  }
  await page.keyboard.press('Control+Shift+Backquote');
  await page.waitForSelector('[data-testid="terminal-pane"]');
  const before = await page.locator('[data-testid="terminal-session"]').count();
  await page.selectOption('[data-testid="terminal-profile"]', shell.id);
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid="terminal-session"]').length > count, before);
  const firstId = await page.locator('[data-testid="terminal-pane"]:visible').last().getAttribute('data-session-id');
  const python = platform === 'win32' ? 'python' : 'python3';
  const pane = (id) => `[data-testid="terminal-pane"][data-session-id="${id}"]`;
  const readScreen = async (id) => page.locator(`${pane(id)} .xterm-accessibility-tree`).innerText();
  const waitScreen = async (id, text) => page.waitForFunction(({ selector, text }) =>
    document.querySelector(selector)?.textContent?.includes(text),
  { selector: `${pane(id)} .xterm-accessibility-tree`, text }, { timeout: 20_000 })
    .catch(async (error) => {
      const screen = await readScreen(id);
      throw new Error(`Terminal did not show ${text}. Screen at timeout:\n${screen}`, { cause: error });
    });
  const enter = async (id, text) => {
    await page.locator(`${pane(id)} .xterm-helper-textarea`).focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };

  const root = await page.evaluate(() => window.sandkastenDesktop.workspace.root());
  if (platform === 'win32') {
    await waitScreen(firstId, root.path);
    assert.match(await readScreen(firstId), /Microsoft Windows/, 'the shell startup banner must survive the attach handshake');
  } else {
    await enter(firstId, "printf 'E2E%sCWD=%s\\n' _ \"$PWD\"");
    await waitScreen(firstId, `E2E_CWD=${root.path}`);
  }

  await page.click('[data-action="ide-open-hello.py"]');
  await page.waitForSelector('[data-action="ide-tab-hello.py"]');
  await page.locator(`${pane(firstId)} .xterm-helper-textarea`).focus();
  await page.keyboard.press('Control+w');
  await page.keyboard.press('Control+n');
  assert.equal(await page.locator('[data-action="ide-tab-hello.py"]').count(), 1, 'terminal Ctrl+W must not close the editor through its native accelerator');
  assert.equal(await page.locator('[data-testid="ide-new-file-form"]').count(), 0, 'terminal Ctrl+N must not create an editor file');
  await page.keyboard.press('Control+c');

  // Escape separators in the entered command: the unescaped marker appears
  // only in shell output, so command echo cannot make this assertion pass.
  await enter(firstId, platform === 'win32' ? 'echo E2E^_PTY^_READY' : "printf 'E2E%sPTY%sREADY\\n' _ _");
  await waitScreen(firstId, 'E2E_PTY_READY');
  await enter(firstId, platform === 'win32' ? 'set SANDKASTEN_E2E_STATE=retained' : 'export SANDKASTEN_E2E_STATE=retained');
  await enter(firstId, 'mkdir terminal-child');
  await enter(firstId, 'cd terminal-child');
  await enter(firstId, platform === 'win32'
    ? 'echo E2E^_STATE^_%SANDKASTEN_E2E_STATE%'
    : "printf 'E2E_STATE_%s\\n' \"$SANDKASTEN_E2E_STATE\"");
  await waitScreen(firstId, 'E2E_STATE_retained');
  assert.match(await readScreen(firstId), /terminal-child/);

  // Output mode and setup temporarily hide the terminal; its process and
  // emulator must both survive, including environment and current directory.
  await page.keyboard.press('Control+Backquote');
  await page.keyboard.press('Control+Backquote');
  await page.waitForSelector(`${pane(firstId)}:visible`);
  await page.keyboard.press('Control+Shift+P');
  await page.waitForSelector('[data-testid="command-palette"]');
  await page.click('[data-command="view.toggleSetup"]');
  await page.waitForSelector('[data-testid="setup-welcome"]');
  await page.click('[data-testid="setup-dismiss"]');
  await page.waitForSelector(`${pane(firstId)}:visible`);
  await enter(firstId, platform === 'win32'
    ? 'echo E2E^_AFTER^_%SANDKASTEN_E2E_STATE%'
    : "printf 'E2E_AFTER_%s\\n' \"$SANDKASTEN_E2E_STATE\"");
  await waitScreen(firstId, 'E2E_AFTER_retained');

  // Split creates a separate shell without discarding the original session.
  const countBeforeSplit = await page.locator('[data-testid="terminal-session"]').count();
  await page.click('[data-action="terminal-split"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="terminal-pane"]')]
    .filter((element) => element.getBoundingClientRect().width > 0).length === 2);
  const visibleIds = await page.locator('[data-testid="terminal-pane"]:visible').evaluateAll((panes) => panes.map((element) => element.dataset.sessionId));
  const secondId = visibleIds.find((id) => id !== firstId);
  assert.ok(secondId);
  assert.equal(await page.locator('[data-testid="terminal-session"]').count(), countBeforeSplit + 1);
  await enter(secondId, platform === 'win32' ? 'echo E2E^_SECOND^_SHELL' : "printf 'E2E%sSECOND%sSHELL\\n' _ _");
  await waitScreen(secondId, 'E2E_SECOND_SHELL');

  // ConPTY hands a child an invalid stdin handle, so the dimensions must
  // come from stdout instead of fd 0.
  const shellSize = async (label) => {
    await enter(firstId, `${python} -c "import sys,os; s=os.get_terminal_size(sys.stdout.fileno()); print('E2E_SIZE_'+'${label}',s.columns,s.lines)"`);
    await waitScreen(firstId, `E2E_SIZE_${label}`);
    const match = (await readScreen(firstId)).match(new RegExp(`E2E_SIZE_${label}\\s+(\\d+)\\s+(\\d+)`));
    assert.ok(match, 'the actual shell must report terminal dimensions');
    return { cols: Number(match[1]), rows: Number(match[2]) };
  };
  const sizeBefore = await shellSize('BEFORE');

  const windowHandle = await app.browserWindow(page);
  const [width, height] = await windowHandle.evaluate((browserWindow) => browserWindow.getSize());
  const resizedWidth = width >= 1280 ? width - 160 : width + 160;
  await windowHandle.evaluate((browserWindow, size) => {
    browserWindow.setSize(size.width, size.height);
    return browserWindow.getSize();
  }, { width: resizedWidth, height });
  await page.waitForFunction((expectedWidth) => window.outerWidth === expectedWidth, resizedWidth);
  const sizeAfter = await shellSize('AFTER');
  assert.notEqual(sizeAfter.cols, sizeBefore.cols, 'window resizing must reach the real PTY');
  await enter(firstId, platform === 'win32' ? 'echo E2E^_RESIZE^_OK' : "printf 'E2E%sRESIZE%sOK\\n' _ _");
  await waitScreen(firstId, 'E2E_RESIZE_OK');
  const bounds = await page.locator(`${pane(firstId)} .xterm`).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
  assert.ok(bounds.width > 50 && bounds.height > 40);
  assert.ok(bounds.right <= bounds.viewportWidth + 1 && bounds.bottom <= bounds.viewportHeight + 1);

  // Interrupt a genuinely running program, then run another command in the
  // same shell to prove it remains interactive after Ctrl+C.
  await enter(firstId, `${python} -c "import time; print('E2E'+chr(95)+'WAIT',flush=True); time.sleep(30)"`);
  await waitScreen(firstId, 'E2E_WAIT');
  await page.keyboard.press('Control+c');
  await enter(firstId, platform === 'win32' ? 'echo E2E^_INTERRUPT^_OK' : "printf 'E2E%sINTERRUPT%sOK\\n' _ _");
  await waitScreen(firstId, 'E2E_INTERRUPT_OK');

  for (const theme of ['light', 'dark']) {
    await selectTheme(page, theme);
    await page.screenshot({ path: path.join(outputRoot, `desktop-terminal-${theme}.png`) });
  }

  await page.click(`[data-testid="terminal-session"][data-session-id="${secondId}"]`);
  await page.click('[data-action="terminal-close"]');
  await page.waitForFunction((id) => !document.querySelector(`[data-testid="terminal-session"][data-session-id="${id}"]`), secondId);
  assert.equal(await page.locator('[data-testid="terminal-session"]').count(), countBeforeSplit);
  // A closed session is no longer addressable through the host bridge.
  const rejected = await page.evaluate(async (id) => {
    try { await window.sandkastenDesktop.terminal.write({ id, data: 'echo should-not-run\r' }); return false; }
    catch { return true; }
  }, secondId);
  assert.equal(rejected, true);
  return { status: 'passed', profiles: profiles.map((profile) => profile.label), persistentState: true, split: true, interrupt: true, resize: { before: sizeBefore, after: sizeAfter }, close: true, initialOutput: true };
}
