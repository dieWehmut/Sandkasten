import assert from 'node:assert/strict';
import test from 'node:test';
import { assertNoUnexpectedConsoleErrors, consoleErrorMessages } from '../scripts/e2e-console-errors.mjs';

test('ignores warnings but rejects every unapproved console error', () => {
  assert.deepEqual(consoleErrorMessages(['warning: expected', 'log: ready']), []);
  assert.throws(
    () => assertNoUnexpectedConsoleErrors(['warning: expected', 'error: unexpected']),
    /unexpected console errors.*error: unexpected/,
  );
});

test('requires the exact allowed message and count', () => {
  const allowed = [{ message: 'error: expected fallback', count: 1 }];
  assert.doesNotThrow(() => assertNoUnexpectedConsoleErrors(['error: expected fallback'], { allowed }));
  assert.throws(
    () => assertNoUnexpectedConsoleErrors(['error: expected fallback', 'error: expected fallback'], { allowed }),
    /expected 1 allowed console error/,
  );
  assert.throws(
    () => assertNoUnexpectedConsoleErrors(['error: expected fallback', 'error: extra'], { allowed }),
    /unexpected console errors.*error: extra/,
  );
});
