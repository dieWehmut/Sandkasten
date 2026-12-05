import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('repository ignore rules cover local environment and signing material', () => {
  const privateFiles = [
    '.env',
    '.env.production',
    'apps/mobile/android/app/release.jks',
    'apps/mobile/android/app/debug.keystore',
    'apps/mobile/android/keystore.properties',
    'apps/mobile/android/app/google-services.json',
    'apps/desktop/signing.p12',
    'apps/desktop/signing.pfx',
    'apps/desktop/notarization.p8',
    'apps/desktop/apple.mobileprovision',
    'apps/desktop/private.pem',
    'apps/desktop/private.key',
  ];
  const output = execFileSync('git', ['check-ignore', '--no-index', '--', ...privateFiles], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  });
  assert.deepEqual(new Set(output.trim().split('\n')), new Set(privateFiles));
  assert.equal(execFileSync('git', ['ls-files', '--', ...privateFiles], {
    cwd: repositoryRoot,
    encoding: 'utf8',
  }), '');
});
