import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const mobileDirectory = resolve(testDirectory, '..')
const repositoryRoot = resolve(mobileDirectory, '..', '..')
const distributionDirectory = resolve(mobileDirectory, 'dist')
const packagedDirectory = resolve(mobileDirectory, 'android/app/src/main/assets/public')
const committedDistPrefix = 'apps/mobile/dist/'
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function run(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, {
    cwd,
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
  })
  const stdout = result.stdout ?? Buffer.alloc(0)
  const stderr = result.stderr ?? Buffer.alloc(0)

  assert.equal(
    result.status,
    0,
    [
      `${command} ${args.join(' ')} failed`,
      result.error?.message,
      stdout.toString('utf8'),
      stderr.toString('utf8'),
    ].filter(Boolean).join('\n'),
  )
  return stdout
}

function collectFiles(root: string, relativeDirectory = ''): string[] {
  const directory = resolve(root, relativeDirectory)
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = relativeDirectory
      ? `${relativeDirectory}/${entry.name}`
      : entry.name

    if (entry.isDirectory()) return collectFiles(root, relativePath)

    assert.equal(entry.isFile(), true, `${relativePath} must be a regular file`)
    assert.equal(entry.isSymbolicLink(), false, `${relativePath} must not be a symbolic link`)
    return [relativePath]
  })
}

function committedDistributionFiles() {
  const output = run(
    'git',
    ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'apps/mobile/dist'],
    repositoryRoot,
  ).toString('utf8').trim()

  if (!output) return []

  return output.split(/\r?\n/).map((file) => {
    assert.equal(file.startsWith(committedDistPrefix), true, `${file} is outside apps/mobile/dist`)
    return file.slice(committedDistPrefix.length)
  }).sort()
}

beforeAll(() => {
  run(npmCommand, ['run', 'build'], mobileDirectory)
}, 120_000)

describe('mobile WebUI build contract', () => {
  it('keeps the committed dist file set and bytes identical to a fresh production build', () => {
    const builtFiles = collectFiles(distributionDirectory).sort()
    const committedFiles = committedDistributionFiles()

    expect(builtFiles).toEqual(committedFiles)

    for (const file of committedFiles) {
      const built = readFileSync(resolve(distributionDirectory, file))
      const committed = run(
        'git',
        ['show', `HEAD:${committedDistPrefix}${file}`],
        repositoryRoot,
      )
      expect(built.equals(committed), `${file} differs from the committed build`).toBe(true)
    }
  })

  it('matches copied Android assets byte-for-byte when they are present', (context) => {
    if (!existsSync(packagedDirectory)) {
      context.skip(
        'Skipped Android asset comparison: apps/mobile/android/app/src/main/assets/public is absent because Capacitor copies are git-ignored; run npm run sync to create and verify them.',
      )
    }

    const packageStat = lstatSync(packagedDirectory)
    expect(packageStat.isDirectory(), 'packaged Android assets must be a directory').toBe(true)

    const builtFiles = collectFiles(distributionDirectory).sort()
    const packagedFiles = collectFiles(packagedDirectory).sort()

    expect(packagedFiles).toEqual(builtFiles)

    for (const file of builtFiles) {
      const built = readFileSync(resolve(distributionDirectory, file))
      const packaged = readFileSync(resolve(packagedDirectory, file))
      expect(packaged.equals(built), `${file} differs between dist and Android assets`).toBe(true)
    }
  })
})
