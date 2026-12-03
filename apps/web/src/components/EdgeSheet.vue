<script setup lang="ts">
import { X } from '@lucide/vue';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { lockBodyScroll, releaseSheetReturnFocus, retainSheetReturnFocus, unlockBodyScroll } from './edgeSheetState';
import { useTranslation } from '../i18n/useTranslation';
import { useModalSurface } from '../composables/useModalSurface';

const props = withDefaults(defineProps<{
  open: boolean;
  side?: 'left' | 'right';
  wide?: boolean;
  title: string;
  /**
   * Accessible names for the two dismiss controls. The history and inspector
   * sheets name their own panel, which is what a screen reader should hear; a
   * third sheet on the same edge has to say its own name instead of borrowing
   * the history wording.
   */
  dismissLabel?: string;
  closeLabel?: string;
  /** Selector for the control that should receive focus instead of the close button. */
  initialFocus?: string;
}>(), { side: 'right' });
const emit = defineEmits<{ close: [] }>();
const { containKeydown } = useModalSurface(() => props.open, 'edge-sheet');
const panel = ref<HTMLElement>();
const titleId = `edge-sheet-title-${Math.random().toString(36).slice(2)}`;
const t = useTranslation();
let returnFocus: HTMLElement | null = null;
let activePanel: HTMLElement | null = null;

function focusableElements(): HTMLElement[] {
  if (!panel.value) return [];
  return Array.from(panel.value.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((element) => !element.hasAttribute('hidden'));
}

function lockBody(): void {
  lockBodyScroll();
}

function unlockBody(): void {
  unlockBodyScroll();
}

function close(): void {
  emit('close');
}

function focusInitial(): void {
  if (!activePanel || activePanel !== panel.value) return;
  const focusable = focusableElements();
  const selector = props.initialFocus;
  const preferred = selector
    ? focusable.find((element) => element.matches(selector))
    : undefined;
  if (preferred) {
    if (document.activeElement !== preferred) preferred.focus();
    return;
  }
  if (activePanel.contains(document.activeElement)) return;
  const firstFocusable = focusable[0];
  if (firstFocusable) firstFocusable.focus();
  else panel.value?.focus();
}

function activate(): void {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  activePanel = panel.value ?? null;
  returnFocus = activePanel
    ? retainSheetReturnFocus(activePanel, focused)
    : focused?.isConnected ? focused : null;
  lockBody();
  focusInitial();
}

function deactivate(): void {
  unlockBody();
  const focusTarget = returnFocus;
  returnFocus = null;
  const closingPanel = panel.value ?? activePanel;
  activePanel = null;
  if (closingPanel) releaseSheetReturnFocus(closingPanel);
  const sheetElements = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="edge-sheet-panel"]'));
  // `v-if` can clear `panel` before the post-flush watcher runs. Keep the panel
  // that is closing so a replacement sheet is never mistaken for this one.
  const anotherSheetOpen = closingPanel
    ? sheetElements.some((element) => element !== closingPanel)
    : sheetElements.length > 1;
  if (!anotherSheetOpen && focusTarget?.isConnected) focusTarget.focus();
}

function handleKeydown(event: KeyboardEvent): void {
  containKeydown(event);
  if (event.key === 'Escape') {
    event.preventDefault();
    close();
    return;
  }
  if (event.key !== 'Tab') return;

  const focusable = focusableElements();
  if (!focusable.length) {
    event.preventDefault();
    panel.value?.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

onMounted(() => {
  if (props.open) activate();
});

watch(() => props.open, (open, wasOpen) => {
  if (open) activate();
  else if (wasOpen) deactivate();
}, { flush: 'post' });

onBeforeUnmount(() => {
  if (props.open) deactivate();
  else {
    returnFocus = null;
    activePanel = null;
  }
});
</script>

<template>
  <Transition name="edge-sheet" @after-enter="focusInitial">
    <div v-if="open" class="edge-sheet-layer" :class="`edge-sheet-layer--${side}`">
      <button class="edge-sheet__backdrop" type="button" tabindex="-1" :aria-label="dismissLabel ?? (side === 'left' ? t('sheet.history.dismiss') : t('sheet.inspector.dismiss'))" @click="close" />
      <section
        ref="panel"
        class="edge-sheet"
        :class="[`edge-sheet--${side}`, { 'edge-sheet--wide': wide }]"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        tabindex="-1"
        data-testid="edge-sheet-panel"
        @keydown="handleKeydown"
      >
        <header class="edge-sheet__header">
          <h2 :id="titleId">{{ title }}</h2>
          <button type="button" :aria-label="closeLabel ?? (side === 'left' ? t('sheet.history.close') : t('sheet.inspector.close'))" :title="closeLabel ?? (side === 'left' ? t('sheet.history.close') : t('sheet.inspector.close'))" @click="close">
            <X :size="18" aria-hidden="true" />
          </button>
        </header>
        <div class="edge-sheet__body">
          <slot />
        </div>
      </section>
    </div>
  </Transition>
</template>
