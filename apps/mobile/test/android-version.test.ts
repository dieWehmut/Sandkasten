import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts: string[]) => readFileSync(resolve(mobileRoot, ...parts), 'utf8')

describe('Android version build contract', () => {
  it('matches package.json and retains the initial version code', () => {
    const packageJson = JSON.parse(read('package.json')) as { version: string }
    const buildGradle = read('android/app/build.gradle')

    expect(buildGradle.match(/^\s*versionName\s+"([^"]+)"$/m)?.[1]).toBe(packageJson.version)
    expect(buildGradle.match(/^\s*versionCode\s+(\d+)$/m)?.[1]).toBe('1')
  })
})
