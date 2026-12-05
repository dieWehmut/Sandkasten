import { pathToFileURL } from 'node:url';

// Only the application's top-level bundled frame may use privileged IPC. Check
// the live frame identity as well as its URL so a subframe cannot forge access.
export function trustedApplicationFrame(event, getWindowForContents, bundledUrl) {
  try {
    const sender = event?.sender;
    const frame = event?.senderFrame;
    if (!sender || frame !== sender.mainFrame || typeof frame?.url !== 'string') return false;
    const window = getWindowForContents(sender);
    if (!window || window.webContents !== sender || sender.isDestroyed() || window.isDestroyed()) return false;
    const current = new URL(frame.url);
    current.hash = '';
    return current.href === bundledUrl;
  } catch {
    return false;
  }
}

export function registerTrustedIpc({ ipcMain, bundledIndex, getWindowForContents }, register) {
  const bundledUrl = pathToFileURL(bundledIndex).href;
  const trustedIpc = {
    ...ipcMain,
    handle(channel, handler) {
      return ipcMain.handle(channel, (event, ...args) => {
        if (!trustedApplicationFrame(event, getWindowForContents, bundledUrl)) {
          throw new Error('IPC is only available to the trusted application frame');
        }
        return handler(event, ...args);
      });
    },
  };
  return register(trustedIpc);
}
