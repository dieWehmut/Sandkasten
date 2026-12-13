import { existsSync, readFileSync } from 'node:fs'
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
  it('limits FileProvider mappings to Capacitor camera capture storage', () => {
    const paths = read('android/app/src/main/res/xml/file_paths.xml')
    const mappings = [...paths.matchAll(/<([\w-]+)\s+name="([^"]+)"\s+path="([^"]+)"\s*\/>/g)]
      .map(([, domain, name, path]) => ({ domain, name, path }))

    // Capacitor stores HTML image captures in getExternalFilesDir(Pictures)
    // and resolves them through the application's .fileprovider authority.
    expect(mappings).toEqual([{ domain: 'external-files-path', name: 'camera_images', path: '.' }])
  })

  it('shares only downloaded update files through a separate non-exported provider', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml')
    const provider = manifest.match(/<provider\b[^>]*GithubUpdater\$UpdateProvider[\s\S]*?<\/provider>/)?.[0]
    expect(provider).toContain('android:authorities="${applicationId}.companion.update"')
    expect(provider).toContain('android:exported="false"')
    expect(provider).toContain('android:grantUriPermissions="true"')
    expect(provider).toContain('android:resource="@xml/companion_update_paths"')
    const paths = read('android/app/src/main/res/xml/companion_update_paths.xml')
    expect(paths.match(/<[\w-]+-path\b[^>]*>/g)).toEqual(['<cache-path name="updates" path="companion-updates/" />'])
  })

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
    const overlay = 'android/app/src/debug/AndroidManifest.xml'
    const manifest = existsSync(resolve(mobileRoot, overlay)) ? applicationTag(read(overlay)) : ''
    const networkConfig = read('android/app/src/debug/res/xml/network_security_config.xml')
    const domains = [...networkConfig.matchAll(/<domain\b[^>]*>([^<]+)<\/domain>/g)].map(match => match[1].trim())

    expect(manifest).not.toContain('android:usesCleartextTraffic="true"')
    expect(cleartextValues(networkConfig)).toEqual(['false', 'true'])
    expect(domains).toEqual(['localhost', '127.0.0.1', '10.0.2.2'])
    expect(networkConfig).not.toMatch(/<domain\b[^>]*includeSubdomains="true"/)
  })

  it('includes the LAN bridge and its HTTP parser only in debug and lan builds', () => {
    const plugins = (variant: string) => read('android/app/src', variant, 'java/dev/sandkasten/mobile/LanPlugins.java')
    const gradle = read('android/app/build.gradle')
    expect(plugins('lanBridge')).toContain('registerPlugin(LanHttpPlugin.class)')
    expect(plugins('release')).not.toContain('LanHttpPlugin')
    const sources = [...gradle.matchAll(/(\w+)\.java\.srcDir 'src\/lanBridge\/java'/g)]
    const dependencies = [...gradle.matchAll(/(\w+) 'org\.apache\.httpcomponents:httpcore:/g)]
    expect(sources.map(match => match[1]).sort()).toEqual(['debug', 'lan'])
    expect(dependencies.map(match => match[1]).sort()).toEqual(['debugImplementation', 'lanImplementation'])
    expect(gradle).not.toContain('src/debug/res')
    expect(existsSync(resolve(mobileRoot, 'android/app/src/lan/res/xml/network_security_config.xml'))).toBe(false)
  })

  it('keeps release assembly and lint in the Android CI gate', () => {
    const workflow = readFileSync(resolve(repositoryRoot, '.github/workflows/mobile.yml'), 'utf8')
    expect(workflow).toContain(':app:assembleRelease')
    expect(workflow).toContain(':app:lintRelease')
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
