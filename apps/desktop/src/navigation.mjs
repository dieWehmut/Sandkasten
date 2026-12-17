import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The brand icon lives in the app's build resources and is shared by the window,
// the packaged executable, and the installer so every surface shows the same mark.
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP_ICON_PATH = path.join(appRoot, 'build', 'icon.png');

export function isBundledUrl(target, bundledIndex) {
  if (typeof target !== 'string' || target === '') return false;
  try {
    const parsed = new URL(target);
    // A non-empty file URL authority names another host, not a local bundle path.
    if (parsed.protocol !== 'file:' || parsed.host !== '') return false;
    const root = path.dirname(path.resolve(bundledIndex));
    const candidate = path.resolve(decodeURIComponent(parsed.pathname.replace(/^\/(?=[A-Za-z]:)/, '')));
    const relative = path.relative(root, candidate);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  } catch {
    // Reject malformed URLs and percent escapes instead of failing navigation handling.
    return false;
  }
}

export function shouldOpenExternally(target) {
  if (typeof target !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:';
}

export const WINDOW_CHROME_THEMES = {
  // Match the shared Light Modern / Dark Modern title bar.
  light: { color: '#f8f8f8', symbolColor: '#1e1e1e', height: 35 },
  dark: { color: '#191a1b', symbolColor: '#bfbfbf', height: 35 },
};

// The Go API listens on 127.0.0.1:8080 by default; localhost is the same
// loopback backend under its other host name.
export const LOCAL_BACKEND_ORIGINS = Object.freeze(['http://127.0.0.1:8080', 'http://localhost:8080']);

// The pairing panel embeds the desktop pairing service from its fixed loopback
// port; only those exact origins may be framed by the workbench document.
export const PAIRING_FRAME_ORIGINS = Object.freeze(['http://127.0.0.1:18082', 'http://localhost:18082']);

// Desktop previews load from a dedicated standard scheme instead of srcdoc.
// A srcdoc iframe inherits the workbench CSP, which correctly forbids inline
// scripts, eval and blob images; a separate scheme gets its own response headers
// and origin while staying sandboxed and without any preload bridge.
export const PREVIEW_SCHEME = 'sandkasten-preview';
export const PREVIEW_HOST = 'preview';
export const PREVIEW_ORIGIN = `${PREVIEW_SCHEME}://${PREVIEW_HOST}`;
export const PREVIEW_CONTENT_SECURITY_POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
export const PREVIEW_SCHEME_PRIVILEGES = Object.freeze({
  standard: true,
  secure: true,
  bypassCSP: false,
  allowServiceWorkers: false,
  supportFetchAPI: false,
  corsEnabled: false,
  stream: false,
  codeCache: false,
});

function configuredApiOrigin(apiBaseUrl) {
  if (typeof apiBaseUrl !== 'string' || apiBaseUrl.trim() === '') return '';
  try {
    const parsed = new URL(apiBaseUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

// The renderer is loaded from file://, so scripts and markup stay same-origin.
// The inline-style allowance is genuinely required by the built UI: xterm and
// CodeMirror create <style> elements at runtime. Network access is restricted
// to the local backend plus an explicitly configured desktop API origin.
// Frames are limited to the workbench origin, the isolated preview scheme, and
// the fixed loopback pairing service.
export function createContentSecurityPolicy({ apiBaseUrl = '' } = {}) {
  const connectSources = ["'self'", ...LOCAL_BACKEND_ORIGINS];
  const configured = configuredApiOrigin(apiBaseUrl);
  if (configured && !connectSources.includes(configured)) connectSources.push(configured);
  const frameSources = ["'self'", `${PREVIEW_SCHEME}:`, ...PAIRING_FRAME_ORIGINS];
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    `connect-src ${connectSources.join(' ')}`,
    `frame-src ${frameSources.join(' ')}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; ');
}

export function isApplicationDocumentUrl(target, { appOrigin = '' } = {}) {
  if (typeof target !== 'string' || target === '') return false;
  try {
    const parsed = new URL(target);
    if (parsed.protocol === 'file:' && parsed.host === '') return true;
    if (typeof appOrigin === 'string' && appOrigin.trim() !== '') {
      return parsed.origin === new URL(appOrigin.trim()).origin;
    }
    return false;
  } catch {
    return false;
  }
}

function checkedContentSecurityPolicy(policy) {
  if (typeof policy !== 'string' || policy.trim() === '') {
    throw new Error('a Content-Security-Policy string is required');
  }
  return policy.trim();
}

// Attach the policy to every application document response in the application
// session. Other responses in the same session (the pairing page, API calls)
// keep their own headers: replacing them would add frame-ancestors 'none' to
// the embeddable pairing document and break its own scripts. The staged
// index.html also repeats the policy as a meta tag because file:// documents do
// not always expose response headers to webRequest. A provider function lets
// the main process replace the policy when the desktop API endpoint changes.
export function applyContentSecurityPolicy({ session, policy, appOrigin = '', isApplicationRequest } = {}) {
  if (!session?.webRequest || typeof session.webRequest.onHeadersReceived !== 'function') {
    throw new Error('an Electron session with webRequest is required for the Content-Security-Policy');
  }
  const resolvePolicy = typeof policy === 'function' ? policy : () => policy;
  checkedContentSecurityPolicy(resolvePolicy());
  const matchesApplication = typeof isApplicationRequest === 'function'
    ? isApplicationRequest
    : (details) => isApplicationDocumentUrl(details?.url, { appOrigin });
  session.webRequest.onHeadersReceived((details, callback) => {
    if (!matchesApplication(details)) {
      callback({});
      return;
    }
    const currentPolicy = checkedContentSecurityPolicy(resolvePolicy());
    const responseHeaders = { ...(details?.responseHeaders ?? {}) };
    for (const name of Object.keys(responseHeaders)) {
      if (name.toLowerCase() === 'content-security-policy') delete responseHeaders[name];
    }
    responseHeaders['Content-Security-Policy'] = [currentPolicy];
    callback({ responseHeaders });
  });
}

export function previewUrlFor(token) {
  if (typeof token !== 'string' || token === '') throw new Error('a preview token is required');
  return `${PREVIEW_ORIGIN}/${encodeURIComponent(token)}`;
}

export function previewTokenFromUrl(target) {
  if (typeof target !== 'string' || target === '') return '';
  try {
    const parsed = new URL(target);
    if (parsed.protocol !== `${PREVIEW_SCHEME}:` || parsed.hostname !== PREVIEW_HOST || parsed.port !== '') return '';
    if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return '';
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length !== 1) return '';
    return decodeURIComponent(segments[0]);
  } catch {
    return '';
  }
}

export function createPreviewStore({ limit = 32, createToken = () => randomUUID() } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('the preview store limit must be a positive integer');
  if (typeof createToken !== 'function') throw new Error('a preview token factory is required');
  const entries = new Map();
  return {
    show(html) {
      if (typeof html !== 'string') throw new Error('preview HTML must be text');
      const token = createToken();
      if (typeof token !== 'string' || token === '') throw new Error('a preview token is required');
      entries.delete(token);
      entries.set(token, html);
      while (entries.size > limit) entries.delete(entries.keys().next().value);
      return previewUrlFor(token);
    },
    resolve(url) {
      const token = previewTokenFromUrl(url);
      return token === '' ? undefined : entries.get(token);
    },
    release(url) {
      const token = previewTokenFromUrl(url);
      return token === '' ? false : entries.delete(token);
    },
    get size() {
      return entries.size;
    },
  };
}

function previewTextResponse(status, body) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-security-policy': "default-src 'none'",
      'cache-control': 'no-store',
    },
  });
}

export function previewProtocolResponse(store, request) {
  if (!store || typeof store.resolve !== 'function') throw new Error('a preview store is required');
  if (!request || request.method !== 'GET') return previewTextResponse(405, 'Method not allowed');
  const html = store.resolve(request.url);
  if (typeof html !== 'string') return previewTextResponse(404, 'Not found');
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': PREVIEW_CONTENT_SECURITY_POLICY,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function createPreviewProtocolHandler(store) {
  if (!store || typeof store.resolve !== 'function') throw new Error('a preview store is required');
  return (request) => previewProtocolResponse(store, request);
}

export function registerPreviewScheme(protocol) {
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== 'function') {
    throw new Error('an Electron protocol module is required to register the preview scheme');
  }
  protocol.registerSchemesAsPrivileged([{ scheme: PREVIEW_SCHEME, privileges: { ...PREVIEW_SCHEME_PRIVILEGES } }]);
}

export function createWindowOptions({ preloadPath, bundledIndex, title = 'Sandkasten', icon = APP_ICON_PATH, platform = process.platform } = {}) {
  return {
    show: false,
    title,
    icon,
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: WINDOW_CHROME_THEMES.light.color,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    ...(platform === 'darwin'
      ? { trafficLightPosition: { x: 12, y: 10 } }
      : { titleBarOverlay: { ...WINDOW_CHROME_THEMES.light } }),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: preloadPath,
      additionalArguments: bundledIndex ? [`--sandkasten-index=${pathToFileURL(bundledIndex).href}`] : [],
    },
  };
}

export function applyWindowChromePolicy({ window, platform = process.platform }) {
  if (platform === 'darwin') return;
  window.setMenuBarVisibility(false);
  window.webContents.on('before-input-event', (event, input) => {
    // autoHideMenuBar otherwise restores a second row on bare Alt. Suppress only
    // that toggle; command shortcuts and AltGr/IME combinations keep working.
    if (input.key === 'Alt' && !input.control && !input.meta && !input.shift) event.preventDefault();
  });
}

export function applyNavigationPolicy({ webContents, bundledIndex, openExternal }) {
  webContents.setWindowOpenHandler(({ url }) => {
    if (shouldOpenExternally(url)) openExternal(url);
    return { action: 'deny' };
  });

  webContents.on('will-navigate', (event, url) => {
    if (isBundledUrl(url, bundledIndex)) return;
    event.preventDefault();
    if (shouldOpenExternally(url)) openExternal(url);
  });

  if (typeof webContents.on === 'function') {
    webContents.on('will-attach-webview', (event) => event.preventDefault());
  }
}
