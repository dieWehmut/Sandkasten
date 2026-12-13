<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { LoaderCircle, RefreshCw } from '@lucide/vue';
import type { Translator } from '../i18n/locale';

// The desktop app serves the pairing UI on a fixed loopback port. This panel is
// only an embed: the handshake, codes and connection state all live inside the
// frame, so nothing here invents a pairing form or claims a phone is connected.
const PAIRING_URL = 'http://127.0.0.1:18082/pairing?embed=1';
const PAIRING_ORIGIN = 'http://127.0.0.1:18082';
const READY_TIMEOUT_MS = 3000;

const props = defineProps<{ t: Translator }>();

const frame = ref<HTMLIFrameElement>();
// Bumping the key remounts the iframe, which is the reload: a fresh document,
// a fresh contentWindow and a fresh readiness window.
const frameKey = ref(0);
const status = ref<'waiting' | 'ready' | 'unavailable'>('waiting');
let readyTimer: ReturnType<typeof setTimeout> | undefined;

function onMessage(event: MessageEvent): void {
  // Only the pairing document itself may report readiness. Exact origin, the
  // live frame window and the agreed signal type must all line up.
  if (event.origin !== PAIRING_ORIGIN) return;
  if (!frame.value || event.source !== frame.value.contentWindow) return;
  const data: unknown = event.data;
  if (typeof data !== 'object' || data === null) return;
  if ((data as { type?: unknown }).type !== 'orchester-pairing-ready') return;
  status.value = 'ready';
  clearTimeout(readyTimer);
  readyTimer = undefined;
}

function armReadinessWindow(): void {
  clearTimeout(readyTimer);
  readyTimer = setTimeout(() => {
    if (status.value === 'waiting') status.value = 'unavailable';
  }, READY_TIMEOUT_MS);
}

function reload(): void {
  status.value = 'waiting';
  frameKey.value += 1;
  armReadinessWindow();
}

function statusKey(): 'settings.pairingLoading' | 'settings.pairingReady' | 'settings.pairingUnavailable' {
  if (status.value === 'waiting') return 'settings.pairingLoading';
  return status.value === 'ready' ? 'settings.pairingReady' : 'settings.pairingUnavailable';
}

onMounted(() => {
  window.addEventListener('message', onMessage);
  armReadinessWindow();
});
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage);
  clearTimeout(readyTimer);
  readyTimer = undefined;
});
</script>

<template>
  <section class="settings-card settings-pairing" data-testid="settings-pairing">
    <div class="settings-card__header"><h2>{{ props.t('settings.pairingTitle') }}</h2></div>
    <p class="settings-card__note">{{ props.t('settings.pairingDescription') }}</p>
    <p class="settings-card__note settings-pairing__scope">{{ props.t('settings.pairingLanNote') }}</p>
    <p class="settings-pairing__status" role="status" :data-state="status">
      <LoaderCircle v-if="status === 'waiting'" class="settings-pairing__spinner" :size="13" aria-hidden="true" />
      <i v-else aria-hidden="true" />
      <span>{{ props.t(statusKey()) }}</span>
    </p>
    <div v-if="status === 'unavailable'" class="settings-pairing__fallback" data-testid="pairing-fallback">
      <p>{{ props.t('settings.pairingHint') }}</p>
      <button type="button" class="settings-pairing__reload" data-action="pairing-reload" @click="reload"><RefreshCw :size="13" aria-hidden="true" />{{ props.t('settings.pairingReload') }}</button>
    </div>
    <iframe
      v-show="status !== 'unavailable'"
      ref="frame"
      :key="frameKey"
      class="settings-pairing__frame"
      :src="PAIRING_URL"
      :title="props.t('settings.pairingTitle')"
      referrerpolicy="no-referrer"
    />
  </section>
</template>
