import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptPath = fileURLToPath(new URL('../scripts/native-e2e.mjs', import.meta.url))

describe('native E2E console error helpers', () => {
  it('imports the collector and assertion from the desktop helper', async () => {
    const source = await readFile(scriptPath, 'utf8')
    const helperImport = source.match(
      /import\s+\{([^}]+)\}\s+from\s+'([^']*e2e-console-errors\.mjs)';/,
    )

    expect(helperImport).not.toBeNull()
    const [, importedNames, importPath] = helperImport!
    expect(importedNames!.split(',').map((name) => name.trim())).toEqual(
      expect.arrayContaining(['assertNoUnexpectedPageErrors', 'collectPageErrors']),
    )

    const helperPath = resolve(dirname(scriptPath), importPath!)
    const helper = await import(pathToFileURL(helperPath).href)
    expect(helper.collectPageErrors).toBeTypeOf('function')
    expect(helper.assertNoUnexpectedPageErrors).toBeTypeOf('function')
  })
})
