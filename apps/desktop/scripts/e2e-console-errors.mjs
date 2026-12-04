import assert from 'node:assert/strict';

export function consoleErrorMessages(messages) {
  return messages.filter((message) => typeof message === 'string' && message.startsWith('error: '));
}

// Every renderer console error is a release-gate failure unless the caller
// names the exact message and count it expects. Counts prevent a second copy of
// an otherwise understood error from slipping through.
export function assertNoUnexpectedConsoleErrors(messages, { allowed = [], context = 'renderer' } = {}) {
  const actualCounts = new Map();
  for (const message of consoleErrorMessages(messages)) {
    actualCounts.set(message, (actualCounts.get(message) ?? 0) + 1);
  }

  for (const entry of allowed) {
    const actual = actualCounts.get(entry.message) ?? 0;
    assert.equal(actual, entry.count, `${context} expected ${entry.count} allowed console error(s) ${JSON.stringify(entry.message)}, got ${actual}`);
    actualCounts.delete(entry.message);
  }

  const unexpected = [...actualCounts].map(([message, count]) => `${count}x ${message}`);
  assert.deepEqual(unexpected, [], `${context} emitted unexpected console errors: ${JSON.stringify(unexpected)}`);
}
