import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The renderer's endpoint override is stored in localStorage for every profile;
// the desktop main process mirrors it into its own file so the CSP for the next
// launch already allows the configured origin before the renderer boots.
export function normalizeDesktopApiBaseUrl(value) {
  if (typeof value !== 'string') throw new Error('an API base URL string is required');
  const trimmed = value.trim();
  if (trimmed === '') return '';
  if (trimmed.includes('\n') || trimmed.includes('\r')) {
    throw new Error('the API base URL must not contain newline characters');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('the API base URL must be an absolute http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('the API base URL must use http or https');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

export async function readStoredApiBaseUrl(file) {
  if (typeof file !== 'string' || file === '') return '';
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return '';
  }
  try {
    const parsed = JSON.parse(raw);
    return normalizeDesktopApiBaseUrl(parsed?.apiBaseUrl ?? '');
  } catch {
    return '';
  }
}

export async function writeStoredApiBaseUrl(file, value) {
  if (typeof file !== 'string' || file === '') throw new Error('an API endpoint store path is required');
  const normalized = normalizeDesktopApiBaseUrl(value);
  if (normalized === '') {
    await rm(file, { force: true });
    return '';
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ apiBaseUrl: normalized })}\n`, 'utf8');
  return normalized;
}

// The user's saved override wins over the environment default, matching the
// renderer's configured > bundled > desktop-local precedence.
export function resolveApiBaseUrl(environment = process.env, storedApiBaseUrl = '') {
  try {
    const stored = normalizeDesktopApiBaseUrl(storedApiBaseUrl);
    if (stored !== '') return stored;
  } catch {
    // An invalid stored override falls back to the environment setting.
  }
  const value = environment?.SANDKASTEN_API_BASE_URL;
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\/+$/, '');
}

function checkedContentSecurityPolicy(policy) {
  if (typeof policy !== 'string' || policy.trim() === '') throw new Error('a Content-Security-Policy string is required');
  const trimmed = policy.trim();
  if (/[\r\n<>]/.test(trimmed)) throw new Error('the Content-Security-Policy must not contain markup or newlines');
  return trimmed;
}

function contentSecurityPolicyMeta(policy) {
  const attribute = policy.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `<meta http-equiv="Content-Security-Policy" content="${attribute}">`;
}

// The desktop window loads a local file, so the policy is carried by a meta
// tag in the staged index.html instead of a response header. The shared web
// distribution stays untouched for the hosted deployment, whose API origin is
// different from the desktop backend.
export function injectContentSecurityPolicy(html, policy) {
  if (typeof html !== 'string') throw new Error('the distribution index.html must be text');
  const checked = checkedContentSecurityPolicy(policy);
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (!head) throw new Error('the web distribution index.html has no <head> element for the Content-Security-Policy');
  const meta = contentSecurityPolicyMeta(checked);
  const insertAt = head.index + head[0].length;
  return `${html.slice(0, insertAt)}\n    ${meta}${html.slice(insertAt)}`;
}

export function replaceContentSecurityPolicyMeta(html, policy) {
  if (typeof html !== 'string') throw new Error('the distribution index.html must be text');
  const checked = checkedContentSecurityPolicy(policy);
  const meta = contentSecurityPolicyMeta(checked);
  const pattern = /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*>/i;
  if (!pattern.test(html)) return injectContentSecurityPolicy(html, checked);
  return html.replace(pattern, meta);
}

export async function updateDistributionContentSecurityPolicy(directory, contentSecurityPolicy) {
  if (typeof directory !== 'string' || directory === '') throw new Error('a distribution directory is required');
  const checked = checkedContentSecurityPolicy(contentSecurityPolicy);
  const indexPath = path.join(directory, 'index.html');
  const html = await readFile(indexPath, 'utf8');
  await writeFile(indexPath, replaceContentSecurityPolicyMeta(html, checked), 'utf8');
  return indexPath;
}

function assertSafeApiBaseUrl(apiBaseUrl) {
  if (typeof apiBaseUrl !== 'string') throw new Error('an API base URL string is required');
  if (apiBaseUrl.includes('\n') || apiBaseUrl.includes('\r')) {
    throw new Error('the API base URL must not contain newline characters');
  }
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
