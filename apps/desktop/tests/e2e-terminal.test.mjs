import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveTerminalProfile } from '../scripts/e2e-terminal.mjs';

const unixProfiles = [{ id: 'bash', label: 'bash', isDefault: true }];

test('a non-Windows host without Command Prompt skips the terminal checks', () => {
  const result = resolveTerminalProfile({ platform: 'linux', profiles: unixProfiles });
  assert.equal(result.profile, undefined);
  assert.match(result.unavailable, /Windows Command Prompt/);
  assert.match(result.unavailable, /linux/);
});

test('Windows without Command Prompt keeps the hard requirement', () => {
  assert.throws(
    () => resolveTerminalProfile({ platform: 'win32', profiles: unixProfiles }),
    /Windows validation needs the installed Command Prompt profile/,
  );
});

test('an installed Command Prompt is selected on either platform', () => {
  const profiles = [{ id: 'cmd', label: 'Command Prompt' }, ...unixProfiles];
  assert.equal(resolveTerminalProfile({ platform: 'win32', profiles }).profile.id, 'cmd');
  assert.equal(resolveTerminalProfile({ platform: 'linux', profiles }).profile.id, 'cmd');
});
