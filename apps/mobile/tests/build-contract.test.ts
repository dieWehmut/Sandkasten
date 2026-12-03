import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { parseAst } from 'vite'

const testDirectory = dirname(fileURLToPath(import.meta.url))
const mobileDirectory = resolve(testDirectory, '..')
const repositoryRoot = resolve(mobileDirectory, '..', '..')
const distributionDirectory = resolve(mobileDirectory, 'dist')
const packagedDirectory = resolve(mobileDirectory, 'android/app/src/main/assets/public')
const committedDistPrefix = 'apps/mobile/dist/'
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'

function run(
  command: string,
  args: string[],
  cwd: string,
  environment: Record<string, string | undefined> = {},
) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...environment },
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

interface IndexReferences {
  icon: string
  script: string
  stylesheet: string
}

function extractIndexReferences(html: string): IndexReferences {
  function reference(tagName: string, marker: string, attribute: string) {
    const tags = html.match(new RegExp(`<${tagName}\\b[^>]*>`, 'gi')) ?? []
    const matchingTag = tags.find((tag) => tag.includes(marker))
    assert.ok(matchingTag, `index.html must contain ${tagName} ${marker}`)
    const value = matchingTag.match(new RegExp(`\\b${attribute}="([^"]+)"`))?.[1]
    assert.ok(value, `index.html ${tagName} must have a ${attribute} attribute`)
    return value
  }

  return {
    icon: reference('link', 'rel="icon"', 'href'),
    script: reference('script', 'type="module"', 'src'),
    stylesheet: reference('link', 'rel="stylesheet"', 'href'),
  }
}

function localResourcePath(reference: string) {
  const normalized = reference.trim().replaceAll('\\', '/').replace(/^\.\//, '')
  return normalized.match(/^([A-Za-z0-9_./-]+\.(?:js|css|png|jpe?g|gif|svg|webp|woff2?|ttf|otf))(?:[?#].*)?$/)?.[1] ?? null
}

function resolveResourceReference(file: string, reference: string) {
  if (file === 'index.html' || reference.startsWith('assets/')) return reference
  return posix.normalize(posix.join(posix.dirname(file), reference))
}

function javascriptReferences(source: string) {
  const references = new Set<string>()

  function visit(value: any) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!value || typeof value !== 'object') return

    if (value.type === 'Literal' && typeof value.value === 'string') {
      const reference = localResourcePath(value.value)
      if (reference) references.add(reference)
    }
    if (value.type === 'TemplateElement' && typeof value.value?.cooked === 'string') {
      const reference = localResourcePath(value.value.cooked)
      if (reference) references.add(reference)
    }

    for (const [childKey, child] of Object.entries(value)) {
      if (['start', 'end', 'loc', 'range', 'raw'].includes(childKey)) continue
      visit(child)
    }
  }

  visit(parseAst(source))
  return [...references].sort()
}

function stylesheetReferences(source: string) {
  const references = new Set<string>()
  const patterns = [
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    /@import\s+(['"])([^'"]+)\1/g,
  ]

  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const reference = localResourcePath(match[2])
      if (reference) references.add(reference)
    }
  }

  return [...references].sort()
}

function htmlReferences(source: string) {
  const references = new Set<string>()
  for (const match of source.matchAll(/\b(?:src|href)="([^"]+)"/gi)) {
    const reference = localResourcePath(match[1])
    if (reference) references.add(reference)
  }
  return [...references].sort()
}

type ResourceReader = (file: string) => string | Buffer

function assertResourceClosure(
  label: string,
  files: string[],
  entryFiles: string[],
  read: ResourceReader,
) {
  const fileSet = new Set(files)
  const reachable = new Set<string>()
  const queue = [...entryFiles]

  while (queue.length > 0) {
    const file = queue.shift()!
    assert.equal(fileSet.has(file), true, `${label} references missing ${file}`)
    if (reachable.has(file)) continue
    reachable.add(file)

    let references: string[] = []
    if (file === 'index.html') {
      references = htmlReferences(read(file).toString('utf8'))
    } else if (file.startsWith('assets/') && file.endsWith('.js')) {
      references = javascriptReferences(read(file).toString('utf8'))
    } else if (file.startsWith('assets/') && file.endsWith('.css')) {
      references = stylesheetReferences(read(file).toString('utf8'))
    }

    for (const reference of references) {
      const resolvedReference = resolveResourceReference(file, reference)
      assert.equal(fileSet.has(resolvedReference), true, `${label} ${file} references missing ${resolvedReference}`)
      queue.push(resolvedReference)
    }
  }

  expect([...reachable].sort(), `${label} contains an unreferenced file`).toEqual([...files].sort())
}

function normalizeDistributionFiles(files: string[]) {
  return files.map((file) => file
    .replace(/^assets\/index-[A-Za-z0-9_-]+\.(js|css)$/, 'assets/index-HASH.$1')
    .replace(/^assets\/brand-icon-[A-Za-z0-9_-]+\.png$/, 'assets/brand-icon-HASH.png'))
    .sort()
}

function normalizeIndexReferences(html: string, references: IndexReferences) {
  return html
    .replace(`src="${references.script}"`, 'src="ENTRY_SCRIPT"')
    .replace(`href="${references.stylesheet}"`, 'href="ENTRY_STYLESHEET"')
    .replace(`href="${references.icon}"`, 'href="FAVICON"')
}

function normalizeHashedAssetReferences(content: string) {
  return content
    .replace(/assets\/index-[A-Za-z0-9_-]+\.js/g, 'assets/index-HASH.js')
    .replace(/assets\/index-[A-Za-z0-9_-]+\.css/g, 'assets/index-HASH.css')
    .replace(/assets\/brand-icon-[A-Za-z0-9_-]+\.png/g, 'assets/brand-icon-HASH.png')
}

function referencePath(files: string[], reference: string) {
  assert.match(reference, /^\.\/[A-Za-z0-9_./-]+$/, `${reference} must be a relative local path`)
  const relativePath = reference.slice(2)
  assert.equal(files.includes(relativePath), true, `${reference} must be part of the build`)
  return relativePath
}

function normalizeSourceRoots(source: string) {
  const replacements: Array<{ start: number; end: number; value: string }> = []

  function visit(value: any) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!value || typeof value !== 'object') return

    if (value.type === 'Literal' && typeof value.value === 'string') {
      const sourcePath = value.value.match(/^(?:[A-Za-z]:[\\/]|[\\/]{1,2}).*?(apps[\\/]mobile[\\/]src[\\/].*)$/)?.[1]
      if (sourcePath) {
        replacements.push({
          start: value.start,
          end: value.end,
          value: JSON.stringify(`SOURCE_ROOT/${sourcePath.replaceAll('\\', '/')}`),
        })
      }
    }

    for (const [childKey, child] of Object.entries(value)) {
      if (['start', 'end', 'loc', 'range', 'raw'].includes(childKey)) continue
      visit(child)
    }
  }

  visit(parseAst(source))

  return replacements
    .sort((left, right) => right.start - left.start)
    .reduce((normalized, replacement) => (
      normalized.slice(0, replacement.start) + replacement.value + normalized.slice(replacement.end)
    ), source)
}

function normalizeJavaScript(content: string) {
  return normalizeHashedAssetReferences(normalizeSourceRoots(content))
}

function oneMatching(files: string[], pattern: RegExp, label: string) {
  const matches = files.filter((file) => pattern.test(file))
  assert.equal(matches.length, 1, `the build must contain exactly one ${label}`)
  return matches[0]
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
  run(npmCommand, ['run', 'build'], mobileDirectory, { NODE_ENV: 'production' })
}, 120_000)

describe('mobile WebUI build contract', () => {
  it.each([
    {
      kind: 'JavaScript',
      file: 'assets/index-entry.js',
      source: 'const missingAsset = "assets/index-missing.js"',
    },
    {
      kind: 'stylesheet',
      file: 'assets/index-entry.css',
      source: '.missing-asset{background:url("./assets/index-missing.png")}',
    },
  ])('rejects a missing hashed $kind reference', ({ file, source }) => {
    const contents = new Map([[file, source]])
    expect(() => assertResourceClosure(
      'fixture',
      [file],
      [file],
      (resource) => contents.get(resource)!,
    )).toThrow(`fixture ${file} references missing assets/index-missing`)
  })

  it('keeps the committed deterministic resource graph and content aligned with a fresh production build', () => {
    const builtFiles = collectFiles(distributionDirectory).sort()
    const committedFiles = committedDistributionFiles()

    const expectedFiles = [
      'assets/brand-icon-HASH.png',
      'assets/index-HASH.css',
      'assets/index-HASH.js',
      'favicon.png',
      'index.html',
    ]
    expect(normalizeDistributionFiles(builtFiles)).toEqual(expectedFiles)
    expect(normalizeDistributionFiles(committedFiles)).toEqual(expectedFiles)

    const readBuilt = (file: string) => readFileSync(resolve(distributionDirectory, file))
    const readCommitted = (file: string) => run(
      'git',
      ['show', `HEAD:${committedDistPrefix}${file}`],
      repositoryRoot,
    )
    assertResourceClosure('fresh build', builtFiles, ['index.html'], readBuilt)
    assertResourceClosure('committed build', committedFiles, ['index.html'], readCommitted)

    const builtHtml = readBuilt('index.html').toString('utf8')
    const committedHtml = readCommitted('index.html').toString('utf8')
    const builtReferences = extractIndexReferences(builtHtml)
    const committedReferences = extractIndexReferences(committedHtml)

    const builtFaviconFile = referencePath(builtFiles, builtReferences.icon)
    const builtScriptFile = referencePath(builtFiles, builtReferences.script)
    const builtStylesheetFile = referencePath(builtFiles, builtReferences.stylesheet)
    const committedFaviconFile = referencePath(committedFiles, committedReferences.icon)
    const committedScriptFile = referencePath(committedFiles, committedReferences.script)
    const committedStylesheetFile = referencePath(committedFiles, committedReferences.stylesheet)
    expect(normalizeIndexReferences(builtHtml, builtReferences))
      .toBe(normalizeIndexReferences(committedHtml, committedReferences))

    const builtCss = readBuilt(builtStylesheetFile).toString('utf8')
    const committedCss = readCommitted(committedStylesheetFile).toString('utf8')
    expect(normalizeHashedAssetReferences(builtCss)).toBe(normalizeHashedAssetReferences(committedCss))

    const builtJavaScript = readBuilt(builtScriptFile).toString('utf8')
    const committedJavaScript = readCommitted(committedScriptFile).toString('utf8')
    expect(normalizeJavaScript(builtJavaScript)).toBe(normalizeJavaScript(committedJavaScript))

    const builtBrandIconFile = oneMatching(builtFiles, /^assets\/brand-icon-[A-Za-z0-9_-]+\.png$/, 'brand icon')
    const committedBrandIconFile = oneMatching(committedFiles, /^assets\/brand-icon-[A-Za-z0-9_-]+\.png$/, 'brand icon')
    const builtIcon = readBuilt(builtBrandIconFile)
    const committedIcon = readCommitted(committedBrandIconFile)
    expect(builtIcon.equals(committedIcon)).toBe(true)

    const builtFavicon = readBuilt(builtFaviconFile)
    const committedFavicon = readCommitted(committedFaviconFile)
    expect(builtFavicon.equals(committedFavicon)).toBe(true)
  }, 30_000)

  it('matches copied Android assets byte-for-byte and fails CI when they are absent', (context) => {
    if (!existsSync(packagedDirectory)) {
      assert.equal(
        process.env.CI,
        undefined,
        'Android packaged assets are absent in CI; the mobile workflow must run npm run sync before npm test.',
      )
      context.skip(
        'Skipped Android asset comparison: apps/mobile/android/app/src/main/assets/public is absent because Capacitor copies are git-ignored; run npm run sync to create and verify them.',
      )
    }

    const packageStat = lstatSync(packagedDirectory)
    expect(packageStat.isDirectory(), 'packaged Android assets must be a directory').toBe(true)

    const builtFiles = collectFiles(distributionDirectory).sort()
    const packagedFiles = collectFiles(packagedDirectory).sort()
    const generatedAndroidFiles = ['cordova.js', 'cordova_plugins.js']

    expect(packagedFiles).toEqual([...builtFiles, ...generatedAndroidFiles].sort())
    assertResourceClosure(
      'packaged Android copy',
      packagedFiles,
      ['index.html', ...generatedAndroidFiles],
      (file) => readFileSync(resolve(packagedDirectory, file)),
    )

    for (const file of builtFiles) {
      const built = readFileSync(resolve(distributionDirectory, file))
      const packaged = readFileSync(resolve(packagedDirectory, file))
      expect(packaged.equals(built), `${file} differs between dist and Android assets`).toBe(true)
    }
  })
})
