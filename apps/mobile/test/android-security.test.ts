import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '../capacitor.config'

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repositoryRoot = resolve(mobileRoot, '../..')
const read = (...parts: string[]) => readFileSync(resolve(mobileRoot, ...parts), 'utf8')
const applicationTag = (manifest: string) => manifest.match(/<application\b[^>]*>/s)?.[0] ?? ''
const cleartextValues = (xml: string) => [...xml.matchAll(/cleartextTrafficPermitted="([^"]+)"/g)].map(match => match[1])

describe('Android transport security build contract', () => {
  it('keeps Capacitor on HTTPS and disables mixed content', () => {
    expect(config.server?.cleartext).toBe(false)
    expect(config.android?.allowMixedContent).toBe(false)
  })

  it('makes the shipped application reject cleartext traffic', () => {
    const manifest = applicationTag(read('android/app/src/main/AndroidManifest.xml'))
    const networkConfig = read('android/app/src/main/res/xml/network_security_config.xml')

    expect(manifest).toContain('android:networkSecurityConfig="@xml/network_security_config"')
    expect(manifest).toContain('android:usesCleartextTraffic="false"')
    expect(cleartextValues(networkConfig)).toEqual(['false'])
  })

  it('keeps cleartext exceptions in the debug overlay and limits them to local Android fixtures', () => {
    const manifest = applicationTag(read('android/app/src/debug/AndroidManifest.xml'))
    const networkConfig = read('android/app/src/debug/res/xml/network_security_config.xml')
    const domains = [...networkConfig.matchAll(/<domain\b[^>]*>([^<]+)<\/domain>/g)].map(match => match[1].trim())

    expect(manifest).toContain('android:usesCleartextTraffic="true"')
    expect(manifest).toContain('tools:replace="android:usesCleartextTraffic"')
    expect(cleartextValues(networkConfig)).toEqual(['false', 'true'])
    expect(domains).toEqual(['localhost', '127.0.0.1', '10.0.2.2'])
    expect(networkConfig).not.toMatch(/<domain\b[^>]*includeSubdomains="true"/)
  })

  it('keeps release assembly and lint in the Android CI gate', () => {
    const workflow = readFileSync(resolve(repositoryRoot, '.github/workflows/mobile.yml'), 'utf8')
    expect(workflow).toContain(':app:assembleRelease')
    expect(workflow).toContain(':app:lintRelease')
  })

  it('requires complete release signing configuration without logging secret values', () => {
    const androidGradle = read('android/app/build.gradle')
    const mobileReadme = read('README.md')
    const requiredProperties = [
      'SANDKASTEN_ANDROID_KEYSTORE_FILE',
      'SANDKASTEN_ANDROID_KEYSTORE_PASSWORD',
      'SANDKASTEN_ANDROID_KEY_ALIAS',
      'SANDKASTEN_ANDROID_KEY_PASSWORD',
    ]

    for (const property of requiredProperties) {
      expect(androidGradle).toContain(`'${property}'`)
      expect(androidGradle).toContain(`System.getenv('${property}')`)
    }
    expect(androidGradle).toContain('Incomplete Android release signing configuration.')
    expect(androidGradle).toContain('configuredReleaseSigningProperties.size() != releaseSigningProperties.size()')
    expect(androidGradle).toContain('SANDKASTEN_ANDROID_KEYSTORE_FILE must point to an existing keystore file')
    expect(androidGradle).toContain('signingConfig signingConfigs.release')
    expect(androidGradle).not.toMatch(/logger\.(?:quiet|lifecycle|warn|error).*PASSWORD/)
    expect(mobileReadme).toContain('四个配置项必须同时提供')
    expect(mobileReadme).toContain('SANDKASTEN_ANDROID_KEYSTORE_PASSWORD')
  })

  it('labels unsigned release APKs and excludes signing material from version control', () => {
    const androidGradle = read('android/app/build.gradle')
    const androidGitignore = read('android/.gitignore')
    const mobileReadme = read('README.md')

    expect(androidGradle).toContain("variant.signingConfig == null ? '-unsigned' : ''")
    expect(androidGradle).toContain('sandkasten-android-${android.defaultConfig.versionName}-${variant.name}${suffix}.apk')
    expect(androidGitignore).toMatch(/^\*\.jks$/m)
    expect(androidGitignore).toMatch(/^\*\.keystore$/m)
    expect(androidGitignore).toMatch(/^key\.properties$/m)
    expect(androidGitignore).toMatch(/^local\.properties$/m)
    expect(mobileReadme).toContain('release-unsigned.apk')
    expect(mobileReadme).toContain('apksigner" verify --verbose')
    expect(mobileReadme).toContain('`versionName` 与 `package.json` 的版本保持一致')
  })
})

const backupDomains = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']
const backupExcludes = (xml: string) => [...xml.matchAll(/<exclude\b[^>]*domain="([^"]+)"[^>]*path="\."\s*\/>/g)].map(match => match[1])
const xmlSection = (xml: string, name: string) => {
  const match = xml.match(new RegExp(`<${name}\\b([^>]*)>([\\s\\S]*?)</${name}>`))
  return { attributes: match?.[1] ?? '', body: match?.[2] ?? '' }
}

describe('Android backup security build contract', () => {
  it('wires both modern and legacy exclusion rules while keeping backup disabled', () => {
    const manifest = applicationTag(read('android/app/src/main/AndroidManifest.xml'))

    expect(manifest).toContain('android:allowBackup="false"')
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"')
    expect(manifest).toContain('android:fullBackupContent="@xml/backup_rules"')
  })

  it('excludes every data domain from cloud backup, device transfer, and cross-platform transfer', () => {
    const extractionRules = read('android/app/src/main/res/xml/data_extraction_rules.xml')
    const cloudBackup = xmlSection(extractionRules, 'cloud-backup')
    const deviceTransfer = xmlSection(extractionRules, 'device-transfer')
    const crossPlatformTransfer = xmlSection(extractionRules, 'cross-platform-transfer')

    expect(extractionRules).not.toMatch(/<include\b/)
    expect(cloudBackup.attributes).toContain('disableIfNoEncryptionCapabilities="true"')
    expect(backupExcludes(cloudBackup.body)).toEqual(backupDomains)
    expect(backupExcludes(deviceTransfer.body)).toEqual(backupDomains)
    expect(crossPlatformTransfer.attributes).toContain('platform="ios"')
    expect(backupExcludes(crossPlatformTransfer.body)).toEqual(backupDomains)
  })

  it('excludes every data domain from the legacy full-backup configuration', () => {
    const legacyRules = read('android/app/src/main/res/xml/backup_rules.xml')

    expect(legacyRules).not.toMatch(/<include\b/)
    expect(backupExcludes(legacyRules)).toEqual(backupDomains)
  })
})
