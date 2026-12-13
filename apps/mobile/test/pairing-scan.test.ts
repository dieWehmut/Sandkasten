import { effectScope, nextTick, ref, watch, type Ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const scanPairing = vi.hoisted(() => vi.fn<() => Promise<{ address: string; code: string; expiresAt: number }>>());
vi.mock('../src/companion', () => ({ companion: { scanPairing } }));

import { usePairingScan } from '../src/composables/use-pairing-scan';

let scope: ReturnType<typeof effectScope>;
let stored: Map<string, string>;
let address: Ref<string>, token: Ref<string>;
let pairing: ReturnType<typeof usePairingScan>;

function mount() {
  scope = effectScope();
  scope.run(() => {
    address = ref(''); token = ref('');
    pairing = usePairingScan(address, token);
  });
  return pairing;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
  stored = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => stored.set(k, v),
    removeItem: (k: string) => stored.delete(k),
  });
  scanPairing.mockReset();
  mount();
});
afterEach(() => { scope.stop(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const soon = () => Date.now() + 60_000;

it('fills the scanned address and code, keeping the code despite an address watcher that clears tokens', async () => {
  // A target-change reset like the discovery list must not wipe the new code.
  watch(address, () => { token.value = ''; });
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'pair-code', expiresAt: soon() });
  await pairing.scan();
  await nextTick();
  expect(address.value).toBe('http://10.0.0.8:18082');
  expect(token.value).toBe('pair-code');
  expect(pairing.state.value).toBe('ready');
  expect(pairing.scannedAddress.value).toBe('http://10.0.0.8:18082');
  expect(pairing.remainingSeconds.value).toBe(60);
  expect([...stored.entries()]).toEqual([]);
});

it('normalizes a bare LAN host to the default API port and accepts second-based expiry', async () => {
  scanPairing.mockResolvedValue({ address: '10.0.0.8', code: 'c', expiresAt: Math.floor(soon() / 1000) });
  await pairing.scan();
  expect(address.value).toBe('https://10.0.0.8:8080');
  expect(pairing.state.value).toBe('ready');
  expect(pairing.remainingSeconds.value).toBe(60);
});

it('counts down and retracts the filled code when it expires, then allows a retry', async () => {
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'first', expiresAt: Date.now() + 3000 });
  await pairing.scan();
  await vi.advanceTimersByTimeAsync(2000);
  expect(pairing.remainingSeconds.value).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(pairing.state.value).toBe('expired');
  expect(token.value).toBe('');
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'second', expiresAt: soon() });
  await pairing.scan();
  expect(pairing.state.value).toBe('ready');
  expect(token.value).toBe('second');
});

it('keeps a token the user typed over the scanned code when it expires', async () => {
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'scanned', expiresAt: Date.now() + 2000 });
  await pairing.scan();
  token.value = 'typed-by-user';
  await nextTick();
  expect(pairing.state.value).toBe('idle');
  await vi.advanceTimersByTimeAsync(5000);
  expect(token.value).toBe('typed-by-user');
});

it('invalidates the confirmation when the address changes after a scan', async () => {
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'scanned', expiresAt: soon() });
  await pairing.scan();
  address.value = 'http://10.0.0.9:18082';
  await nextTick();
  expect(pairing.state.value).toBe('idle');
  expect(token.value).toBe('');
});

it('treats a rejected scan as retryable error and a cancellation as its own state', async () => {
  scanPairing.mockRejectedValueOnce(new Error('camera unavailable'));
  await pairing.scan();
  expect(pairing.state.value).toBe('error');
  expect(address.value).toBe('');
  expect(token.value).toBe('');
  scanPairing.mockRejectedValueOnce(new Error('Scan cancelled'));
  await pairing.scan();
  expect(pairing.state.value).toBe('cancelled');
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'ok', expiresAt: soon() });
  await pairing.scan();
  expect(pairing.state.value).toBe('ready');
});

it('rejects malformed payloads and already-expired codes without touching the form', async () => {
  scanPairing.mockResolvedValueOnce({ address: 'not a host', code: 'c', expiresAt: soon() });
  await pairing.scan();
  expect(pairing.state.value).toBe('error');
  scanPairing.mockResolvedValueOnce({ address: 'http://10.0.0.8:18082', code: '', expiresAt: soon() });
  await pairing.scan();
  expect(pairing.state.value).toBe('error');
  scanPairing.mockResolvedValueOnce({ address: 'http://10.0.0.8:18082', code: 'old', expiresAt: Date.now() - 1 });
  await pairing.scan();
  expect(pairing.state.value).toBe('expired');
  expect(address.value).toBe('');
  expect(token.value).toBe('');
});

it('ignores repeated taps while the camera is open and stops the countdown on dispose', async () => {
  let resolve!: (value: { address: string; code: string; expiresAt: number }) => void;
  scanPairing.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const first = pairing.scan();
  await pairing.scan();
  expect(scanPairing).toHaveBeenCalledTimes(1);
  resolve({ address: 'http://10.0.0.8:18082', code: 'c', expiresAt: soon() });
  await first;
  expect(pairing.state.value).toBe('ready');
  scope.stop();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(pairing.remainingSeconds.value).toBe(60);
  mount();
});

it('never logs or stores the scanned code', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  scanPairing.mockResolvedValue({ address: 'http://10.0.0.8:18082', code: 'secret-code', expiresAt: soon() });
  await pairing.scan();
  scanPairing.mockRejectedValue(new Error('boom'));
  await pairing.scan();
  for (const spy of [log, info, warn, error]) {
    for (const call of spy.mock.calls) expect(JSON.stringify(call)).not.toContain('secret-code');
  }
  for (const value of stored.values()) expect(value).not.toContain('secret-code');
});
