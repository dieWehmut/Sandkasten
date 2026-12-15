import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const style = (name) => readFileSync(resolve(testDirectory, `../src/styles/${name}`), 'utf8');

function rule(css, selector) {
  const escapedSelector = selector.replaceAll('.', '\\.');
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escapedSelector}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `${selector} must have a stylesheet rule`);
  return match[1];
}

test('viewport-fit cover has matching safe-area padding on edge sheets', () => {
  const index = readFileSync(resolve(testDirectory, '../index.html'), 'utf8');
  assert.match(index, /name="viewport"[^>]*viewport-fit=cover/);

  const sheet = rule(style('sheets.css'), '.edge-sheet');
  assert.match(sheet, /padding-top:\s*env\(safe-area-inset-top\)/);
  assert.match(sheet, /padding-right:\s*env\(safe-area-inset-right\)/);
  assert.match(sheet, /padding-bottom:\s*env\(safe-area-inset-bottom\)/);
  assert.match(sheet, /padding-left:\s*env\(safe-area-inset-left\)/);
});

test('modal layers keep dialogs out of all four unsafe edges', () => {
  for (const [file, selector] of [
    ['apiEndpoint.css', '.api-endpoint-layer'],
    ['discardDialog.css', '.discard-layer'],
  ]) {
    assert.match(
      rule(style(file), selector),
      /padding:\s*env\(safe-area-inset-top\) env\(safe-area-inset-right\) env\(safe-area-inset-bottom\) env\(safe-area-inset-left\)/,
    );
  }

  for (const [file, selector] of [
    ['apiEndpoint.css', '.api-endpoint'],
    ['discardDialog.css', '.discard-dialog'],
  ]) {
    assert.match(rule(style(file), selector), /width:\s*min\(26rem, calc\(100% - 32px\)\)/);
  }
});

test('mobile header and settings actions retain their spacing beyond safe areas', () => {
  const workbench = style('workbench.css');
  const header = rule(workbench, '.app-header');
  assert.match(header, /padding-inline:\s*max\(var\(--header-padding-inline\), env\(safe-area-inset-left\)\) max\(var\(--header-padding-inline\), env\(safe-area-inset-right\)\)/);
  assert.match(header, /padding-top:\s*env\(safe-area-inset-top\)/);
  assert.match(header, /min-height:\s*calc\(var\(--header-height\) \+ env\(safe-area-inset-top\)\)/);
  const shell = rule(workbench, '.workbench-shell');
  assert.match(shell, /padding-inline:\s*env\(safe-area-inset-left\) env\(safe-area-inset-right\)/);
  assert.match(shell, /padding-bottom:\s*env\(safe-area-inset-bottom\)/);

  const settings = style('settings.css');
  const page = rule(settings, '.settings-page');
  for (const side of ['right', 'bottom', 'left']) assert.ok(page.includes(`env(safe-area-inset-${side})`));
  assert.match(workbench, /min-height:\s*calc\(100dvh - var\(--header-height\) - env\(safe-area-inset-top\)\)/);
  // Compact buttons live in the title row and share its safe-area insets.
  assert.match(rule(workbench, '.compact-entries'), /display:\s*flex/);
});
