import assert from 'node:assert/strict';

export function collectPageErrors(page) {
  const messages = [];
  page.on('console', (message) => {
    if (message.type() === 'error') messages.push(`error: ${message.text()}`);
  });
  page.on('pageerror', (error) => messages.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request) => {
    messages.push(`requestfailed: ${request.method()} ${request.url()} ${request.failure()?.errorText ?? 'unknown'}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) {
      messages.push(`response: ${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  return messages;
}

// Every collected browser error is a release-gate failure unless the caller
// names the exact message and count it expects. Counts prevent a second copy of
// an otherwise understood error from slipping through.
export function assertNoUnexpectedPageErrors(messages, { allowed = [], context = 'renderer' } = {}) {
  const actualCounts = new Map();
  for (const message of messages) {
    actualCounts.set(message, (actualCounts.get(message) ?? 0) + 1);
  }

  for (const entry of allowed) {
    const actual = actualCounts.get(entry.message) ?? 0;
    assert.equal(actual, entry.count, `${context} expected ${entry.count} allowed error(s) ${JSON.stringify(entry.message)}, got ${actual}`);
    actualCounts.delete(entry.message);
  }

  const unexpected = [...actualCounts].map(([message, count]) => `${count}x ${message}`);
  assert.deepEqual(unexpected, [], `${context} emitted unexpected errors: ${JSON.stringify(unexpected)}`);
}
