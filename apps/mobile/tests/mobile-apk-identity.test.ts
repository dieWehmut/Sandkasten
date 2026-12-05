import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(testDirectory, '..', '..', '..')
const acceptanceScript = resolve(repositoryRoot, '.github/scripts/mobile-native-acceptance.sh')

function runApkVerification(corruptTestApk = false) {
  const directory = mkdtempSync(join(tmpdir(), 'sandkasten-mobile-apk-identity-'))
  const apkDirectory = join(directory, 'apks')
  const evidence = join(directory, 'evidence')
  mkdirSync(apkDirectory, { recursive: true })
  mkdirSync(evidence, { recursive: true })
  writeFileSync(join(apkDirectory, 'app-debug.apk'), 'debug APK\n')
  writeFileSync(join(apkDirectory, 'app-debug-androidTest.apk'), 'test APK\n')
  const manifest = spawnSync('sha256sum', ['app-debug.apk', 'app-debug-androidTest.apk'], {
    cwd: apkDirectory,
    encoding: 'utf8',
  })
  expect(manifest.status, manifest.stderr).toBe(0)
  const [debugManifest, testManifest] = manifest.stdout.trimEnd().split('\n')
  writeFileSync(join(apkDirectory, 'app-debug.apk.sha256'), `${debugManifest}\n`)
  writeFileSync(join(apkDirectory, 'app-debug-androidTest.apk.sha256'), `${testManifest}\n`)
  if (corruptTestApk) writeFileSync(join(apkDirectory, 'app-debug-androidTest.apk'), 'replacement\n')

  const result = spawnSync(
    'bash',
    [
      '-c',
      'source "$1"\napk_dir="$2"\nevidence="$3"\nverify_downloaded_apks',
      'mobile-apk-identity-test',
      acceptanceScript,
      apkDirectory,
      evidence,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        MOBILE_NATIVE_APK_IDENTITY_TEST_ONLY: '1',
      },
    },
  )
  return { result, evidence }
}

describe('downloaded APK identity', () => {
  it('checks both downloaded APKs against their build manifests', () => {
    const { result, evidence } = runApkVerification()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(evidence, 'apk-identity.txt'), 'utf8')).toContain('app-debug.apk: OK')
    expect(readFileSync(join(evidence, 'apk-identity.txt'), 'utf8')).toContain(
      'app-debug-androidTest.apk: OK',
    )
  })

  it('fails through tee when the test APK differs from its manifest', () => {
    const { result, evidence } = runApkVerification(true)
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stderr).toContain('1 computed checksum did NOT match')
    expect(readFileSync(join(evidence, 'apk-identity.txt'), 'utf8')).toContain(
      'app-debug-androidTest.apk: FAILED',
    )
  })
})
