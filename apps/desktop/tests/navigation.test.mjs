import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import * as navigation from '../src/navigation.mjs';

import {
  applyContentSecurityPolicy,
  createContentSecurityPolicy,
  createPreviewProtocolHandler,
  createPreviewStore,
  createWindowOptions,
  isApplicationDocumentUrl,
  isBundledUrl,
  PREVIEW_CONTENT_SECURITY_POLICY,
  PREVIEW_ORIGIN,
  PREVIEW_SCHEME,
  previewProtocolResponse,
  previewTokenFromUrl,
  registerPreviewScheme,
  shouldOpenExternally,
} from '../src/navigation.mjs';
import { trustedApplicationFrame } from '../src/ipc-trust.mjs';

const bundledIndex = path.resolve('/srv/apps/web/dist/index.html');

test('bundled URLs stay in the window', () => {
  assert.equal(isBundledUrl(pathToFileURL(bundledIndex).href, bundledIndex), true);
  assert.equal(isBundledUrl('file:///srv/apps/web/dist/app.js', bundledIndex), true);
  assert.equal(isBundledUrl('file:///srv/apps/web/dist/nested/asset.css', bundledIndex), true);
  assert.equal(isBundledUrl('file:///srv/apps/web/dist/my%20app.js', bundledIndex), true);
});

test('external origins are denied and handed to the OS browser', () => {
  assert.equal(isBundledUrl('https://example.com/', bundledIndex), false);
  assert.equal(isBundledUrl('http://127.0.0.1:8080/v1/runtimes', bundledIndex), false);
  assert.equal(isBundledUrl('file:///etc/passwd', bundledIndex), false);
  assert.equal(shouldOpenExternally('https://run.example.com'), true);
  assert.equal(shouldOpenExternally('http://example.com'), true);
  assert.equal(shouldOpenExternally('file:///srv/apps/web/dist/index.html'), false);
  assert.equal(shouldOpenExternally('javascript:alert(1)'), false);
  assert.equal(shouldOpenExternally(undefined), false);
});

test('localhost file URLs are normalized to an empty host', () => {
  assert.equal(new URL('file://localhost/srv/apps/web/dist/index.html').host, '');
  assert.equal(isBundledUrl('file://localhost/srv/apps/web/dist/index.html', bundledIndex), true);
});

test('file URLs with a remote authority or malformed escape are rejected', () => {
  for (const target of [
    'file://attacker.example/srv/apps/web/dist/index.html',
    'file://attacker.example/srv/apps/web/dist/../%2e%2e/secret.txt',
    'file:///srv/apps/web/dist/%',
    'file:///srv/apps/web/dist/%zz',
    'file:///srv/apps/web/dist/%E0%A4%A',
  ]) {
    assert.doesNotThrow(() => isBundledUrl(target, bundledIndex));
    assert.equal(isBundledUrl(target, bundledIndex), false, `${target} must be rejected`);
  }
});

test('navigation handlers deny file authorities and survive malformed escapes', () => {
  const listeners = new Map();
  let windowHandler;
  const opened = [];
  navigation.applyNavigationPolicy({
    webContents: {
      setWindowOpenHandler: (handler) => { windowHandler = handler; },
      on: (event, handler) => listeners.set(event, handler),
    },
    bundledIndex,
    openExternal: (url) => { opened.push(url); },
  });

  assert.deepEqual(windowHandler({ url: 'file://attacker.example/srv/apps/web/dist/index.html' }), { action: 'deny' });
  assert.deepEqual(windowHandler({ url: 'https://example.com/' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://example.com/']);

  let prevented = false;
  const navigate = listeners.get('will-navigate');
  for (const target of [
    'file://attacker.example/srv/apps/web/dist/index.html',
    'file:///srv/apps/web/dist/%',
  ]) {
    prevented = false;
    navigate({ preventDefault: () => { prevented = true; } }, target);
    assert.equal(prevented, true, `${target} must not navigate the application window`);
  }
  prevented = false;
  navigate({ preventDefault: () => { prevented = true; } }, pathToFileURL(bundledIndex).href);
  assert.equal(prevented, false, 'the bundled index must remain navigable');

  let webviewPrevented = false;
  listeners.get('will-attach-webview')({ preventDefault: () => { webviewPrevented = true; } });
  assert.equal(webviewPrevented, true, 'the workbench window never attaches a webview guest');
});

test('the content security policy is strict and only reaches the local backend', () => {
  const policy = createContentSecurityPolicy({ apiBaseUrl: 'https://run.example.com/api' });
  const directives = Object.fromEntries(policy.split('; ').map((entry) => {
    const [name, ...values] = entry.split(' ');
    return [name, values.join(' ')];
  }));
  assert.equal(directives['default-src'], "'self'");
  assert.equal(directives['script-src'], "'self'");
  assert.equal(directives['style-src'], "'self' 'unsafe-inline'");
  assert.equal(directives['object-src'], "'none'");
  assert.equal(directives['base-uri'], "'none'");
  assert.equal(directives['frame-ancestors'], "'none'");
  assert.equal(directives['form-action'], "'none'");
  assert.equal(directives['frame-src'], "'self' sandkasten-preview: http://127.0.0.1:18082 http://localhost:18082");
  assert.equal(policy.includes('unsafe-eval'), false, 'the built UI does not evaluate strings');
  assert.equal(policy.includes('*'), false, 'no wildcard origins are allowed');
  assert.match(directives['connect-src'], /http:\/\/127\.0\.0\.1:8080/);
  assert.match(directives['connect-src'], /http:\/\/localhost:8080/);
  assert.match(directives['connect-src'], /https:\/\/run\.example\.com/);
  assert.doesNotMatch(directives['connect-src'], /run\.example\.com\/api/, 'only the origin is allowed');

  const localOnly = createContentSecurityPolicy({ apiBaseUrl: 'http://127.0.0.1:8080/' });
  assert.equal((localOnly.match(/http:\/\/127\.0\.0\.1:8080/g) ?? []).length, 1);
  const invalid = createContentSecurityPolicy({ apiBaseUrl: 'javascript:alert(1)' });
  assert.equal(invalid.includes('javascript:'), false);
  assert.equal(createContentSecurityPolicy({ apiBaseUrl: 'not a url' }).includes('not a url'), false);
});

test('the content security policy is delivered as a response header through the webRequest handler', () => {
  const policy = createContentSecurityPolicy();
  let listener;
  const session = {
    webRequest: {
      onHeadersReceived(handler) {
        listener = handler;
      },
    },
  };
  assert.equal(applyContentSecurityPolicy({ session, policy }), undefined);
  assert.equal(typeof listener, 'function');

  let response;
  listener({
    url: pathToFileURL(bundledIndex).href,
    responseHeaders: {
      'content-security-policy': ['default-src *'],
      'Content-Security-Policy-Report-Only': ['default-src *'],
      'X-Existing': ['kept'],
    },
  }, (result) => { response = result; });
  assert.deepEqual(response.responseHeaders['Content-Security-Policy'], [policy]);
  assert.equal(response.responseHeaders['content-security-policy'], undefined);
  assert.deepEqual(response.responseHeaders['Content-Security-Policy-Report-Only'], ['default-src *']);
  assert.deepEqual(response.responseHeaders['X-Existing'], ['kept']);

  let empty;
  listener({ url: pathToFileURL(bundledIndex).href }, (result) => { empty = result; });
  assert.deepEqual(empty.responseHeaders, { 'Content-Security-Policy': [policy] });

  // The pairing page and loopback API responses keep their own headers; adding
  // frame-ancestors 'none' would make the pairing embed impossible.
  const pairingHeaders = { 'content-security-policy': ["default-src 'self'; frame-ancestors *"] };
  let pairing;
  listener({
    url: 'http://127.0.0.1:18082/pairing?embed=1',
    responseHeaders: pairingHeaders,
  }, (result) => { pairing = result; });
  assert.deepEqual(pairing, {}, 'non-application responses are left untouched');
  assert.deepEqual(pairingHeaders, { 'content-security-policy': ["default-src 'self'; frame-ancestors *"] });

  assert.throws(() => applyContentSecurityPolicy({ session: {}, policy }), /session/i);
  assert.throws(() => applyContentSecurityPolicy({ session, policy: '   ' }), /Content-Security-Policy/i);
});

test('the CSP provider can be replaced when the configured endpoint changes', () => {
  let current = createContentSecurityPolicy({ apiBaseUrl: 'https://first.example.com' });
  let listener;
  const session = { webRequest: { onHeadersReceived(handler) { listener = handler; } } };
  applyContentSecurityPolicy({ session, policy: () => current });

  const read = () => {
    let response;
    listener({ url: pathToFileURL(bundledIndex).href }, (result) => { response = result; });
    return response.responseHeaders['Content-Security-Policy'][0];
  };
  assert.match(read(), /connect-src [^;]*https:\/\/first\.example\.com/);
  assert.doesNotMatch(read(), /second\.example\.com/);

  current = createContentSecurityPolicy({ apiBaseUrl: 'https://second.example.com' });
  const updated = read();
  assert.match(updated, /connect-src [^;]*https:\/\/second\.example\.com/);
  assert.doesNotMatch(updated, /first\.example\.com/);
  assert.match(updated, /frame-src [^;]*sandkasten-preview:/);
});

test('the CSP header scope includes the app origin when one is supplied', () => {
  assert.equal(isApplicationDocumentUrl(pathToFileURL(bundledIndex).href), true);
  assert.equal(isApplicationDocumentUrl('file://attacker.example/index.html'), false);
  assert.equal(isApplicationDocumentUrl('http://127.0.0.1:18082/pairing?embed=1'), false);
  assert.equal(isApplicationDocumentUrl('https://app.example.com/index.html', { appOrigin: 'https://app.example.com' }), true);
  assert.equal(isApplicationDocumentUrl('https://other.example.com/index.html', { appOrigin: 'https://app.example.com' }), false);
  assert.equal(isApplicationDocumentUrl(undefined), false);
  assert.equal(isApplicationDocumentUrl('not a url'), false);

  let listener;
  const session = { webRequest: { onHeadersReceived(handler) { listener = handler; } } };
  const policy = createContentSecurityPolicy();
  applyContentSecurityPolicy({ session, policy, appOrigin: 'https://app.example.com' });
  let response;
  listener({ url: 'https://app.example.com/index.html' }, (result) => { response = result; });
  assert.deepEqual(response.responseHeaders, { 'Content-Security-Policy': [policy] });
  let pairing;
  listener({ url: 'https://other.example.com/index.html' }, (result) => { pairing = result; });
  assert.deepEqual(pairing, {});
});

test('desktop previews are served with their own scriptable policy and opaque origin', async () => {
  let counter = 0;
  const store = createPreviewStore({ limit: 2, createToken: () => `token-${++counter}` });
  const first = store.show('<h1>First</h1>');
  const second = store.show('<h1>Second</h1>');
  const third = store.show('<h1>Third</h1>');
  assert.equal(first, `${PREVIEW_ORIGIN}/token-1`);
  assert.equal(PREVIEW_ORIGIN.startsWith(`${PREVIEW_SCHEME}://`), true);
  assert.equal(first.startsWith('file:'), false);
  assert.equal(store.size, 2, 'the preview store is bounded');
  assert.equal(previewTokenFromUrl(first), 'token-1');
  assert.equal(previewTokenFromUrl('http://127.0.0.1:18082/pairing?embed=1'), '');
  assert.equal(previewTokenFromUrl(`${PREVIEW_ORIGIN}/token/extra`), '');
  assert.equal(previewTokenFromUrl(`${PREVIEW_ORIGIN}/token?x=1`), '');
  assert.equal(previewTokenFromUrl('not a url'), '');

  const handler = createPreviewProtocolHandler(store);
  assert.equal(previewProtocolResponse(store, { method: 'GET', url: second }).status, 200);
  const response = handler({ method: 'GET', url: third });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('content-security-policy'), PREVIEW_CONTENT_SECURITY_POLICY);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(PREVIEW_CONTENT_SECURITY_POLICY, /script-src 'unsafe-inline' 'unsafe-eval'/);
  assert.match(PREVIEW_CONTENT_SECURITY_POLICY, /img-src data: blob:/);
  assert.match(PREVIEW_CONTENT_SECURITY_POLICY, /connect-src 'none'/);
  assert.equal(await response.text(), '<h1>Third</h1>');
  assert.equal(handler({ method: 'GET', url: first }).status, 404, 'the oldest preview was evicted');
  assert.equal(handler({ method: 'POST', url: second }).status, 405);
  assert.equal(handler({ method: 'GET', url: 'http://127.0.0.1:18082/pairing' }).status, 404);
  assert.equal(handler({ method: 'GET', url: `${PREVIEW_ORIGIN}/missing` }).status, 404);
  assert.equal(store.release(second), true);
  assert.equal(store.release(second), false);
  assert.equal(store.release('not-a-preview-url'), false);
  assert.equal(handler({ method: 'GET', url: second }).status, 404);

  // A preview frame is never the trusted application frame that owns IPC.
  const sender = { mainFrame: { url: pathToFileURL(bundledIndex).href } };
  const window = { webContents: sender, isDestroyed: () => false };
  const previewFrame = { url: third };
  assert.equal(trustedApplicationFrame(
    { sender, senderFrame: previewFrame },
    (contents) => contents === sender ? window : undefined,
    pathToFileURL(bundledIndex).href,
  ), false, 'the preview cannot call the privileged preload bridge');
});

test('the preview scheme is standard and secure without bypassing CSP', () => {
  const registrations = [];
  registerPreviewScheme({ registerSchemesAsPrivileged: (schemes) => registrations.push(schemes) });
  assert.deepEqual(registrations, [[{
    scheme: PREVIEW_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      bypassCSP: false,
      allowServiceWorkers: false,
      supportFetchAPI: false,
      corsEnabled: false,
      stream: false,
      codeCache: false,
    },
  }]]);
  assert.equal(registrations[0][0].privileges.bypassCSP, false);
  assert.throws(() => registerPreviewScheme({}), /protocol/i);
  assert.throws(() => createPreviewStore({ limit: 0 }), /limit/i);
  assert.throws(() => createPreviewStore({ createToken: 'nope' }), /token factory/i);
  const store = createPreviewStore();
  assert.throws(() => store.show(42), /text/i);
  assert.throws(() => createPreviewProtocolHandler(null), /preview store/i);
  assert.throws(() => previewProtocolResponse(null, { method: 'GET', url: '' }), /preview store/i);
});

test('window options keep isolation, sandboxing, and no Node integration', () => {
  const options = createWindowOptions({ preloadPath: '/srv/apps/desktop/src/preload.mjs' });
  assert.equal(options.webPreferences.contextIsolation, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(options.webPreferences.sandbox, true);
  assert.equal(options.webPreferences.preload, '/srv/apps/desktop/src/preload.mjs');
  assert.equal(options.webPreferences.webSecurity, true);
  assert.equal(options.webPreferences.webviewTag, undefined, 'the workbench never enables webview guests');
  assert.equal(options.webPreferences.nodeIntegrationInSubFrames, undefined, 'iframes never gain the preload bridge');
  assert.equal(options.show, false);
});

test('Windows and Linux place native window controls in the integrated header', () => {
  for (const platform of ['win32', 'linux']) {
    const options = createWindowOptions({ platform });
    assert.equal(options.titleBarStyle, 'hidden');
    assert.equal(options.autoHideMenuBar, true);
    assert.deepEqual(options.titleBarOverlay, { color: '#f8f8f8', symbolColor: '#1e1e1e', height: 35 });
    assert.equal(options.backgroundColor, '#f8f8f8');
    assert.equal(options.frame, undefined, 'keep native resize and window controls');
  }
});

test('macOS retains native traffic lights inside the integrated header', () => {
  const options = createWindowOptions({ platform: 'darwin' });
  assert.equal(options.titleBarStyle, 'hidden');
  assert.deepEqual(options.trafficLightPosition, { x: 12, y: 10 });
  assert.equal(options.titleBarOverlay, undefined, 'macOS uses the native traffic lights');
});

test('the integrated header hides the native menu row even on bare Alt without blocking shortcuts', () => {
  const listeners = new Map();
  const visibility = [];
  const window = {
    setMenuBarVisibility: (visible) => visibility.push(visible),
    webContents: { on: (event, handler) => listeners.set(event, handler) },
  };
  assert.equal(typeof navigation.applyWindowChromePolicy, 'function');
  navigation.applyWindowChromePolicy({ window, platform: 'win32' });
  assert.deepEqual(visibility, [false]);
  const onInput = listeners.get('before-input-event');
  assert.equal(typeof onInput, 'function');
  const prevented = (input) => {
    let value = false;
    onInput({ preventDefault: () => { value = true; } }, input);
    return value;
  };
  assert.equal(prevented({ type: 'keyDown', key: 'Alt', alt: true }), true);
  assert.equal(prevented({ type: 'keyUp', key: 'Alt', alt: false }), true);
  assert.equal(prevented({ type: 'keyDown', key: 's', control: true }), false);
  assert.equal(prevented({ type: 'keyDown', key: 'F5' }), false);
  assert.equal(prevented({ type: 'keyDown', key: 'F4', alt: true }), false);
  assert.equal(prevented({ type: 'keyDown', key: 'Alt', alt: true, control: true }), false, 'AltGr input remains available');
  assert.equal(prevented({ type: 'keyDown', key: 'Alt', alt: true, shift: true }), false, 'IME switching remains available');
});

test('macOS keeps its system menu and Option-key handling', () => {
  let changed = false;
  assert.equal(typeof navigation.applyWindowChromePolicy, 'function');
  navigation.applyWindowChromePolicy({
    window: {
      setMenuBarVisibility: () => { changed = true; },
      webContents: { on: () => { changed = true; } },
    },
    platform: 'darwin',
  });
  assert.equal(changed, false);
});
