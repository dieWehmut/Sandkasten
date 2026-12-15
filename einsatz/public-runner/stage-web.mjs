// Build a same-origin deployment in a new directory. Never mutate the four
// distributable files, inject an API secret or overwrite a live deployment.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

export async function stageWeb(destination, input = fileURLToPath(new URL('../../apps/web/deploy/dist/', import.meta.url))) {
  const root = resolve(destination)
  const assets = new Map()
  let index = await readFile(join(input, 'index.html'), 'utf8')
  for (const name of ['app.js', 'styles.css']) {
    const bytes = await readFile(join(input, name))
    if (!bytes.length) throw new Error('Empty hosted asset ' + name)
    const version = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const needle = './' + name + '"'
    if (index.split(needle).length !== 2) throw new Error('Expected a single relative asset URL for ' + name)
    index = index.replace(needle, './' + name + '?v=' + version + '"')
    assets.set(name, bytes)
    assets.set(name + '.gz', gzipSync(bytes, { level: 9 }))
  }
  if (index.split('./config.js"').length !== 2) throw new Error('Missing configuration script')
  assets.set('config.js', 'globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: globalThis.location.origin };\n')
  assets.set('index.html', index)
  await mkdir(root, { recursive: false })
  for (const [file, bytes] of assets) {
    await writeFile(join(root, file), bytes, { flag: 'wx', mode: 0o644 })
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.argv.length !== 3) throw new Error('Usage: node stage-web.mjs NEW_DIRECTORY')
  await stageWeb(process.argv[2])
}
