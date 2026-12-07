import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveTerminalProfile } from '../scripts/e2e-terminal.mjs';

const profiles = [
  { id: 'pwsh', label: 'PowerShell' },
  { id: 'cmd', label: 'Command Prompt' },
  { id: 'bash', label: 'bash' },
  { id: 'sh', label: 'sh' },
];

test('terminal E2E uses Command Prompt on Windows and an installed POSIX shell elsewhere', () => {
  assert.equal(resolveTerminalProfile({ platform: 'win32', profiles }).profile.id, 'cmd');
  assert.equal(resolveTerminalProfile({ platform: 'linux', profiles }).profile.id, 'bash');
  assert.equal(resolveTerminalProfile({ platform: 'darwin', profiles: [profiles.at(-1)] }).profile.id, 'sh');
});

test('terminal E2E fails clearly when the host has no supported shell', () => {
  assert.throws(() => resolveTerminalProfile({ platform: 'win32', profiles: [profiles[2]] }), /Command Prompt/);
  assert.match(
    resolveTerminalProfile({ platform: 'linux', profiles: [profiles[0]] }).unavailable,
    /bash, zsh, or sh/,
  );
});
