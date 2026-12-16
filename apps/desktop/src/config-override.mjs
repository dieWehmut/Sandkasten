import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function resolveApiBaseUrl(environment = process.env) {
  const value = environment.SANDKASTEN_API_BASE_URL;
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\/+$/, '');
}

function assertSafeApiBaseUrl(apiBaseUrl) {
  if (typeof apiBaseUrl !== 'string') throw new Error('an API base URL string is required');
  if (apiBaseUrl.includes('\n') || apiBaseUrl.includes('\r')) {
    throw new Error('the API base URL must not contain newline characters');
  }
}

// The desktop window loads a local file, so the policy is carried by a meta
// tag in the staged index.html instead of a response header. The shared web
// distribution stays untouched for the hosted deployment, whose API origin is
// different from the desktop backend.
export function injectContentSecurityPolicy(html, policy) {
  if (typeof html !== 'string') throw new Error('the distribution index.html must be text');
  if (typeof policy !== 'string' || policy.trim() === '') throw new Error('a Content-Security-Policy string is required');
  if (/[\r\n<>]/.test(policy)) throw new Error('the Content-Security-Policy must not contain markup or newlines');
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (!head) throw new Error('the web distribution index.html has no <head> element for the Content-Security-Policy');
  const attribute = policy.trim().replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${attribute}">`;
  const insertAt = head.index + head[0].length;
  return `${html.slice(0, insertAt)}\n    ${meta}${html.slice(insertAt)}`;
}

// The web distribution is committed as the shared installer/Pages payload, so
// desktop-only settings (an API origin and the Content-Security-Policy) are
// staged into one reusable scratch copy instead of rewriting the tracked files.
// With neither setting the distribution loads in place.
export async function prepareDistribution(sourceDirectory, { apiBaseUrl, stageRoot, contentSecurityPolicy } = {}) {
  assertSafeApiBaseUrl(apiBaseUrl ?? '');
  const policy = contentSecurityPolicy === undefined ? '' : contentSecurityPolicy;
  if (policy !== '' && (typeof policy !== 'string' || policy.trim() === '')) {
    throw new Error('a Content-Security-Policy string is required');
  }
  if (!apiBaseUrl && policy === '') return sourceDirectory;

  const stage = path.join(stageRoot, 'webui-runtime');
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await cp(sourceDirectory, stage, { recursive: true });
  if (apiBaseUrl) {
    await writeFile(
      path.join(stage, 'config.js'),
      `globalThis.SANDKASTEN_CONFIG = { apiBaseUrl: ${JSON.stringify(apiBaseUrl)} };\n`,
    );
  }
  if (policy !== '') {
    const indexPath = path.join(stage, 'index.html');
    const html = await readFile(indexPath, 'utf8');
    await writeFile(indexPath, injectContentSecurityPolicy(html, policy), 'utf8');
  }
  return stage;
}
