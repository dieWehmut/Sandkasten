import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(testDirectory, '..', '..', '..')
const acceptanceScript = resolve(repositoryRoot, '.github/scripts/mobile-native-acceptance.sh')
const liveProcesses: ChildProcess[] = []

afterEach(() => {
  for (const child of liveProcesses.splice(0)) child.kill('SIGTERM')
})

function liveProcess(): ChildProcess {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' })
  expect(child.pid).toBeTypeOf('number')
  liveProcesses.push(child)
  return child
}

async function exitedPid(): Promise<number> {
  const child = spawn('bash', ['-c', 'exit 7'], { stdio: 'ignore' })
  const pid = child.pid
  expect(pid).toBeTypeOf('number')
  await new Promise<void>((resolveExit, reject) => {
    child.once('error', reject)
    child.once('exit', () => resolveExit())
  })
  return pid!
}

function runHealthCheck(apiPid: number, runnerPid: number, logs: { api?: string; runner?: string } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'sandkasten-mobile-process-health-'))
  const bin = join(directory, 'bin')
  const evidence = join(directory, 'evidence')
  mkdirSync(bin, { recursive: true })
  mkdirSync(evidence, { recursive: true })
  if (logs.api) writeFileSync(join(evidence, 'api.log'), logs.api)
  if (logs.runner) writeFileSync(join(evidence, 'runner.log'), logs.runner)
  const sudo = join(bin, 'sudo')
  writeFileSync(
    sudo,
    '#!/usr/bin/env bash\nset -euo pipefail\n[[ "$1" == -n ]] && shift\nexec "$@"\n',
  )
  chmodSync(sudo, 0o755)
  const result = spawnSync(
    'bash',
    [
      '-c',
      'source "$1"\nevidence="$2"\napi_pid="$3"\nrunner_pid="$4"\nassert_background_processes_alive',
      'mobile-process-health-test',
      acceptanceScript,
      evidence,
      apiPid.toString(),
      runnerPid.toString(),
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        MOBILE_NATIVE_PROCESS_HEALTH_TEST_ONLY: '1',
        PATH: `${bin}:${process.env.PATH ?? ''}`,
      },
    },
  )
  return { directory, evidence, result }
}

describe('mobile native process health', () => {
  it('accepts API and runner processes that remain alive after assertions', () => {
    const api = liveProcess()
    const runner = liveProcess()
    const { evidence, result } = runHealthCheck(api.pid!, runner.pid!)
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(join(evidence, 'background-health.txt'), 'utf8')).toContain(
      'api_alive=true\nrunner_pid=',
    )
  })

  it('rejects an API that exited and preserves its log', async () => {
    const apiPid = await exitedPid()
    const runner = liveProcess()
    const { result } = runHealthCheck(apiPid, runner.pid!, { api: 'api crash sentinel\n' })
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stderr).toContain(`API process ${apiPid} exited before verification completed`)
    expect(result.stderr).toContain('api crash sentinel')
  })

  it('rejects a runner that exited and preserves its log', async () => {
    const api = liveProcess()
    const runnerPid = await exitedPid()
    const { result } = runHealthCheck(api.pid!, runnerPid, { runner: 'runner crash sentinel\n' })
    expect(result.status, result.stderr).not.toBe(0)
    expect(result.stderr).toContain(`runner process ${runnerPid} exited before verification completed`)
    expect(result.stderr).toContain('runner crash sentinel')
  })
})
