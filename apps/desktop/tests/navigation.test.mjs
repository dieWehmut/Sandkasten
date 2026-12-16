import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import * as navigation from '../src/navigation.mjs';

import { applyContentSecurityPolicy, createContentSecurityPolicy, createWindowOptions, isBundledUrl, shouldOpenExternally } from '../src/navigation.mjs';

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
  listener({}, (result) => { empty = result; });
  assert.deepEqual(empty.responseHeaders, { 'Content-Security-Policy': [policy] });

  assert.throws(() => applyContentSecurityPolicy({ session: {}, policy }), /session/i);
  assert.throws(() => applyContentSecurityPolicy({ session, policy: '   ' }), /Content-Security-Policy/i);
});

test('window options keep isolation, sandboxing, and no Node integration', () => {
  const options = createWindowOptions({ preloadPath: '/srv/apps/desktop/src/preload.mjs' });
  assert.equal(options.webPreferences.contextIsolation, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(options.webPreferences.sandbox, true);
  assert.equal(options.webPreferences.preload, '/srv/apps/desktop/src/preload.mjs');
  assert.equal(options.webPreferences.webSecurity, true);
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
