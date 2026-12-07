#!/usr/bin/env node
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { assertNoUnexpectedPageErrors, collectPageErrors } from './e2e-console-errors.mjs';
import { startE2eApiStub } from './e2e-api-stub.mjs';
import { terminalTestEnvironment, verifyTerminal } from './e2e-terminal.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputRoot = path.join(appRoot, 'tmp', 'desktop-e2e-final');
const scratch = await mkdtemp(path.join(os.tmpdir(), 'sandkasten-flows-'));
const workspace = path.join(scratch, 'workspace');
await mkdir(workspace);
await mkdir(outputRoot, { recursive: true });
await writeFile(path.join(workspace, 'hello.py'), 'print("DESKTOP_FLOW_RUN_OK")\n');

let driver;
for (const candidate of [
  path.join(appRoot, '..', 'web', 'node_modules', 'playwright-core', 'index.js'),
  path.join(appRoot, 'node_modules', 'playwright-core', 'index.js'),
]) {
  if (!existsSync(candidate)) continue;
  const module = await import(pathToFileURL(candidate).href);
  driver = module._electron ?? module.default?._electron;
  break;
}
if (!driver) throw new Error('Install Playwright before running desktop E2E flows.');
const apiStub = await startE2eApiStub();
const packagedExecutable = process.env.SANDKASTEN_E2E_EXECUTABLE;

const app = await driver.launch({
  executablePath: packagedExecutable ?? (await import('electron')).default,
  args: [...(packagedExecutable ? [] : ['.']), `--user-data-dir=${path.join(scratch, 'profile')}`],
  cwd: appRoot,
  env: {
    ...await terminalTestEnvironment(scratch),
    SANDKASTEN_WORKSPACE_ROOT: workspace,
    SANDKASTEN_API_BASE_URL: apiStub.url,
  },
});

const report = { platform: process.platform, mode: packagedExecutable ? 'packaged' : 'development', flows: {}, console: [], screenshots: [] };
async function saveReport() {
  await writeFile(path.join(outputRoot, 'flows-report.json'), `${JSON.stringify(report, null, 2)}\n`);
}
const page = await app.firstWindow();
const rendererErrors = collectPageErrors(page);
page.on('console', (message) => report.console.push(`${message.type()}: ${message.text()}`));
page.on('pageerror', (error) => report.console.push(`pageerror: ${error.message}`));

async function screenshot(name) {
  const file = path.join(outputRoot, `${name}.png`);
  await page.screenshot({ path: file });
  report.screenshots.push(path.basename(file));
}

async function windowState() {
  return app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return {
      count: BrowserWindow.getAllWindows().length,
      minimized: window.isMinimized(),
      maximized: window.isMaximized(),
      visible: window.isVisible(),
      destroyed: window.isDestroyed(),
    };
  });
}

async function waitForWindowState(property, expected) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await windowState())[property] === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal((await windowState())[property], expected);
}

async function flow(name, run) {
  try {
    const evidence = await run();
    report.flows[name] = { status: 'PASS', evidence };
  } catch (error) {
    report.flows[name] = { status: 'FAIL', error: error.stack ?? String(error) };
    await screenshot(`${name}-failure`).catch(() => {});
  }
  await saveReport();
}

function requirePass(name) {
  assert.equal(report.flows[name]?.status, 'PASS', `${name} must pass before dependent flows run`);
}

try {
  await flow('welcome-setup', async () => {
    await page.waitForSelector('[data-testid="setup-welcome"]', { timeout: 60_000 });
    await page.waitForSelector('[data-testid="setup-guide"]');
    await page.waitForSelector('[data-testid="install-command"]');
    const coreCommand = await page.locator('[data-testid="install-command"]').innerText();
    await page.click('[data-testid="runtime-preset-all"]');
    const fullCommand = await page.locator('[data-testid="install-command"]').innerText();
    assert.notEqual(fullCommand, coreCommand, 'the runtime preset must update the install command');
    await page.click('[data-locale="zh-CN"]');
    assert.equal(await page.locator('[data-testid="setup-title"]').innerText(), '欢迎使用 Sandkasten');
    await page.click('[data-locale="en"]');
    await screenshot('welcome-setup');
    await page.click('[data-testid="setup-dismiss"]');
    await page.waitForSelector('[data-testid="workbench-shell"]');
    return { freshProfile: true, guide: true, runtimePreset: true, localeSwitch: true, dismiss: true };
  });

  await flow('ide', async () => {
    requirePass('welcome-setup');
    await page.waitForSelector('[data-path="hello.py"] .ide-tree__open');
    await page.click('[data-path="hello.py"] .ide-tree__open');
    await page.waitForSelector('[data-action="ide-tab-hello.py"]');
    await page.waitForSelector('.cm-content');
    await page.click('[data-action="run-source"]');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.output-viewer pre'))
      .some((node) => node.textContent?.includes('DESKTOP_FLOW_RUN_OK')), null, { timeout: 30_000 });
    await screenshot('ide');
    return { fileOpen: true, editor: true, localRunOutput: 'DESKTOP_FLOW_RUN_OK' };
  });

  await flow('settings', async () => {
    requirePass('welcome-setup');
    await page.click('[data-action="open-settings"]');
    await page.waitForSelector('[data-testid="settings-view"]');
    for (const section of ['general', 'appearance', 'editor', 'files', 'connection', 'workbench']) {
      await page.click(`[data-section="${section}"]`);
      assert.equal(await page.locator(`[data-section="${section}"]`).getAttribute('aria-current'), 'page');
    }
    await page.click('[data-section="appearance"]');
    await page.click('[data-theme-choice="dark"]');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.click('[data-theme-choice="light"]');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.locator('.settings-search input').fill('no-such-setting-e2e');
    await page.waitForSelector('.settings-empty');
    await page.click('[data-action="settings-search-clear"]');
    await page.click('[data-section="general"]');
    await screenshot('settings');
    await page.click('[data-action="settings-back"]');
    await page.waitForSelector('[data-testid="settings-view"]', { state: 'detached' });
    return { sections: 6, themes: ['dark', 'light'], search: true, back: true };
  });

  await flow('terminal', async () => {
    requirePass('ide');
    const evidence = await verifyTerminal({ page, app, outputRoot });
    assert.equal(evidence.status, 'passed', evidence.reason);
    await screenshot('terminal');
    return evidence;
  });

  await flow('window-controls', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    const minimized = await windowState();
    if (minimized.minimized) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
      await waitForWindowState('minimized', false);
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
    await waitForWindowState('maximized', true);
    const maximized = await windowState();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].unmaximize());
    await waitForWindowState('maximized', false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await waitForWindowState('visible', false);
    const closedToTray = await windowState();
    await app.evaluate(({ app: electronApp }) => electronApp.emit('activate'));
    await waitForWindowState('visible', true);
    const restored = await windowState();
    await screenshot('window-controls');
    return {
      minimize: minimized.minimized ? { status: 'PASS', state: minimized } : {
        status: 'SKIP', reason: 'The host window manager did not minimize the window.', state: minimized,
      },
      maximized, closedToTray, restored,
    };
  });
} finally {
  report.consoleErrors = rendererErrors;
  await writeFile(path.join(outputRoot, 'flows-report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(path.join(outputRoot, 'renderer-console.log'), `${report.console.join('\n')}\n`);
  await app.close().catch(() => {});
  await apiStub.close().catch(() => {});
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
}

assertNoUnexpectedPageErrors(rendererErrors, { context: 'desktop flows' });
assert.ok(Object.values(report.flows).every((result) => result.status === 'PASS'), JSON.stringify(report.flows, null, 2));
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
