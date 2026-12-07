import assert from 'node:assert/strict';

const viewports = [
  { name: 'portrait', width: 390, height: 844, insets: { top: 34, right: 21, bottom: 43, left: 19 } },
  { name: 'landscape', width: 844, height: 390, insets: { top: 12, right: 43, bottom: 42, left: 48 } },
];

async function assertInsideSafeArea(locator, viewport, label) {
  const bounds = await locator.boundingBox();
  const { insets, width, height } = viewport;
  assert.ok(bounds, `${viewport.name} ${label} is visible`);
  assert.ok(bounds.x >= insets.left && bounds.x + bounds.width <= width - insets.right,
    `${viewport.name} ${label} overlaps a horizontal safe inset: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.y >= insets.top && bounds.y + bounds.height <= height - insets.bottom,
    `${viewport.name} ${label} overlaps a vertical safe inset: ${JSON.stringify(bounds)}`);
}

export async function inspectSafeAreaLayout(browser, appUrl) {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    try {
      await context.addInitScript(() => {
        localStorage.setItem('sandkasten-install-guide-seen', 'true');
        localStorage.setItem('sandkasten-locale', 'en');
      });
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: viewport.insets });
      await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
      const workbench = page.getByTestId('workbench-shell');
      await workbench.waitFor();

      const header = page.locator('.app-header');
      const padding = await header.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.paddingTop, style.paddingRight, style.paddingLeft].map(Number.parseFloat);
      });
      const { top, right, bottom, left } = viewport.insets;
      assert.deepEqual(padding, [top, right, left], `${viewport.name} header padding follows the safe insets`);
      const headerBounds = await header.boundingBox();
      const minHeight = await workbench.evaluate((element) => Number.parseFloat(getComputedStyle(element).minHeight));
      assert.ok(Math.abs(headerBounds.height + minHeight - viewport.height) <= 1,
        `${viewport.name} workbench minimum and header should fill the viewport`);
      await assertInsideSafeArea(page.getByRole('button', { name: 'Run source' }), viewport, 'run control');
      const compactControls = page.locator('.compact-entries');
      await assertInsideSafeArea(compactControls, viewport, 'settings and theme controls');

      const openSettings = () => compactControls.locator('[data-action="open-settings"]').click();
      await openSettings();
      const settings = page.locator('.settings-page');
      const settingsPadding = await settings.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.paddingRight, style.paddingBottom, style.paddingLeft].map(Number.parseFloat);
      });
      assert.ok(settingsPadding[0] >= right && settingsPadding[1] >= bottom && settingsPadding[2] >= left,
        `${viewport.name} settings padding should cover all content insets: ${settingsPadding}`);
      await page.locator('[data-section="connection"]').click();
      await page.locator('[data-action="open-api-endpoint"]').click();
      const endpointDialog = page.getByTestId('api-endpoint-dialog');
      await endpointDialog.waitFor();
      await assertInsideSafeArea(endpointDialog, viewport, 'API endpoint dialog');
      await page.locator('[data-action="api-endpoint-cancel"]').click();
      await page.locator('[data-section="workbench"]').click();
      await page.locator('[data-action="settings-show-history"]').click();
      const history = page.getByTestId('edge-sheet-panel');
      await history.waitFor();
      const closeHistory = history.getByRole('button', { name: 'Close Recent runs' });
      await closeHistory.click({ trial: true });
      await assertInsideSafeArea(closeHistory, viewport, 'history close control');
      await assertInsideSafeArea(history.locator('.edge-sheet__body'), viewport, 'history content');
    } finally {
      await context.close();
    }
  }
}
