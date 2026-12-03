import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(testDirectory, '..', '..', '..')
const workflow = readFileSync(resolve(repositoryRoot, '.github/workflows/mobile.yml'), 'utf8')
const nativeAcceptance = readFileSync(resolve(repositoryRoot, '.github/scripts/mobile-native-acceptance.sh'), 'utf8')

function triggerPaths(event: 'push' | 'pull_request') {
  const marker = `\n  ${event}:\n`
  const markerIndex = workflow.indexOf(marker)
  expect(markerIndex, `mobile workflow must define ${event}`).toBeGreaterThanOrEqual(0)

  const remaining = workflow.slice(markerIndex + marker.length)
  const nextTrigger = remaining.search(/\n  [a-z_]+:\n/)
  const block = nextTrigger === -1 ? remaining : remaining.slice(0, nextTrigger)
  const pathList = block.match(/^    paths: \[(.+)\]$/m)?.[1]
  expect(pathList, `${event} must define an inline paths list`).toBeDefined()

  return pathList!.split(',').map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
}

const expectedPaths = [
  'apps/mobile/**',
  'schnittstelle/**',
  'laeufer/**',
  'speicher/**',
  'vertrag/**',
  '.github/workflows/mobile.yml',
  '.github/scripts/mobile-native-acceptance.sh',
]

describe('mobile workflow contract', () => {
  it('keeps push and pull_request triggers synchronized', () => {
    expect(triggerPaths('pull_request')).toEqual(triggerPaths('push'))
  })

  it('triggers all mobile, API, runner, schema, and protocol contract sources', () => {
    expect(triggerPaths('push')).toEqual(expectedPaths)
  })

  it('preserves nonzero backend test status through tee pipelines', () => {
    const backendStep = workflow.match(
      /      - name: Verify backend cancellation and output persistence\n([\s\S]*?)(?=\n      - name:)/,
    )?.[1]
    expect(backendStep, 'mobile workflow must define the backend verification step').toBeDefined()
    expect(backendStep).toContain('set -euo pipefail')
    expect(backendStep).toMatch(
      /^          rustup run stable cargo test .* 2>&1 \| tee \.sandkasten\/mobile-ci\/evidence\/runner-tests\.log$/m,
    )
  })

  it('syncs Capacitor assets before running Vitest', () => {
    const verificationStep = workflow.match(
      /      - name: Install dependencies and verify mobile logic\n        run: \|\n((?:          .*\n?)+)/,
    )?.[1]
    expect(verificationStep, 'mobile workflow must define the verification command block').toBeDefined()

    const commands = verificationStep!
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    expect(commands).toEqual([
      'npm ci',
      'npm run build',
      'npm run sync',
      'npm test',
    ])
  })

  it('keeps the current host-built native acceptance separate from container inputs', () => {
    expect(nativeAcceptance).toContain('"$task_root/speicher/schema.sql"')
    expect(workflow).toContain('(cd schnittstelle && go build')
    expect(workflow).toContain('rustup run stable cargo build')
    expect(triggerPaths('push').some((path) => path.startsWith('einsatz/'))).toBe(false)
  })
})
