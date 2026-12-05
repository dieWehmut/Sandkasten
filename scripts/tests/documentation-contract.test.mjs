import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const documentationFiles = [
  'README.md',
  'handbuch/README.en.md',
  'handbuch/README.ja.md',
  'handbuch/README.zh-TW.md',
  'handbuch/api.md',
  'handbuch/architecture.md',
  'handbuch/deployment.md',
  'handbuch/runner-security.md',
  'apps/cli/README.md',
  'apps/desktop/README.md',
  'apps/mobile/README.md',
  'apps/web/README.md',
];

function repositoryPathExists(relativePath) {
  return existsSync(path.join(repositoryRoot, relativePath));
}

test('documentation links and repository paths resolve', () => {
  const failures = [];
  for (const document of documentationFiles) {
    const text = readFileSync(path.join(repositoryRoot, document), 'utf8');
    for (const [index, line] of text.split('\n').entries()) {
      for (const match of line.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = decodeURIComponent(match[1].split(/\s/)[0].split('#')[0]);
        if (!target || /^(?:https?:|mailto:)/.test(target)) continue;
        if (!existsSync(path.resolve(repositoryRoot, path.dirname(document), target))) {
          failures.push(`${document}:${index + 1}: link ${match[1]}`);
        }
      }
      for (const match of line.matchAll(/`((?:apps|docs|handbuch|werkzeug|einsatz|schnittstelle|speicher|vertrag|laeufer|scripts|wurzelwerk|beispiele|pruefung|\.github)\/[^`\n]+)`/g)) {
        const target = match[1].replace(/\/$/, '');
        if (/[<${}*]|\s/.test(target) || target.includes('node_modules')) continue;
        if (!repositoryPathExists(target)) failures.push(`${document}:${index + 1}: path ${target}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test('API runtime table covers the current configuration registry', () => {
  const apiDocumentation = readFileSync(path.join(repositoryRoot, 'handbuch/api.md'), 'utf8');
  const configuration = readFileSync(path.join(repositoryRoot, 'schnittstelle/internal/config/config.go'), 'utf8');
  const languageBlock = configuration.match(/SANDKASTEN_RUNTIME_LANGUAGES", \[\]string\{([\s\S]*?)\n\t\}\)/);
  assert.ok(languageBlock, 'the API language registry must remain readable');
  const languages = [...languageBlock[1].matchAll(/"([a-z0-9]+)"/g)].map((match) => match[1]);
  assert.equal(languages.length, 58);
  const documentedLanguages = [...apiDocumentation.matchAll(/^\| `([a-z0-9]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(new Set(documentedLanguages), new Set(languages));
});
