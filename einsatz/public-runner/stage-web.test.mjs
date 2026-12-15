import test from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { stageWeb } from './stage-web.mjs'

test('stage versioned assets and leave the source and existing output unchanged', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sandkasten-site-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, 'src')
  const output = join(dir, 'public')
  await mkdir(input)
  const original = '<script src="./config.js"></script><script src="./app.js"></script><link href="./styles.css">'
  await writeFile(join(input, 'index.html'), original)
  await writeFile(join(input, 'config.js'), 'must never ship')
  for (const name of ['app.js', 'styles.css']) await writeFile(join(input, name), name.repeat(50))
  await stageWeb(output, input)
  const html = await readFile(join(output, 'index.html'), 'utf8')
  assert.match(html, /app\.js\?v=[a-f0-9]{16}"/)
  assert.match(html, /styles\.css\?v=[a-f0-9]{16}"/)
  assert.ok(html.includes('./config.js"'))
  assert.equal((await readdir(output)).length, 6)
  assert.equal(await readFile(join(output, 'config.js'), 'utf8'),
    'globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: globalThis.location.origin };\n')
  for (const name of ['app.js', 'styles.css']) {
    const bytes = await readFile(join(output, name))
    assert.deepEqual(gunzipSync(await readFile(join(output, name + '.gz'))), bytes)
    assert.deepEqual(bytes, await readFile(join(input, name)))
  }
  assert.equal(await readFile(join(input, 'index.html'), 'utf8'), original)
  await assert.rejects(stageWeb(output, input), { code: 'EEXIST' })
  await writeFile(join(input, 'index.html'), original + original)
  await assert.rejects(stageWeb(join(dir, 'invalid'), input), /single relative asset/)
})

test('expose only public job and runtime paths and no browser credentials', async () => {
  const site = await readFile(new URL('./site.conf.example', import.meta.url), 'utf8')
  const proxy = await readFile(new URL('./public-proxy.inc', import.meta.url), 'utf8')
  assert.ok(site.includes('location / { return 404; }'))
  assert.equal(site.match(/include \/etc\/sandkasten\/public-proxy\.inc;/g)?.length, 2)
  assert.match(site, /rate=8r\/m/)
  assert.match(site, /rate=30r\/m/)
  assert.match(site, /default "private, no-store";/)
  assert.ok(site.includes('Access-Control-Allow-Headers "Content-Type"'))
  assert.ok(proxy.includes('proxy_set_header Cookie "";'))
  assert.ok(proxy.includes('proxy_hide_header Set-Cookie;'))
  assert.ok(proxy.includes('include /etc/sandkasten/web-auth.inc;'))
  assert.doesNotMatch(site + proxy, /Bearer |allow-origin\s+["']?\*/i)
})
