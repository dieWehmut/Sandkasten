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
})
