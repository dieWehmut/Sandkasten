<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { Translator } from '../i18n/locale';
import { useModalSurface } from '../composables/useModalSurface';

const props = withDefaults(defineProps<{
  open: boolean;
  file: string;
  t: Translator;
  // Deleting a file is not recoverable the way closing a tab is, so it says so.
  intent?: 'close' | 'delete';
}>(), { intent: 'close' });
const emit = defineEmits<{ discard: []; cancel: [] }>();
const { containKeydown, trapFocus } = useModalSurface(() => props.open, 'discard-changes');
const dialog = ref<HTMLElement | null>(null);
let opener: HTMLElement | null = null;

watch(() => props.open, async (open) => {
  if (open) {
    const active = document.activeElement;
    opener = active instanceof HTMLElement && !dialog.value?.contains(active) ? active : null;
    await nextTick();
    dialog.value?.querySelector<HTMLButtonElement>('[data-action="discard-cancel"]')?.focus();
  } else {
    await nextTick();
    if (opener?.isConnected) opener.focus();
    opener = null;
  }
}, { immediate: true });

onBeforeUnmount(() => {
  if (opener?.isConnected) opener.focus();
});

function onKeydown(event: KeyboardEvent): void {
  containKeydown(event);
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('cancel');
    return;
  }
  trapFocus(event, dialog.value);
}
</script>

<template>
  <div v-if="open" class="discard-layer" data-testid="discard-layer">
    <button
      type="button"
      class="discard-backdrop"
      tabindex="-1"
      :aria-label="t('discard.cancel')"
      @click="emit('cancel')"
    />
    <section
      ref="dialog"
      class="discard-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="discard-title"
      aria-describedby="discard-body"
      tabindex="-1"
      data-testid="discard-dialog"
      @keydown="onKeydown"
    >
      <h2 id="discard-title">{{ t(intent === 'delete' ? 'discard.deleteTitle' : 'discard.title') }}</h2>
      <p id="discard-body" class="discard-dialog__body">{{ t(intent === 'delete' ? 'discard.deleteBody' : 'discard.body') }}</p>
      <p class="discard-dialog__file" data-testid="discard-file">{{ file }}</p>
      <div class="discard-dialog__actions">
        <button type="button" data-action="discard-cancel" @click="emit('cancel')">
          {{ t(intent === 'delete' ? 'discard.deleteCancel' : 'discard.cancel') }}
        </button>
        <button type="button" data-action="discard-confirm" class="discard-dialog__confirm" @click="emit('discard')">
          {{ t(intent === 'delete' ? 'discard.deleteConfirm' : 'discard.confirm') }}
        </button>
      </div>
    </section>
  </div>
</template>
