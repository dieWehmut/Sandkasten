import { computed, nextTick, onScopeDispose, ref, watch, type Ref } from 'vue'
import { companion, type PairingScan } from '../companion'
import { normalizeAddress } from '../client'

export type PairingScanState = 'idle' | 'scanning' | 'ready' | 'expired' | 'cancelled' | 'error'

function isCancellation(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause ?? '')
  return /cancel/i.test(message)
}

// Drives the QR pairing flow. The scanned code only ever lives in the form's
// token model; nothing here logs it or writes it to local storage.
export function usePairingScan(address: Ref<string>, token: Ref<string>) {
  const state = ref<PairingScanState>('idle')
  const scannedAddress = ref('')
  const expiresAt = ref(0)
  const now = ref(0)
  let scannedCode = ''
  let ticker: ReturnType<typeof setInterval> | undefined
  let disposed = false

  const remainingSeconds = computed(() => Math.max(0, Math.ceil((expiresAt.value - now.value) / 1000)))

  function stopTicker() { clearInterval(ticker); ticker = undefined }
  function invalidate() {
    stopTicker()
    // Retract only a code this flow filled in; a token the user typed stays.
    if (scannedCode && token.value === scannedCode) token.value = ''
    scannedCode = ''
    scannedAddress.value = ''
    expiresAt.value = 0
    if (state.value !== 'scanning') state.value = 'idle'
  }
  function expire() {
    stopTicker()
    // Only retract the code we filled in; a token the user typed stays put.
    if (token.value === scannedCode) token.value = ''
    scannedCode = ''
    state.value = 'expired'
  }

  async function scan() {
    if (state.value === 'scanning' || disposed) return
    invalidate()
    state.value = 'scanning'
    let payload: PairingScan
    try {
      payload = await companion.scanPairing()
    } catch (cause) {
      if (!disposed) state.value = isCancellation(cause) ? 'cancelled' : 'error'
      return
    }
    if (disposed) return
    const rawAddress = typeof payload?.address === 'string' ? payload.address.trim() : ''
    const code = typeof payload?.code === 'string' ? payload.code : ''
    const rawExpiry = typeof payload?.expiresAt === 'number' && Number.isFinite(payload.expiresAt) ? payload.expiresAt : 0
    // A millisecond timestamp below 1e12 would already be in the past, so a
    // native clock reporting seconds is scaled up instead of rejected.
    const expiry = rawExpiry > 0 && rawExpiry < 1e12 ? rawExpiry * 1000 : rawExpiry
    let target = ''
    try { target = normalizeAddress(rawAddress) } catch { state.value = 'error'; return }
    if (!code.trim() || expiry <= 0) { state.value = 'error'; return }
    if (expiry <= Date.now()) { state.value = 'expired'; return }
    scannedAddress.value = target
    scannedCode = code
    // Switch the target first and let address watchers flush before the
    // credential lands, so a target-change reset cannot wipe the new code.
    address.value = target
    await nextTick()
    if (disposed) return
    token.value = code
    expiresAt.value = expiry
    now.value = Date.now()
    state.value = 'ready'
    stopTicker()
    ticker = setInterval(() => { now.value = Date.now(); if (now.value >= expiry) expire() }, 1000)
  }

  watch(address, (next) => { if (state.value === 'ready' && next !== scannedAddress.value) invalidate() })
  watch(token, (next) => { if (state.value === 'ready' && next !== scannedCode) invalidate() })
  onScopeDispose(() => { disposed = true; stopTicker() })

  return { state, scannedAddress, remainingSeconds, scan }
}
