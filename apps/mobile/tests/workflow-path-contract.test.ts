import { spawnSync } from 'node:child_process'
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

type WorkflowRunStep = { name: string; commands: string }

function runSteps(source: string): WorkflowRunStep[] {
  const lines = source.split('\n')
  const steps: WorkflowRunStep[] = []
  for (let start = 0; start < lines.length; start += 1) {
    if (!/^      - /.test(lines[start]!)) continue
    let end = start + 1
    while (
      end < lines.length
      && !/^      - /.test(lines[end]!)
      && !/^  [A-Za-z_]/.test(lines[end]!)
    ) end += 1
    const block = lines.slice(start, end).join('\n')
    const name = block.match(/^      - name: (.+)$/m)?.[1]
    const commands = block.match(/^        run: \|\n((?:          .*\n?)+)/m)?.[1]
      ?? block.match(/^      - run: \|\n((?:          .*\n?)+)/m)?.[1]
    if (commands) steps.push({ name: name ?? '<unnamed run step>', commands })
    start = end - 1
  }
  return steps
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

  it('guards every run step that can hide a pipe or process-substitution failure', () => {
    expect(workflow).toMatch(/^defaults:\n  run:\n    shell: bash --noprofile --norc -euo pipefail \{0\}$/m)
    expect(workflow, 'run steps must not bypass the guarded workflow shell').not.toMatch(/^        shell:/m)
    expect(workflow, 'the emulator action must retain its script input').toContain(
      'script: timeout --signal=TERM --kill-after=20s 12m bash .github/scripts/mobile-native-acceptance.sh',
    )

    const guardedSteps = runSteps(workflow).filter((step) =>
      /\|\s*[^\n|]*\btee\b|>\s*>\s*\(/.test(step.commands),
    )
    expect(guardedSteps.map((step) => step.name)).toEqual([
      'Build the real API and Rust sandbox runner',
      'Verify backend cancellation and output persistence',
      'Enable KVM for the test emulator',
    ])

    for (const step of guardedSteps) {
      expect(
        step.commands.split('\n')[0]?.trim(),
        `${step.name} must enable pipefail before its first command`,
      ).toBe('set -euo pipefail')
    }
    expect(guardedSteps[1]?.commands).toMatch(
      /^          rustup run stable cargo test .* 2>&1 \| tee \.sandkasten\/mobile-ci\/evidence\/runner-tests\.log$/m,
    )
  })

  it('rechecks background processes after the native acceptance assertions', () => {
    const assertionsEnd = nativeAcceptance.lastIndexOf('verified-api-jobs.json')
    const finalHealthCheck = nativeAcceptance.lastIndexOf('assert_background_processes_alive')
    expect(assertionsEnd).toBeGreaterThanOrEqual(0)
    expect(finalHealthCheck).toBeGreaterThan(assertionsEnd)
    expect(nativeAcceptance.trimEnd().endsWith('assert_background_processes_alive')).toBe(true)
    expect(nativeAcceptance).toContain('kill -0 "$api_pid"')
    expect(nativeAcceptance).toContain('sudo -n kill -0 "$runner_pid"')
    expect(nativeAcceptance).toContain('background-health.txt')
    expect(nativeAcceptance).toContain('cat "$evidence/api.log"')
    expect(nativeAcceptance).toContain('cat "$evidence/runner.log"')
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

it('runs the installed live-control suite with the authenticated loopback API in CI', () => {
  expect(workflow).toContain('SANDKASTEN_API_HTTP_ADDR: 127.0.0.1:18080')
  expect(workflow).toContain('MOBILE_E2E_ADDRESS: http://127.0.0.1:18080')
  expect(nativeAcceptance).toContain('reverse tcp:18080 tcp:18080')
  expect(nativeAcceptance).toContain('-e gateway http://127.0.0.1:18080 -e token "$SANDKASTEN_API_TOKEN"')
  expect(nativeAcceptance).toContain('shell am instrument -w -r')
  expect(nativeAcceptance).toContain('node "$task_root/apps/mobile/scripts/verify-instrumentation.mjs" < "$evidence/instrumentation.txt"')
})

it('requires all 20 Android tests to pass, even if JUnit prints an OK summary after a skip', () => {
  const verifier = resolve(testDirectory, '../scripts/verify-instrumentation.mjs')
  const pass = [
    'INSTRUMENTATION_STATUS: numtests=20',
    'INSTRUMENTATION_STATUS_CODE: 1',
    'INSTRUMENTATION_STATUS: stream=.',
    'INSTRUMENTATION_STATUS_CODE: 0',
    '',
  ].join('\r\n')
  const summary = 'INSTRUMENTATION_RESULT: stream=\r\nTime: 74.028\r\n\r\nOK (20 tests)\r\n\r\nINSTRUMENTATION_CODE: -1\r\n'
  const run = (input: string) => spawnSync(process.execPath, [verifier], { input, encoding: 'utf8' }).status

  expect(run(pass.repeat(20) + summary)).toBe(0)
  expect(run(pass.repeat(20) + 'INSTRUMENTATION_RESULT: stream=OK (20 tests)\nINSTRUMENTATION_CODE: -1\n')).toBe(0)
  expect(run(pass.repeat(20) + 'INSTRUMENTATION_STATUS: stream=OK (20 tests)\n')).toBe(1)
  expect(run(pass.repeat(8) + 'OK (8 tests)\n')).toBe(1)
  expect(run(pass.repeat(19) + summary)).toBe(1)
  expect(run(pass.repeat(20) + 'OK (8 tests)\n')).toBe(1)
  expect(run(pass.repeat(21) + summary)).toBe(1)
  expect(run(pass.repeat(20))).toBe(1)
  for (const marker of [
    'INSTRUMENTATION_STATUS_CODE: -2',
    'INSTRUMENTATION_STATUS_CODE: -3',
    'INSTRUMENTATION_STATUS_CODE: -4',
    'FAILURES!!!',
    'INSTRUMENTATION_FAILED',
    'shortMsg=Process crashed',
  ]) {
    expect(run(pass.repeat(20) + marker + '\n' + summary), marker).toBe(1)
  }
})
