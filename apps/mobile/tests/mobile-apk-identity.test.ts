import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(testDirectory, '..', '..', '..')
const acceptanceScript = resolve(repositoryRoot, '.github/scripts/mobile-native-acceptance.sh')

function manifestEntry(name: string, content: string) {
  return `${createHash('sha256').update(content).digest('hex')}  ${name}\n`
}

function runApkVerification(fixture: 'matching' | 'tampered' | 'wrong-name' = 'matching') {
  const directory = mkdtempSync(join(tmpdir(), 'sandkasten-mobile-apk-identity-'))
  const apkDirectory = join(directory, 'apks')
  const evidence = join(directory, 'evidence')
  const debugApk = 'app-debug.apk'
  const testApk = 'app-debug-androidTest.apk'
  const debugContent = 'debug APK\n'
  const testContent = 'test APK\n'

  try {
    mkdirSync(apkDirectory)
    mkdirSync(evidence)
    writeFileSync(join(apkDirectory, debugApk), debugContent)
    writeFileSync(join(apkDirectory, testApk), fixture === 'tampered' ? 'replacement\n' : testContent)
    writeFileSync(join(apkDirectory, `${debugApk}.sha256`), manifestEntry(debugApk, debugContent))
    writeFileSync(
      join(apkDirectory, `${testApk}.sha256`),
      fixture === 'wrong-name' ? manifestEntry(debugApk, debugContent) : manifestEntry(testApk, testContent),
    )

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
    return { result, evidence: readFileSync(join(evidence, 'apk-identity.txt'), 'utf8') }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('downloaded APK identity', () => {
  it('checks both downloaded APKs against their build manifests', () => {
    const { result, evidence } = runApkVerification()
    expect(result.status, result.stderr).toBe(0)
    expect(evidence).toContain('app-debug.apk: OK')
    expect(evidence).toContain('app-debug-androidTest.apk: OK')
  })

  it('fails through tee when the test APK differs from its manifest', () => {
    const { result, evidence } = runApkVerification('tampered')
    expect(result.status, evidence).toBe(1)
    expect(evidence).toContain('app-debug-androidTest.apk: FAILED')
  })

  it('requires the test manifest to identify the test APK', () => {
    const { result, evidence } = runApkVerification('wrong-name')
    expect(result.status, evidence).toBe(1)
    expect(evidence).toContain('app-debug-androidTest.apk.sha256: expected a checksum for app-debug-androidTest.apk')
  })
})
