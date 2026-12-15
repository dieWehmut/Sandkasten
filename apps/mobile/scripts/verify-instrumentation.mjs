import { readFileSync } from 'node:fs'

// AndroidJUnitRunner with -w -r reports one status 0 per passing method.
// The suite includes 12 pairing tests and 8 installed-app tests.
const expected = 20
const lines = readFileSync(0, 'utf8').split(/\r?\n/).map(line => line.trimEnd())
const summaries = lines.filter(line => line.startsWith('OK ('))
const passed = lines.filter(line => line === 'INSTRUMENTATION_STATUS_CODE: 0').length
const failed = lines.some(line =>
  /^INSTRUMENTATION_STATUS_CODE: -/.test(line) ||
  /FAILURES!!!|INSTRUMENTATION_FAILED|INSTRUMENTATION_ABORTED|shortMsg=|Process crashed/.test(line)
)

if (failed || passed !== expected || summaries.length !== 1 || summaries[0] !== `OK (${expected} tests)`) {
  console.error('Android instrumentation expected %d passes, received %d. Failure or skip marker: %s.', expected, passed, failed)
  process.exitCode = 1
}
