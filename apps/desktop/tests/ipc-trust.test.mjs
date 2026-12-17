import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { IPC_CHANNELS } from '../src/ipc.mjs';
import { registerTrustedIpc } from '../src/ipc-trust.mjs';

function harness() {
  const handlers = new Map();
  const calls = [];
  const sender = {
    isDestroyed: () => false,
    mainFrame: { url: 'file:///opt/sandkasten/web/index.html#workspace' },
  };
  const window = { webContents: sender, isDestroyed: () => false };
  registerTrustedIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    bundledIndex: path.resolve('/opt/sandkasten/web/index.html'),
    getWindowForContents: (contents) => contents === sender ? window : undefined,
  }, (ipcMain) => {
    for (const channel of [
      IPC_CHANNELS.workspaceRead,
      IPC_CHANNELS.workspaceWrite,
      IPC_CHANNELS.localRun,
      IPC_CHANNELS.isolatedRun,
      IPC_CHANNELS.remoteOpen,
      IPC_CHANNELS.chromeSetTheme,
    ]) ipcMain.handle(channel, () => calls.push(channel));
  });
  return { handlers, calls, sender };
}

test('trusted IPC registration permits the bundled top-level frame', async (t) => {
  const { handlers, calls, sender } = harness();
  for (const [channel, handler] of handlers) {
    await t.test(channel, async () => handler({ sender, senderFrame: sender.mainFrame }));
  }
  assert.equal(calls.length, handlers.size);
});

test('trusted IPC registration rejects frames outside the application window', async (t) => {
  const { handlers, calls, sender } = harness();
  const events = [
    {},
    { sender, senderFrame: { url: sender.mainFrame.url } },
    { sender, senderFrame: { ...sender.mainFrame, url: 'https://example.com/' } },
    { sender, senderFrame: { ...sender.mainFrame, url: 'sandkasten-preview://preview/token-1' } },
    { sender: { ...sender, isDestroyed: () => true }, senderFrame: sender.mainFrame },
  ];
  for (const [index, event] of events.entries()) {
    await t.test(`untrusted event ${index + 1}`, async () => {
      for (const handler of handlers.values()) {
        assert.throws(() => handler(event), /trusted application frame/);
      }
    });
  }
  assert.deepEqual(calls, []);
});
