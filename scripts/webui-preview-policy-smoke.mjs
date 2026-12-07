import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createPreviewServer } from '../apps/web/scripts/serve.mjs';

export async function inspectPreviewPolicy(browser, directory) {
  const server = await createPreviewServer({ directory });
  const context = await browser.newContext();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await context.addInitScript(() => {
      localStorage.setItem('sandkasten-install-guide-seen', 'true');
      window.previewPolicyViolations = [];
      document.addEventListener('securitypolicyviolation', (event) => {
        window.previewPolicyViolations.push(event.violatedDirective);
      });
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/`);
    assert.match(response.headers()['content-security-policy'], /(?:^|; )script-src 'self'(?:;|$)/);
    const editor = page.locator('[aria-label="Editor"] .cm-content');
    await editor.press('End');
    await editor.pressSequentially(' policy-smoke');
    assert.match(await editor.innerText(), /policy-smoke/);
    assert.deepEqual(await page.evaluate(() => window.previewPolicyViolations), []);
    assert.deepEqual(pageErrors, []);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
