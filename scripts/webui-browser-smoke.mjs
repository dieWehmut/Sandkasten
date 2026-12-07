import assert from 'node:assert/strict';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VIEWPORTS,
  createMockAppServer,
  findBrowserExecutable,
  inspectScreenshot,
  loadPlaywrightChromium,
  measurePixelDifference,
} from './webui-browser-smoke-lib.mjs';
import { inspectPreviewPolicy } from './webui-preview-policy-smoke.mjs';
import { inspectSafeAreaLayout } from './webui-safe-area-smoke.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const distDir = path.join(repositoryRoot, 'apps', 'web', 'dist');
const screenshotDirectory = path.resolve(
  process.env.SANDKASTEN_SMOKE_OUTPUT_DIR || path.join(repositoryRoot, 'tmp', 'webui-browser-smoke'),
);
const distributionFiles = ['app.js', 'config.js', 'index.html', 'styles.css'];
const SETTINGS_CHECK_VIEWPORT_WIDTHS = new Set([1440, 1024, 390]);
const KEYBOARD_SHORTCUTS_CHECK_VIEWPORT_WIDTHS = new Set([1440, 1024, 390]);

export const KEYBOARD_SHORTCUTS_SMOKE = Object.freeze({
  openChord: Object.freeze(['Control+K', 'Control+S']),
  editor: '[aria-label="Editor"] .cm-content',
  dialog: '[data-testid="edge-sheet-panel"][role="dialog"]',
  reference: '[data-testid="keyboard-shortcuts"]',
  sections: Object.freeze([
    Object.freeze({ area: 'view', label: 'View' }),
    Object.freeze({ area: 'file', label: 'File' }),
    Object.freeze({ area: 'run', label: 'Run' }),
    Object.freeze({ area: 'terminal', label: 'Terminal' }),
    Object.freeze({ area: 'help', label: 'Help' }),
  ]),
  coreCommands: Object.freeze([
    Object.freeze({ id: 'file.new', area: 'file', label: 'New file', accelerator: 'Ctrl+N' }),
    Object.freeze({ id: 'file.save', area: 'file', label: 'Save', accelerator: 'Ctrl+S' }),
    Object.freeze({ id: 'run.start', area: 'run', label: 'Run Active File', accelerator: 'F5' }),
    Object.freeze({ id: 'view.togglePanel', area: 'view', label: 'Toggle Output Panel', accelerator: 'Ctrl+J' }),
    Object.freeze({ id: 'settings.open', area: 'help', label: 'Open Settings', accelerator: 'Ctrl+,' }),
    Object.freeze({ id: 'help.keyboardShortcuts', area: 'help', label: 'Keyboard Shortcuts', accelerator: 'Ctrl+K Ctrl+S' }),
  ]),
});

export function keyboardShortcutViewportIsChecked(width) {
  return KEYBOARD_SHORTCUTS_CHECK_VIEWPORT_WIDTHS.has(width);
}

export function shortcutCommandSelector(commandId) {
  if (typeof commandId !== 'string' || !/^[a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)+$/.test(commandId)) {
    throw new Error('Invalid shortcut command id: ' + String(commandId));
  }
  return `${KEYBOARD_SHORTCUTS_SMOKE.reference} [data-command-id="${commandId}"]`;
}

export function assertKeyboardShortcutsConsoleClean({ consoleErrors, pageErrors }, viewportName) {
  assert.deepEqual(consoleErrors, [], viewportName + ' shortcut reference emitted a console error');
  assert.deepEqual(pageErrors, [], viewportName + ' shortcut reference threw during the smoke check');
}

export const SETUP_FLOW_SELECTORS = Object.freeze({
  welcome: '[data-testid="setup-welcome"]',
  guide: '[data-testid="setup-guide"]',
  localeSwitcher: '[data-testid="locale-switcher"]',
  copyCommand: '[data-testid="copy-command-button"][data-action="copy-install-command"]',
  installCommand: '[data-testid="install-command"] code',
  dismiss: '[data-testid="setup-dismiss"][data-action="dismiss-setup"]',
  workbench: '[data-testid="workbench-shell"]',
  palette: '[data-testid="command-palette"]',
  settings: '[data-testid="settings-view"]',
});

export function setupLocaleActionSelector(locale) {
  if (locale !== 'en' && locale !== 'zh-CN') {
    throw new Error('Unsupported smoke locale: ' + locale);
  }
  return `${SETUP_FLOW_SELECTORS.localeSwitcher} [data-action="set-locale-${locale}"]`;
}

export async function runFirstVisitSetupFlow(driver) {
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.welcome);
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.guide);
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.localeSwitcher);
  await driver.click(setupLocaleActionSelector('zh-CN'));
  await driver.waitForLocale('zh-CN');
  await driver.expectStoredValue('sandkasten-locale', 'zh-CN');
  const command = await driver.readText(SETUP_FLOW_SELECTORS.installCommand);
  await driver.click(SETUP_FLOW_SELECTORS.copyCommand);
  await driver.expectClipboard(command);
  await driver.assertNoHorizontalOverflow('setup welcome');
  await driver.click(SETUP_FLOW_SELECTORS.dismiss);
  await driver.waitForHidden(SETUP_FLOW_SELECTORS.welcome);
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.workbench);
  await driver.expectStoredValue('sandkasten-install-guide-seen', 'true');
  await driver.reload();
  await driver.waitForHidden(SETUP_FLOW_SELECTORS.welcome);
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.workbench);
  await driver.waitForLocale('zh-CN');
  await driver.expectStoredValue('sandkasten-locale', 'zh-CN');
  await driver.expectEditorLabel('编辑器');
  await driver.setLocaleThroughSettings('en');
  await driver.waitForLocale('en');
  await driver.expectStoredValue('sandkasten-locale', 'en');
  await driver.expectEditorLabel('Editor');
}

// The reduced title row removed the header setup button, so the palette
// command is the user's route back into the guide.
export async function runReopenedSetupFlow(driver) {
  await driver.openSetupGuide();
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.guide);
  await driver.assertNoHorizontalOverflow('reopened setup guide');
  await driver.click(SETUP_FLOW_SELECTORS.dismiss);
  await driver.waitForHidden(SETUP_FLOW_SELECTORS.welcome);
  await driver.waitForVisible(SETUP_FLOW_SELECTORS.workbench);
}

export function createPlaywrightSetupDriver(page, viewportName, options = {}) {
  const timeout = options.timeout ?? 5000;
  const assertNoOverflow = options.assertNoOverflow ?? assertNoHorizontalOverflow;
  return {
    waitForVisible(selector) {
      return page.locator(selector).waitFor({ state: 'visible', timeout });
    },
    waitForHidden(selector) {
      return page.locator(selector).waitFor({ state: 'hidden', timeout });
    },
    click(selector) {
      return page.locator(selector).click();
    },
    reload() {
      return page.reload({ waitUntil: 'networkidle' });
    },
    waitForLocale(locale) {
      return page.waitForFunction((expectedLocale) => document.documentElement.lang === expectedLocale, locale);
    },
    async expectEditorLabel(label) {
      const editor = page.locator(`[aria-label="${label.replaceAll('"', '\\"')}"]`);
      await editor.waitFor({ state: 'visible', timeout });
      const value = await editor.getAttribute('aria-label');
      if (value !== label) throw new Error(`Editor label mismatch: expected ${label}, got ${value}`);
    },
    readText(selector) {
      return page.locator(selector).innerText();
    },
    expectClipboard(value) {
      return page.waitForFunction(
        async ({ expectedValue }) => (await navigator.clipboard.readText()) === expectedValue,
        { expectedValue: value },
        { timeout },
      );
    },
    expectStoredValue(key, value) {
      return page.evaluate(({ storageKey, expectedValue }) => {
        const actualValue = window.localStorage.getItem(storageKey);
        if (actualValue !== expectedValue) {
          throw new Error(`Storage mismatch for ${storageKey}: expected ${expectedValue}, got ${actualValue}`);
        }
      }, { storageKey: key, expectedValue: value });
    },
    assertNoHorizontalOverflow(stage) {
      return assertNoOverflow(page, `${viewportName} ${stage}`);
    },
    async openSetupGuide() {
      await page.keyboard.press('Control+Shift+P');
      await page.locator(SETUP_FLOW_SELECTORS.palette).waitFor({ state: 'visible', timeout });
      await page.locator('[data-command="view.toggleSetup"]').click();
      await page.locator(SETUP_FLOW_SELECTORS.welcome).waitFor({ state: 'visible', timeout });
    },
    async setLocaleThroughSettings(locale) {
      await page.locator('[data-action="open-settings"]').first().click();
      await page.locator(SETUP_FLOW_SELECTORS.settings).waitFor({ state: 'visible', timeout });
      await page.locator('[data-section="general"]').click();
      await page.locator(setupLocaleActionSelector(locale)).click();
      await page.locator('[data-action="settings-back"]').click();
      await page.locator(SETUP_FLOW_SELECTORS.settings).waitFor({ state: 'hidden', timeout });
    },
  };
}

function log(message) {
  process.stdout.write('[webui-browser-smoke] ' + message + '\n');
}

async function verifyDistribution() {
  const entries = await readdir(distDir, { withFileTypes: true });
  const names = entries.map((entry) => entry.name).sort();
  assert.deepEqual(names, distributionFiles.slice().sort(), 'apps/web/dist must contain exactly four files');
  assert.ok(entries.every((entry) => entry.isFile()), 'apps/web/dist entries must be regular files');
}

async function assertNoHorizontalOverflow(page, viewportName) {
  const dimensions = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  assert.ok(
    dimensions.documentWidth <= dimensions.innerWidth + 1 && dimensions.bodyWidth <= dimensions.innerWidth + 1,
    viewportName + ' has horizontal overflow: ' + JSON.stringify(dimensions),
  );
}

async function assertNoClippedText(page, viewportName) {
  // A label forced into a box narrower than the word is clipped rather than
  // growing, so its bounding rect looks healthy while the text is unreadable.
  // Overflow is the reliable signal: `scrollHeight`/`scrollWidth` exceed the
  // client box once the content no longer fits. Single characters are skipped
  // because CodeMirror emits one span per syntax token, which is legitimately
  // narrow, and elements that opt into `nowrap` are allowed to ellipsise.
  const clipped = await page.evaluate(() => {
    const found = [];
    for (const element of document.querySelectorAll('*')) {
      const rect = element.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) continue;
      const text = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent.trim())
        .join(' ')
        .trim();
      if (text.length < 2) continue;
      const style = getComputedStyle(element);
      if (style.whiteSpace.includes('nowrap')) continue;
      if (style.overflow === 'auto' || style.overflow === 'scroll' || style.overflowY === 'auto' || style.overflowY === 'scroll') continue;
      const clippedVertically = element.scrollHeight > element.clientHeight + 1;
      const clippedHorizontally = element.scrollWidth > element.clientWidth + 1 && rect.width < 40;
      if (clippedVertically || clippedHorizontally) {
        found.push({
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === 'string' ? element.className : '',
          text: text.slice(0, 30),
          box: Math.round(rect.width) + 'x' + Math.round(rect.height),
          scroll: element.scrollWidth + 'x' + element.scrollHeight,
        });
      }
    }
    return found;
  });
  assert.deepEqual(clipped, [], viewportName + ' clips label text: ' + JSON.stringify(clipped));
}

async function assertShortcutReferenceHasNoHorizontalOverflow(page, viewportName) {
  await assertNoHorizontalOverflow(page, viewportName + ' shortcut reference');
  await assertNoClippedText(page, viewportName + ' shortcut reference');
  const overflow = await page.evaluate(({ dialogSelector, referenceSelector }) => {
    const dialog = document.querySelector(dialogSelector);
    const reference = document.querySelector(referenceSelector);
    if (!dialog || !reference) throw new Error('Keyboard shortcut smoke surfaces are not mounted');
    const elements = [
      dialog,
      dialog.querySelector('.edge-sheet__body'),
      reference,
      ...reference.querySelectorAll('.keyboard-shortcuts__group, .keyboard-shortcuts__commands, .keyboard-shortcuts__command, .keyboard-shortcuts__details, kbd'),
    ].filter(Boolean);
    return elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        className: typeof element.className === 'string' ? element.className : element.tagName.toLowerCase(),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        left: rect.left,
        right: rect.right,
      };
    }).filter((element) => (
      element.scrollWidth > element.clientWidth + 1 || element.left < -1 || element.right > window.innerWidth + 1
    ));
  }, {
    dialogSelector: KEYBOARD_SHORTCUTS_SMOKE.dialog,
    referenceSelector: KEYBOARD_SHORTCUTS_SMOKE.reference,
  });
  assert.deepEqual(overflow, [], viewportName + ' shortcut reference overflows horizontally: ' + JSON.stringify(overflow));
}

async function assertMainRegions(page, viewportName) {
  // The runtime picker is a themed listbox rather than a native select, so it is
  // matched by its combobox role.
  const selector = '[aria-label="Source workbench"], [aria-label="Editor"], [aria-label="Result output"], [role="combobox"][aria-label="Runtime"]';
  const regions = await page.locator(selector).evaluateAll((elements) => elements.map((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      label: element.getAttribute('aria-label') || element.tagName,
      width: rect.width,
      height: rect.height,
      display: style.display,
      visibility: style.visibility,
    };
  }));
  assert.equal(regions.length, 4, viewportName + ' should expose all primary regions');
  for (const region of regions) {
    assert.ok(region.width > 0 && region.height > 0, viewportName + ' region is empty: ' + JSON.stringify(region));
    assert.notEqual(region.display, 'none', viewportName + ' region is display:none: ' + JSON.stringify(region));
    assert.notEqual(region.visibility, 'hidden', viewportName + ' region is hidden: ' + JSON.stringify(region));
  }
}

async function assertNoIntersectingControls(page, viewportName) {
  const intersections = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('button, select, textarea, [role="tab"]'))
      .filter((element) => {
        if (!(element instanceof HTMLElement)) return false;
        if (element.closest('.edge-sheet__backdrop')) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      });
    const pairs = [];
    for (let firstIndex = 0; firstIndex < controls.length; firstIndex += 1) {
      const first = controls[firstIndex];
      const firstRect = first.getBoundingClientRect();
      for (let secondIndex = firstIndex + 1; secondIndex < controls.length; secondIndex += 1) {
        const second = controls[secondIndex];
        if (first.contains(second) || second.contains(first)) continue;
        const secondRect = second.getBoundingClientRect();
        const overlapWidth = Math.min(firstRect.right, secondRect.right) - Math.max(firstRect.left, secondRect.left);
        const overlapHeight = Math.min(firstRect.bottom, secondRect.bottom) - Math.max(firstRect.top, secondRect.top);
        if (overlapWidth > 1 && overlapHeight > 1) {
          pairs.push({
            first: first.getAttribute('aria-label') || first.textContent.trim(),
            second: second.getAttribute('aria-label') || second.textContent.trim(),
          });
        }
      }
    }
    return pairs;
  });
  assert.deepEqual(intersections, [], viewportName + ' has overlapping controls: ' + JSON.stringify(intersections));
}

async function assertScreenshot(page, name, expectedWidth, expectedHeight) {
  const filePath = path.join(screenshotDirectory, name + '.png');
  const buffer = await page.screenshot({ path: filePath, fullPage: false });
  const metrics = inspectScreenshot(buffer);
  assert.equal(metrics.width, expectedWidth, name + ' screenshot width mismatch');
  assert.equal(metrics.height, expectedHeight, name + ' screenshot height mismatch');
  assert.ok(metrics.opaquePixels > metrics.width * metrics.height * 0.35, name + ' screenshot is mostly transparent/blank');
  assert.ok(metrics.distinctColors >= 8, name + ' screenshot lacks visual detail');
  return { filePath, buffer, metrics };
}

async function waitForConnected(page) {
  // The header no longer carries a connection status line, so readiness is read
  // from the run bar: a runnable phase appears only after the runtimes load.
  await page.getByRole('button', { name: 'Run source' }).waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('[aria-label="Editor"] .cm-content').waitFor({ state: 'visible', timeout: 5000 });
}

async function inspectKeyboardShortcutsReference(page, viewport) {
  const consoleErrors = [];
  const pageErrors = [];
  const recordConsoleError = (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  };
  const recordPageError = (error) => pageErrors.push(error.message);
  page.on('console', recordConsoleError);
  page.on('pageerror', recordPageError);
  try {
    await page.locator(KEYBOARD_SHORTCUTS_SMOKE.editor).click();
    await page.keyboard.press(KEYBOARD_SHORTCUTS_SMOKE.openChord[0]);
    await page.keyboard.press(KEYBOARD_SHORTCUTS_SMOKE.openChord[1]);

    const dialog = page.getByRole('dialog', { name: 'Keyboard Shortcuts', exact: true });
    await dialog.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await dialog.getAttribute('aria-modal'), 'true', viewport.name + ' shortcut reference is not modal');
    await dialog.locator(KEYBOARD_SHORTCUTS_SMOKE.reference).waitFor({ state: 'visible', timeout: 3000 });

    const sections = await dialog.locator('[data-shortcut-area]').evaluateAll((groups) => groups.map((group) => ({
      area: group.getAttribute('data-shortcut-area'),
      label: group.querySelector('h3')?.textContent?.trim(),
    })));
    assert.deepEqual(sections, KEYBOARD_SHORTCUTS_SMOKE.sections, viewport.name + ' shortcut sections do not match');

    for (const expected of KEYBOARD_SHORTCUTS_SMOKE.coreCommands) {
      const row = page.locator(shortcutCommandSelector(expected.id));
      assert.equal(await row.count(), 1, viewport.name + ' shortcut reference should list ' + expected.id + ' exactly once');
      assert.equal(await row.getAttribute('data-label'), expected.label, viewport.name + ' shortcut label mismatch for ' + expected.id);
      assert.equal(await row.getAttribute('data-accelerator'), expected.accelerator, viewport.name + ' accelerator mismatch for ' + expected.id);
      assert.equal(await row.locator('kbd').innerText(), expected.accelerator, viewport.name + ' rendered accelerator mismatch for ' + expected.id);
      assert.equal(
        await row.evaluate((element) => element.closest('[data-shortcut-area]')?.getAttribute('data-shortcut-area')),
        expected.area,
        viewport.name + ' shortcut area mismatch for ' + expected.id,
      );
    }

    await assertShortcutReferenceHasNoHorizontalOverflow(page, viewport.name);

    const initialFocus = await page.evaluate((dialogSelector) => {
      const active = document.activeElement;
      const activeDialog = active?.closest?.(dialogSelector);
      return {
        insideDialog: Boolean(activeDialog),
        label: active?.getAttribute?.('aria-label') ?? '',
      };
    }, KEYBOARD_SHORTCUTS_SMOKE.dialog);
    assert.deepEqual(initialFocus, { insideDialog: true, label: 'Close Keyboard Shortcuts' }, viewport.name + ' shortcut reference did not receive initial focus');

    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate((dialogSelector) => Boolean(document.activeElement?.closest?.(dialogSelector)), KEYBOARD_SHORTCUTS_SMOKE.dialog),
      true,
      viewport.name + ' shortcut reference did not trap Tab focus',
    );

    // The dialog must keep shell shortcuts inert whether the event starts on
    // modal content or on a background control reached programmatically.
    await page.keyboard.press('Control+Shift+P');
    assert.equal(await page.locator('[data-testid="command-palette"]').count(), 0, viewport.name + ' opened the palette behind a modal');

    await page.locator(KEYBOARD_SHORTCUTS_SMOKE.editor).focus();
    await page.keyboard.press('Control+Shift+P');
    await page.keyboard.press('Control+Shift+F');
    await page.keyboard.press('Control+,');
    assert.equal(await page.locator('[data-testid="command-palette"]').count(), 0, viewport.name + ' background shortcut opened the palette behind a modal');
    assert.equal(await page.locator('[data-testid="workspace-search"]').count(), 0, viewport.name + ' background shortcut opened workspace search behind a modal');
    assert.equal(await page.locator('[data-testid="settings-view"]').count(), 0, viewport.name + ' background shortcut opened settings behind a modal');
    assert.equal(await page.locator('[aria-modal="true"]').count(), 1, viewport.name + ' background shortcuts changed the modal stack');
    await dialog.getByRole('button', { name: 'Close Keyboard Shortcuts' }).focus();

    const screenshot = await assertScreenshot(page, viewport.name + '-shortcuts', viewport.width, viewport.height);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 3000 });
    await page.waitForFunction(
      (editorSelector) => document.activeElement?.matches(editorSelector),
      KEYBOARD_SHORTCUTS_SMOKE.editor,
      { timeout: 3000 },
    );
    assertKeyboardShortcutsConsoleClean({ consoleErrors, pageErrors }, viewport.name);
    return { screenshot, viewportName: viewport.name, width: viewport.width };
  } finally {
    page.off('console', recordConsoleError);
    page.off('pageerror', recordPageError);
  }
}

async function inspectSetupFlow(page, viewportName) {
  const driver = createPlaywrightSetupDriver(page, viewportName);
  await runFirstVisitSetupFlow(driver);
  await waitForConnected(page);
  await runReopenedSetupFlow(driver);
}

async function enterSource(page) {
  const runButton = page.getByRole('button', { name: 'Run source' });
  await runButton.waitFor({ state: 'visible', timeout: 5000 });
  const editor = page.locator('[aria-label="Editor"] .cm-content');
  await editor.click();
  await page.keyboard.insertText('print("browser smoke")');
  await runButton.waitFor({ state: 'visible', timeout: 5000 });
}

async function runAndInspectOutput(page, viewportName) {
  await enterSource(page);
  await page.getByRole('button', { name: 'Run source' }).click();
  const stopButton = page.getByRole('button', { name: 'Stop polling' });
  await stopButton.waitFor({ state: 'visible', timeout: 3000 });
  await stopButton.click();
  await page.getByRole('button', { name: 'Resume polling' }).waitFor({ state: 'visible', timeout: 2000 });
  await page.getByText('Monitoring stopped. The job may still be running.', { exact: true }).waitFor({ state: 'visible', timeout: 2000 });
  await page.getByRole('button', { name: 'Resume polling' }).click();
  const timeline = page.locator('[aria-label="Job timeline"]');
  await timeline.getByText('Succeeded', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
  await page.getByText('browser smoke output', { exact: false }).waitFor({ state: 'visible', timeout: 2000 });
  await page.getByRole('tab', { name: /Errors/ }).click();
  await page.getByText('browser smoke stderr', { exact: true }).waitFor({ state: 'visible', timeout: 2000 });
  await page.getByRole('tab', { name: /^Output/ }).click();
  const outputRegion = page.locator('[aria-label="Result output"]');
  await outputRegion.getByText('browser smoke output', { exact: false }).waitFor({ state: 'visible', timeout: 2000 });
  const outputText = await outputRegion.innerText();
  assert.match(outputText, /<em>rendered as text<\/em>/, viewportName + ' output was not rendered as text');
  assert.equal(await outputRegion.locator('em').count(), 0, viewportName + ' output injected API text as HTML');
}

// A terminal job has to end the poll, whatever the terminal status is. Only the
// success path was covered, and a status the shell did not treat as terminal left
// "Stop polling" on screen forever while the timeline already read "failed" — the
// state a user is most likely to sit and stare at.
async function runAndInspectFailure(page, viewportName) {
  await enterSource(page);
  await page.getByRole('button', { name: 'Run source' }).click();
  const timeline = page.locator('[aria-label="Job timeline"]');
  await timeline.getByText('Runtime failed', { exact: true }).waitFor({ state: 'visible', timeout: 8000 });
  // The poll is over, so the control offers a new run instead of a stop.
  await page.getByRole('button', { name: 'Run source' }).waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(
    await page.getByRole('button', { name: 'Stop polling' }).count(),
    0,
    viewportName + ' left the stop control up after a terminal failure',
  );
  const statusBar = page.locator('[data-testid="ide-status-bar"]');
  assert.equal(await statusBar.getAttribute('data-phase'), 'completed', viewportName + ' did not leave the polling phase after a failure');
}

async function inspectCompactSheets(page, viewportName) {
  await openSettingsSection(page, 'workbench');
  await page.locator('[data-action="settings-show-history"]').click();
  const historyDialog = page.getByRole('dialog', { name: 'Recent runs' });
  await historyDialog.waitFor({ state: 'visible', timeout: 2000 });
  assert.ok(await historyDialog.getByText('python', { exact: true }).count(), viewportName + ' history sheet has no run');
  await page.getByRole('button', { name: 'Close Recent runs' }).click();
  await historyDialog.waitFor({ state: 'hidden', timeout: 2000 });
  await openSettingsSection(page, 'workbench');
  await page.locator('[data-action="settings-show-inspector"]').click();
  const inspectorDialog = page.getByRole('dialog', { name: 'Inspector' });
  await inspectorDialog.waitFor({ state: 'visible', timeout: 2000 });
  assert.ok(await inspectorDialog.getByText('Runtime', { exact: true }).count(), viewportName + ' inspector sheet has no runtime section');
  await page.getByRole('button', { name: 'Close Inspector' }).click();
  await inspectorDialog.waitFor({ state: 'hidden', timeout: 2000 });
}

async function inspectWorkspaceSearch(page, viewportName) {
  const pageErrors = [];
  const recordPageError = (error) => pageErrors.push(error.message);
  page.on('pageerror', recordPageError);
  try {
    if (viewportName === 'desktop') {
      await page.locator('[data-activity="search"]').click();
      const sidebar = page.locator('.ide-sidebar');
      await sidebar.waitFor({ state: 'visible', timeout: 2000 });
      assert.equal(
        await sidebar.locator('[data-testid="workspace-search"]').count(),
        1,
        'desktop Search activity did not mount workspace search in the sidebar',
      );
      const input = sidebar.locator('[data-testid="workspace-search-input"]');
      assert.equal(await input.count(), 1, 'desktop workspace search has no input');
      await input.waitFor({ state: 'visible', timeout: 2000 });
      await sidebar.locator('[data-testid="workspace-search-unavailable"]').waitFor({ state: 'visible', timeout: 2000 });
      assert.equal(
        await page.locator('[data-testid="edge-sheet-panel"]').count(),
        0,
        'desktop workspace search incorrectly opened an edge sheet',
      );
      assert.deepEqual(pageErrors, [], 'desktop workspace search threw during the smoke check');
      return 'sidebar';
    }

    await page.keyboard.press('Control+Shift+F');
    const sheet = page.locator('[data-testid="edge-sheet-panel"]');
    await sheet.waitFor({ state: 'visible', timeout: 2000 });

    assert.equal(
      await sheet.locator('[data-testid="workspace-search"]').count(),
      1,
      viewportName + ' search shortcut did not mount workspace search in the edge sheet',
    );
    const input = sheet.locator('[data-testid="workspace-search-input"]');
    assert.equal(await input.count(), 1, viewportName + ' compact workspace search has no input');
    await input.waitFor({ state: 'visible', timeout: 2000 });
    await sheet.locator('[data-testid="workspace-search-unavailable"]').waitFor({ state: 'visible', timeout: 2000 });

    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden', timeout: 2000 });
    assert.equal(await sheet.count(), 0, viewportName + ' search sheet remained open after Escape');
    assert.deepEqual(pageErrors, [], viewportName + ' compact workspace search threw during the smoke check');
    return 'edge-sheet';
  } finally {
    page.off('pageerror', recordPageError);
  }
}

export async function inspectRuntimeAndEndpointPersistence(browser, appUrl) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const endpointDialog = page.locator('[data-testid="api-endpoint-dialog"]');
  const endpointInput = page.locator('[data-testid="api-endpoint-input"]');
  const editorOnlyNotice = page.locator('[data-testid="runtime-mode-notice"]');
  const runtime = page.locator('[role="combobox"][aria-label="Runtime"]');
  const openEndpoint = async () => {
    await openSettingsSection(page, 'connection');
    await page.locator('[data-action="open-api-endpoint"]').click();
  };
  const submitEndpoint = async (value) => {
    await endpointInput.fill(value);
    await page.locator('[data-testid="api-endpoint-form"]').evaluate((form) => form.requestSubmit());
  };
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.addInitScript(() => {
      window.localStorage.setItem('sandkasten-install-guide-seen', 'true');
      window.localStorage.setItem('sandkasten-locale', 'en');
    });
    await page.goto(appUrl, { waitUntil: 'commit' });
    await editorOnlyNotice.waitFor({ state: 'visible', timeout: 5000 });
    await openEndpoint();
    await submitEndpoint('ftp://invalid');
    await page.locator('[data-testid="api-endpoint-error"]').waitFor();
    await submitEndpoint(appUrl);
    await endpointDialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('sandkasten-api-base-url')), new URL(appUrl).origin);
    await page.locator('[data-action="settings-back"]').click();

    await waitForConnected(page);
    await page.locator('[role="combobox"][aria-label="Runtime"]:enabled').waitFor({ state: 'visible', timeout: 5000 });
    await runtime.click();
    const options = page.locator('[role="listbox"][aria-label="Runtime"] [role="option"]');
    assert.deepEqual(await options.allTextContents(), ['python 3.13', 'rust 1.93'], 'runtime fetch did not render both API choices');
    await page.locator('[role="listbox"][aria-label="Runtime"] [data-value="rust"]').click();
    assert.match(await runtime.innerText(), /rust 1\.93/, 'runtime selection did not update the toolbar');

    await page.reload({ waitUntil: 'commit' });
    await waitForConnected(page);
    assert.equal(await page.evaluate(() => localStorage.getItem('sandkasten-api-base-url')), new URL(appUrl).origin);

    await openEndpoint();
    await submitEndpoint('');
    await endpointDialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('sandkasten-api-base-url')), null);
    await page.reload({ waitUntil: 'commit' });
    await editorOnlyNotice.waitFor({ state: 'visible', timeout: 5000 });
    assert.deepEqual(consoleErrors, [], 'runtime and endpoint persistence emitted console errors');
    assert.deepEqual(pageErrors, [], 'runtime and endpoint persistence threw during the smoke check');
  } finally {
    await context.close();
  }
}

async function inspectKeyboardControlSemantics(page, viewportName) {
  const outputTabs = page.locator('[aria-label="Job output"] [role="tab"]');
  assert.equal(await outputTabs.count(), 4, viewportName + ' output tablist did not expose four tabs');
  const outputState = async () => page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('[aria-label="Job output"] [role="tab"]'));
    const selected = tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true');
    const activeIndex = tabs.indexOf(document.activeElement);
    const panel = document.querySelector('.output-tabs [role="tabpanel"]');
    return {
      tabStops: tabs.map((tab) => tab.getAttribute('tabindex')),
      selectedIndexes: selected.map((tab) => tabs.indexOf(tab)),
      focusedIndex: activeIndex,
      labelledBy: panel?.getAttribute('aria-labelledby') ?? null,
      selectedId: selected[0]?.id ?? null,
    };
  });
  const expectOutputIndex = async (index) => {
    await page.waitForFunction((expected) => {
      const tabs = Array.from(document.querySelectorAll('[aria-label="Job output"] [role="tab"]'));
      return tabs[expected]?.getAttribute('aria-selected') === 'true' && document.activeElement === tabs[expected];
    }, index, { timeout: 2000 });
    const state = await outputState();
    assert.deepEqual(state.selectedIndexes, [index], viewportName + ' output selection drifted');
    assert.equal(state.focusedIndex, index, viewportName + ' output focus did not follow selection');
    assert.equal(state.labelledBy, state.selectedId, viewportName + ' output panel relationship did not follow its tab');
    assert.equal(state.tabStops[index], '0', viewportName + ' selected output tab was not the roving stop');
    assert.equal(state.tabStops.filter((value) => value === '0').length, 1, viewportName + ' output tablist had multiple tab stops');
  };

  assert.deepEqual((await outputState()).tabStops, ['0', '-1', '-1', '-1']);
  await outputTabs.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expectOutputIndex(1);
  await page.keyboard.press('End');
  await expectOutputIndex(3);
  await page.keyboard.press('Home');
  await expectOutputIndex(0);
  await page.keyboard.press('ArrowLeft');
  await expectOutputIndex(3);
  await page.keyboard.press('ArrowRight');
  await expectOutputIndex(0);

  const runtime = page.getByRole('combobox', { name: 'Runtime' });
  const controls = await runtime.getAttribute('aria-controls');
  assert.ok(controls, viewportName + ' runtime combobox did not expose aria-controls');
  await runtime.click();
  const listbox = page.locator(`#${controls}`);
  await listbox.waitFor({ state: 'visible', timeout: 2000 });
  assert.equal(await runtime.getAttribute('aria-expanded'), 'true');
  assert.equal(await listbox.getByRole('option', { selected: true }).count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'listbox');
  await page.keyboard.press('Escape');
  await listbox.waitFor({ state: 'hidden', timeout: 2000 });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'combobox');

  if (viewportName !== 'desktop') return { viewportName, outputTabs: 4, editorTabs: 0 };

  const createTab = async (name) => {
    await page.keyboard.press('Control+n');
    const input = page.locator('[data-testid="ide-new-file-form"] input[name="fileName"]');
    await input.waitFor({ state: 'visible', timeout: 2000 });
    await input.fill(name);
    await page.locator('[data-action="ide-create-file"]').click();
    await page.locator(`[data-action="ide-tab-${name}"]`).waitFor({ state: 'visible', timeout: 2000 });
  };
  await createTab('second.py');
  await createTab('third.py');

  const editorTabs = page.locator('[data-testid="editor-tabs"] [role="tab"]');
  assert.equal(await editorTabs.count(), 3, 'desktop editor tablist did not expose three tabs');
  const editorState = async () => page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('[data-testid="editor-tabs"] [role="tab"]'));
    return {
      paths: tabs.map((tab) => tab.getAttribute('data-action')?.replace('ide-tab-', '') ?? ''),
      selectedIndexes: tabs.flatMap((tab, index) => tab.getAttribute('aria-selected') === 'true' ? [index] : []),
      focusedIndex: tabs.indexOf(document.activeElement),
      tabStops: tabs.map((tab) => tab.getAttribute('tabindex')),
    };
  });
  const expectEditorIndex = async (index) => {
    await page.waitForFunction((expected) => {
      const tabs = Array.from(document.querySelectorAll('[data-testid="editor-tabs"] [role="tab"]'));
      return tabs[expected]?.getAttribute('aria-selected') === 'true' && document.activeElement === tabs[expected];
    }, index, { timeout: 2000 });
    const state = await editorState();
    assert.deepEqual(state.selectedIndexes, [index], 'editor tab selection drifted');
    assert.equal(state.focusedIndex, index, 'editor focus did not follow selection');
    assert.equal(state.tabStops.filter((value) => value === '0').length, 1, 'editor tablist had multiple roving tab stops');
    assert.equal(state.tabStops[index], '0', 'selected editor tab was not the roving stop');
  };

  await page.locator('[data-action="ide-tab-main.py"]').click();
  assert.deepEqual((await editorState()).tabStops, ['0', '-1', '-1']);
  await page.keyboard.press('ArrowRight');
  await expectEditorIndex(1);
  await page.keyboard.press('End');
  await expectEditorIndex(2);
  await page.keyboard.press('Home');
  await expectEditorIndex(0);
  await page.keyboard.press('ArrowLeft');
  await expectEditorIndex(2);
  await page.keyboard.press('ArrowRight');
  await expectEditorIndex(0);
  return { viewportName, outputTabs: 4, editorTabs: 3 };
}

async function inspectStaticOffline(browser, appUrl, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
  const locale = viewport.width === 390 ? 'zh-CN' : 'en';
  await context.addInitScript(({ locale }) => {
    window.localStorage.setItem('sandkasten-install-guide-seen', 'true');
    window.localStorage.setItem('sandkasten-locale', locale);
  }, { locale });
  const page = await context.newPage();
  const apiRequests = [];
  const failedRequests = [];
  const consoleErrors = [];
  const pageErrors = [];
  page.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/v1/')) apiRequests.push(request.url());
  });
  page.on('requestfailed', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/v1/') || pathname === '/healthz') {
      failedRequests.push(`${request.url()} (${request.failure()?.errorText ?? 'failed'})`);
    }
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.goto(appUrl, { waitUntil: 'networkidle' });
    await page.locator('[data-testid="workbench-shell"]').waitFor({ state: 'visible', timeout: 5000 });
    const notice = page.locator('[data-testid="runtime-mode-notice"]');
    await notice.waitFor({ state: 'visible', timeout: 5000 });
    const noticeText = await notice.innerText();
    if (locale === 'zh-CN') {
      assert.match(noticeText, /静态编辑模式/);
      assert.match(noticeText, /可在此浏览器中编辑和预览代码/);
      assert.match(noticeText, /运行代码需要桌面应用或已配置的 API 后端/);
    } else {
      assert.match(noticeText, /Editor-only static mode/);
      assert.match(noticeText, /Edit and preview code in this browser/);
      assert.match(noticeText, /desktop app or a configured API backend/);
    }
    if (viewport.width === 1440) {
      assert.equal(
        await page.locator('.ide-status__badge').getAttribute('data-connection'),
        'offline',
        viewport.name + ' static mode did not report an offline connection',
      );
    }
    assert.equal(
      await page.locator('[data-action="run-source"]').first().isDisabled(),
      true,
      viewport.name + ' editor-only mode left the run button enabled',
    );
    assert.deepEqual(apiRequests, [], viewport.name + ' editor-only mode requested the API');
    assert.deepEqual(failedRequests, [], viewport.name + ' editor-only mode attempted an API request');
    assert.deepEqual(consoleErrors, [], viewport.name + ' editor-only mode logged a console error');
    assert.deepEqual(pageErrors, [], viewport.name + ' editor-only mode threw during startup');
    await assertNoHorizontalOverflow(page, viewport.name + ' editor-only mode');

    const configure = notice.locator('[data-action="configure-api-endpoint"]');
    const dialog = page.locator('[data-testid="api-endpoint-dialog"]');
    await configure.click();
    await dialog.waitFor({ state: 'visible', timeout: 3000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'api-endpoint-input');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      'api-endpoint-input',
      viewport.name + ' endpoint dialog did not wrap Tab at the last control',
    );
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-action')),
      'api-endpoint-save',
      viewport.name + ' endpoint dialog did not wrap Shift+Tab at the first control',
    );
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 3000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'configure-api-endpoint');

    await configure.click();
    await dialog.waitFor({ state: 'visible', timeout: 3000 });
    await page.locator('[data-action="api-endpoint-cancel"]').click();
    await dialog.waitFor({ state: 'hidden', timeout: 3000 });
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'configure-api-endpoint');

    const screenshot = await assertScreenshot(page, viewport.name + '-offline', viewport.width, viewport.height);
    await notice.locator('[data-action="configure-api-endpoint"]').click();
    await page.locator('[data-testid="api-endpoint-dialog"]').waitFor({ state: 'visible', timeout: 3000 });
    return { viewportName: viewport.name, locale, screenshotPath: screenshot.filePath };
  } finally {
    await context.close();
  }
}

async function inspectColorScheme(page, viewportName) {
  await openSettingsSection(page, 'appearance');
  const picker = page.locator('[data-testid="settings-color-scheme"]');
  await picker.waitFor({ state: 'visible', timeout: 3000 });

  // The scheme picker is a themed listbox, so the rows only exist while it is open.
  const choose = async (scheme) => {
    await picker.locator('[data-dropdown-trigger]').click();
    await picker.locator(`[role="option"][data-value="${scheme}"]`).click();
  };

  await picker.locator('[data-dropdown-trigger]').click();
  assert.equal(await picker.locator('[role="option"]').count(), 6, viewportName + ' settings must expose six schemes');
  await page.keyboard.press('Escape');

  await choose('purple');
  await page.waitForFunction(() => document.documentElement.getAttribute('data-color-scheme') === 'purple');
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem('sandkasten-color-scheme')),
    'purple',
    viewportName + ' scheme choice was not persisted',
  );
  assert.equal(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()),
    '#7c3aed',
    viewportName + ' scheme did not change the accent token',
  );
  await choose('blue');
  await page.waitForFunction(() => document.documentElement.getAttribute('data-color-scheme') === 'blue');
  await page.locator('[data-action="settings-back"]').click();
  await page.locator('[data-testid="settings-view"]').waitFor({ state: 'hidden', timeout: 3000 });
}

// The reduced title row moved the displaced controls into the settings screen,
// which both layouts open from the activity bar or the compact entry button.
async function openSettingsSection(page, section) {
  await page.locator('[data-action="open-settings"]').first().click();
  await page.locator('[data-testid="settings-view"]').waitFor({ state: 'visible', timeout: 3000 });
  await page.locator(`[data-section="${section}"]`).click();
}

async function inspectSettingsSurface(page, viewport) {
  const settingsEntry = viewport.width === 1440
    ? page.locator('[data-testid="ide-activity-bar"] [data-action="open-settings"]')
    : page.locator('.compact-entries [data-action="open-settings"]');
  await settingsEntry.waitFor({ state: 'visible', timeout: 3000 });
  await settingsEntry.click();

  const settingsPage = page.locator('[data-testid="settings-view"]');
  await settingsPage.waitFor({ state: 'visible', timeout: 3000 });
  await settingsPage.getByRole('heading', { name: 'Appearance', exact: true }).waitFor({ state: 'visible', timeout: 3000 });
  assert.equal(await settingsPage.locator('[data-section]').count(), 6, viewport.name + ' settings should expose all six sections');
  await assertNoHorizontalOverflow(page, viewport.name + ' settings');
  const screenshot = await assertScreenshot(page, viewport.name + '-settings', viewport.width, viewport.height);

  if (viewport.width === 390) {
    const rail = settingsPage.locator('.settings-sections');
    const files = settingsPage.locator('[data-section="files"]');
    await settingsPage.locator('[data-section="appearance"]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-section')), 'files', viewport.name + ' keyboard traversal did not reach the Files section');
    const railBox = await rail.boundingBox();
    const filesBox = await files.boundingBox();
    assert.ok(railBox && filesBox, viewport.name + ' settings rail geometry is unavailable');
    assert.ok(filesBox.x >= railBox.x - 1 && filesBox.x + filesBox.width <= railBox.x + railBox.width + 1, viewport.name + ' focused Files section remained clipped by the horizontal rail');
    assert.equal(await files.evaluate((element) => element.matches(':focus-visible')), true, viewport.name + ' focused Files section has no keyboard focus indicator');
    await settingsPage.locator('[data-section="appearance"]').focus();
  }

  const resetColors = settingsPage.locator('[data-action="reset-colors"]');
  const resetColorTextMetrics = await resetColors.evaluate((element) => ({
    clientHeight: element.clientHeight,
    clientWidth: element.clientWidth,
    scrollHeight: element.scrollHeight,
    scrollWidth: element.scrollWidth,
  }));
  assert.ok(
    resetColorTextMetrics.scrollHeight <= resetColorTextMetrics.clientHeight + 1
      && resetColorTextMetrics.scrollWidth <= resetColorTextMetrics.clientWidth + 1,
    viewport.name + ' Reset colors label was clipped: ' + JSON.stringify(resetColorTextMetrics),
  );
  if (viewport.width === 1440) {
    const settingsBox = await settingsPage.boundingBox();
    const resetBox = await resetColors.boundingBox();
    assert.ok(settingsBox && resetBox, viewport.name + ' Reset colors geometry is unavailable');
    assert.ok(resetBox.y >= settingsBox.y - 1 && resetBox.y + resetBox.height <= settingsBox.y + settingsBox.height + 1, viewport.name + ' Reset colors was initially clipped by the Settings viewport');
  }
  await resetColors.scrollIntoViewIfNeeded();
  await resetColors.focus();
  await resetColors.press('Enter');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'reset-colors');

  const search = settingsPage.getByRole('searchbox', { name: 'Search settings...' });
  await search.fill('minimap');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="settings-view"] [data-section]').length === 1);
  assert.equal(await settingsPage.locator('[data-section]').count(), 1, viewport.name + ' settings search did not filter sections');
  assert.ok(await settingsPage.locator('[data-section="editor"]').isVisible(), viewport.name + ' settings search did not keep the editor section');
  const minimapRow = settingsPage.locator('[data-setting-row="editor.minimap.enabled"]');
  await minimapRow.waitFor({ state: 'visible', timeout: 3000 });
  assert.match(await minimapRow.innerText(), /Minimap/, viewport.name + ' settings search did not find the minimap row');

  await search.fill('');
  await settingsPage.locator('[data-section="appearance"]').click();
  const previousTheme = await page.locator('html').getAttribute('data-theme');
  const nextTheme = previousTheme === 'dark' ? 'light' : 'dark';
  const previousCanvas = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim());
  await settingsPage.locator(`[data-theme-choice="${nextTheme}"]`).click();
  await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, nextTheme);
  const currentCanvas = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim());
  assert.notEqual(currentCanvas, previousCanvas, viewport.name + ' settings theme choice did not change the page canvas');
  assert.equal(
    await page.evaluate(() => window.localStorage.getItem('sandkasten-theme')),
    nextTheme,
    viewport.name + ' settings theme choice was not persisted',
  );

  await page.locator('[data-action="settings-back"]').click();
  await settingsPage.waitFor({ state: 'hidden', timeout: 3000 });
  await page.locator('[data-testid="workbench-shell"]').waitFor({ state: 'visible', timeout: 3000 });
  await page.locator('[aria-label="Editor"] .cm-content').waitFor({ state: 'visible', timeout: 3000 });
  return { width: viewport.width, height: viewport.height, name: viewport.name, screenshotPath: screenshot.filePath, theme: nextTheme };
}

async function inspectEditorMulticursor(browser, appUrl) {
  async function withEditorPage(source, check) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(({ source }) => {
      window.localStorage.clear();
      window.localStorage.setItem('sandkasten-install-guide-seen', 'true');
      window.localStorage.setItem('sandkasten-locale', 'en');
      window.localStorage.setItem('sandkasten-workspace-v1', JSON.stringify({
        files: { 'main.py': source },
        folders: [],
      }));
    }, { source });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.goto(appUrl, { waitUntil: 'networkidle' });
    await waitForConnected(page);
    const editor = page.locator('[aria-label="Editor"] .cm-content');
    try {
      await check(page, editor);
      assert.deepEqual(pageErrors, [], 'multicursor browser check threw a page error');
    } finally {
      await context.close();
    }
  }

  async function editorPoint(page, lineIndex, charIndex) {
    return page.evaluate(({ lineIndex, charIndex }) => {
      const line = document.querySelectorAll('[aria-label="Editor"] .cm-line')[lineIndex];
      if (!line) throw new Error(`Missing editor line ${lineIndex}`);
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let remaining = charIndex;
      let node = walker.nextNode();
      while (node && remaining >= node.textContent.length) {
        remaining -= node.textContent.length;
        node = walker.nextNode();
      }
      if (!node) throw new Error(`Missing editor character ${lineIndex}:${charIndex}`);
      const range = document.createRange();
      range.setStart(node, Math.min(remaining, Math.max(0, node.textContent.length - 1)));
      range.setEnd(node, Math.min(remaining + 1, node.textContent.length));
      const rect = range.getBoundingClientRect();
      return { x: rect.left + Math.max(1, rect.width / 2), y: rect.top + rect.height / 2 };
    }, { lineIndex, charIndex });
  }

  async function lineTexts(editor) {
    return editor.locator('.cm-line').evaluateAll((lines) => lines.map((line) => line.textContent ?? ''));
  }

  await withEditorPage('alpha=1\nbravo=2\ncharlie=3\n', async (page, editor) => {
    const first = await editorPoint(page, 0, 2);
    const second = await editorPoint(page, 2, 2);
    await page.mouse.click(first.x, first.y);
    await page.keyboard.down('Alt');
    assert.equal(await editor.evaluate((element) => element.style.cursor), 'crosshair', 'Alt should expose the column-selection cue');
    await page.mouse.click(second.x, second.y);
    await page.waitForFunction(() => document.querySelectorAll('[aria-label="Editor"] .cm-cursor').length === 2);
    await page.keyboard.up('Alt');
    assert.notEqual(await editor.evaluate((element) => element.style.cursor), 'crosshair', 'releasing Alt must clear the crosshair');
    await page.keyboard.type('Q');
    await page.waitForTimeout(100);
    const lines = await lineTexts(editor);
    assert.equal(lines[0], 'alQpha=1', 'Alt-click did not preserve and edit the first cursor line');
    assert.equal(lines[2], 'chQarlie=3', 'Alt-click did not edit the second cursor line');
    await assertScreenshot(page, 'editor-multicursor-alt-click', 1440, 900);
  });

  await withEditorPage('abcdef\nabcdef\nabcdef\n', async (page, editor) => {
    const start = await editorPoint(page, 0, 1);
    const end = await editorPoint(page, 2, 4);
    for (const modifier of ['Control', 'Alt', 'Shift']) await page.keyboard.down(modifier);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 10 });
    await page.mouse.up();
    for (const modifier of ['Shift', 'Alt', 'Control']) await page.keyboard.up(modifier);
    await page.waitForFunction(() => {
      const count = document.querySelectorAll('[aria-label="Editor"] .cm-cursor').length;
      return count === 3 || count === 4;
    }, undefined, { timeout: 2000 });
    const dragState = await page.evaluate(() => ({
      cursors: document.querySelectorAll('[aria-label="Editor"] .cm-cursor').length,
      activeRole: document.activeElement?.getAttribute('role') ?? null,
      selectionChildren: document.querySelectorAll('[aria-label="Editor"] .cm-selectionBackground').length,
      lines: Array.from(document.querySelectorAll('[aria-label="Editor"] .cm-line')).map((line) => line.textContent),
    }));
    assert.equal(dragState.cursors, 3, `Control+Alt+Shift drag retained an extra cursor: ${JSON.stringify(dragState)}`);
    await page.keyboard.type('X');
    await page.waitForTimeout(100);
    const lines = await lineTexts(editor);
    assert.deepEqual(lines.slice(0, 3), ['aXef', 'aXef', 'aXef'], 'Control+Alt+Shift drag did not batch-edit exactly the three rectangular ranges');
    await assertScreenshot(page, 'editor-multicursor-column', 1440, 900);
  });
}

async function inspectViewport(browser, appUrl, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(appUrl).origin });
  const page = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(appUrl, { waitUntil: 'networkidle' });
  await inspectSetupFlow(page, viewport.name);
  await assertMainRegions(page, viewport.name);
  await assertNoHorizontalOverflow(page, viewport.name);
  await assertNoClippedText(page, viewport.name);
  await assertNoIntersectingControls(page, viewport.name);
  await inspectColorScheme(page, viewport.name);
  await runAndInspectOutput(page, viewport.name);
  const keyboardControlCheck = await inspectKeyboardControlSemantics(page, viewport.name);
  if (viewport.name !== 'desktop') await inspectCompactSheets(page, viewport.name);
  const light = await assertScreenshot(page, viewport.name, viewport.width, viewport.height);
  const settingsCheck = SETTINGS_CHECK_VIEWPORT_WIDTHS.has(viewport.width)
    ? await inspectSettingsSurface(page, viewport)
    : undefined;
  if (!settingsCheck) {
    await openSettingsSection(page, 'appearance');
    await page.locator('[data-theme-choice="dark"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.locator('[data-action="settings-back"]').click();
    await page.locator('[data-testid="settings-view"]').waitFor({ state: 'hidden', timeout: 3000 });
  }
  await assertNoHorizontalOverflow(page, viewport.name + ' dark theme');
  const dark = await assertScreenshot(page, viewport.name + '-dark', viewport.width, viewport.height);
  const difference = measurePixelDifference(light.buffer, dark.buffer);
  assert.ok(difference.ratio > 0.01, viewport.name + ' theme toggle did not change screenshot pixels: ' + JSON.stringify(difference));
  const keyboardShortcutsCheck = keyboardShortcutViewportIsChecked(viewport.width)
    ? await inspectKeyboardShortcutsReference(page, viewport)
    : undefined;
  const workspaceSearchSurface = await inspectWorkspaceSearch(page, viewport.name);
  await context.close();
  return {
    light,
    dark,
    difference,
    settingsCheck,
    keyboardShortcutsCheck,
    keyboardControlCheck,
    viewportName: viewport.name,
    workspaceSearchSurface,
  };
}

async function main() {
  await verifyDistribution();
  await mkdir(screenshotDirectory, { recursive: true });
  const executablePath = findBrowserExecutable();
  if (!executablePath) throw new Error('No Chrome/Edge executable found. Set SANDKASTEN_BROWSER_PATH to a local browser binary.');
  log('using browser ' + executablePath);
  const app = await createMockAppServer({ distDir, jobSequence: ['JOB_STATUS_RUNNING', 'JOB_STATUS_RUNNING', 'JOB_STATUS_SUCCEEDED'], jobPollDelayMs: 250 });
  const chromium = loadPlaywrightChromium({ webuiDirectory: path.join(repositoryRoot, 'apps', 'web') });
  const browser = await chromium.launch({ executablePath, headless: true, args: ['--disable-gpu', '--disable-dev-shm-usage'] });
  try {
    await inspectSafeAreaLayout(browser, app.url);
    log('checked safe-area controls and layout in portrait and landscape');
    await inspectPreviewPolicy(browser, distDir);
    log('checked local editor input with the preview Content-Security-Policy');
    const results = [];
    for (const viewport of VIEWPORTS) {
      log('checking ' + viewport.name + ' ' + viewport.width + 'x' + viewport.height);
      results.push(await inspectViewport(browser, app.url, viewport));
    }
    await inspectEditorMulticursor(browser, app.url);
    log('checked Alt-click multicursor and Control+Alt+Shift rectangular batch editing');
    // The failure path needs its own server: the sequence above ends in success.
    const failing = await createMockAppServer({
      distDir,
      jobSequence: ['JOB_STATUS_RUNNING', 'JOB_STATUS_RUNTIME_FAILED'],
      jobPollDelayMs: 50,
    });
    try {
      const context = await browser.newContext({ viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height } });
      await context.addInitScript(() => {
        window.localStorage.setItem('sandkasten-install-guide-seen', 'true');
        window.localStorage.setItem('sandkasten-locale', 'en');
      });
      const page = await context.newPage();
      await page.goto(failing.url, { waitUntil: 'networkidle' });
      await waitForConnected(page);
      await runAndInspectFailure(page, 'failure path');
      await context.close();
      log('checked the failed-run path');
    } finally {
      await failing.close();
    }
    const offlineApp = await createMockAppServer({
      distDir,
      runtimeConfig: 'offline',
      runtimes: [
        { language: 'python', version: '3.13', status: 'ready' },
        { language: 'rust', version: '1.93', status: 'ready' },
      ],
    });
    const offlineResults = [];
    try {
      await inspectRuntimeAndEndpointPersistence(browser, offlineApp.url);
      log('checked runtime fetching, selection, endpoint persistence, clearing, and editor-only reload');
      for (const viewport of VIEWPORTS) {
        offlineResults.push(await inspectStaticOffline(browser, offlineApp.url, viewport));
      }
      log('checked editor-only static mode at ' + offlineResults.map((result) => `${result.viewportName}/${result.locale}`).join(', ') + ' with no /v1 requests or console errors');
    } finally {
      await offlineApp.close();
    }
    const keyboardControlChecks = results.map((result) => result.keyboardControlCheck);
    assert.deepEqual(keyboardControlChecks.map((result) => result.viewportName), ['desktop', 'tablet', 'mobile'], 'expected output-tab and dropdown coverage at all three viewports');
    assert.equal(keyboardControlChecks[0].editorTabs, 3, 'desktop browser check did not exercise editor tabs');
    log('checked output tabs and dropdown semantics at 1440px, 1024px, and 390px; checked editor-tab Arrow/Home/End navigation at 1440px');
    const settingsChecks = results.map((result) => result.settingsCheck).filter(Boolean);
    assert.deepEqual(settingsChecks.map((result) => result.width), [1440, 1024, 390], 'expected settings coverage at desktop, tablet, and mobile widths');
    log('checked settings at ' + settingsChecks.map((result) => `${result.width}x${result.height}`).join(' and ') + ' (open, render, focused section reveal, Reset colors focus, search filter, theme change, back); screenshots: ' + settingsChecks.map((result) => path.basename(result.screenshotPath)).join(', '));
    const keyboardShortcutsChecks = results.map((result) => result.keyboardShortcutsCheck).filter(Boolean);
    assert.deepEqual(keyboardShortcutsChecks.map((result) => result.width), [1440, 1024, 390], 'expected keyboard shortcut coverage at desktop, tablet, and mobile widths');
    log('checked keyboard shortcuts at ' + keyboardShortcutsChecks.map((result) => result.width + 'px').join(' and ') + ' (open, sections, core commands, shortcut isolation, focus trap, Escape, overflow, console); screenshots: ' + keyboardShortcutsChecks.map((result) => path.basename(result.screenshot.filePath)).join(', '));
    const screenshots = await readdir(screenshotDirectory);
    const expectedScreenshotCount = VIEWPORTS.length * 2 + settingsChecks.length + keyboardShortcutsChecks.length + offlineResults.length;
    assert.ok(screenshots.length >= expectedScreenshotCount, 'expected light, dark, settings, keyboard shortcut, and editor-only static mode screenshots for each checked viewport');
    const workspaceSearchSummary = results
      .map((result) => result.viewportName + '=' + result.workspaceSearchSurface)
      .join(', ');
    log('workspace search surfaces: ' + workspaceSearchSummary + '; desktop-only fallback and Escape checks passed');
    log('passed ' + results.length + ' viewports; screenshots: ' + screenshotDirectory);
  } finally {
    await browser.close();
    await app.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write('[webui-browser-smoke] ' + (error instanceof Error ? error.stack : String(error)) + '\n');
    process.exitCode = 1;
  });
}
