import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { assertNoUnexpectedPageErrors, collectPageErrors } from '../scripts/e2e-console-errors.mjs';

function browserPage() {
  const page = new EventEmitter();
  const errors = collectPageErrors(page);
  return { page, errors };
}

test('collects console, uncaught and failed-request errors', () => {
  const { page, errors } = browserPage();
  page.emit('console', { type: () => 'warning', text: () => 'ignored warning' });
  page.emit('console', { type: () => 'error', text: () => 'unexpected console failure' });
  page.emit('pageerror', new Error('uncaught failure'));
  page.emit('requestfailed', {
    method: () => 'GET',
    url: () => 'http://localhost/api',
    failure: () => ({ errorText: 'net::ERR_CONNECTION_REFUSED' }),
  });

  assert.deepEqual(errors, [
    'error: unexpected console failure',
    'pageerror: uncaught failure',
    'requestfailed: GET http://localhost/api net::ERR_CONNECTION_REFUSED',
  ]);
});

test('collects error responses and ignores successful responses', () => {
  const { page, errors } = browserPage();
  const response = (status) => ({
    status: () => status,
    url: () => 'http://localhost/api',
    request: () => ({ method: () => 'POST' }),
  });
  page.emit('response', response(204));
  page.emit('response', response(400));
  page.emit('response', response(503));

  assert.deepEqual(errors, [
    'response: 400 POST http://localhost/api',
    'response: 503 POST http://localhost/api',
  ]);
});

test('requires the exact allowed message and count for every error kind', () => {
  const allowed = [{ message: 'error: expected fallback', count: 1 }];
  assert.doesNotThrow(() => assertNoUnexpectedPageErrors(['error: expected fallback'], { allowed }));
  assert.throws(
    () => assertNoUnexpectedPageErrors(['error: expected fallback', 'error: expected fallback'], { allowed }),
    /expected 1 allowed error/,
  );
  assert.throws(
    () => assertNoUnexpectedPageErrors(['error: expected fallback', 'response: 500 GET http://localhost/api'], { allowed }),
    /unexpected errors.*response: 500/,
  );
  assert.throws(
    () => assertNoUnexpectedPageErrors(['pageerror: unexpected'], { allowed }),
    /expected 1 allowed error/,
  );
});
