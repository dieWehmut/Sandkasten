<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { RefreshCw } from '@lucide/vue';
import { isolatedPreviewHtml, type WebPreviewDocument } from '../editor/preview';
import { useTranslation } from '../i18n/useTranslation';
import { desktopBridge } from '../services/desktopBridge';

const props = defineProps<{ document: WebPreviewDocument }>();
const t = useTranslation();
const width = ref('responsive');
const revision = ref(0);
const html = computed(() => isolatedPreviewHtml(props.document.html));
// Hosted pages keep the sandboxed srcdoc frame. Electron cannot use srcdoc:
// the preview would inherit the workbench CSP (no inline scripts/eval/blob
// images), so its main process serves the same document from the isolated
// preview scheme with its own policy instead.
const previewTransport = desktopBridge()?.preview;
const desktopPreviewUrl = ref('');
const frameAttributes = computed(() => (
  previewTransport ? { src: desktopPreviewUrl.value } : { srcdoc: html.value }
));
let disposed = false;
let activeUrl = '';
let requestId = 0;

async function publishDesktopPreview(): Promise<void> {
  if (!previewTransport) return;
  const current = ++requestId;
  try {
    const url = await previewTransport.show(html.value);
    if (disposed || current !== requestId) {
      await previewTransport.release(url).catch(() => {});
      return;
    }
    const previous = activeUrl;
    activeUrl = url;
    desktopPreviewUrl.value = url;
    if (previous && previous !== url) await previewTransport.release(previous).catch(() => {});
  } catch {
    if (!disposed && current === requestId) desktopPreviewUrl.value = '';
  }
}

watch([html, revision], () => { void publishDesktopPreview(); }, { immediate: true });
onBeforeUnmount(() => {
  disposed = true;
  requestId += 1;
  if (previewTransport && activeUrl) void previewTransport.release(activeUrl).catch(() => {});
});
</script>

<template>
  <section class="web-preview" :class="{ 'web-preview--fixed': width !== 'responsive' }" data-testid="web-preview">
    <div class="web-preview__toolbar">
      <span>{{ t(document.mode === 'live' ? 'preview.live' : 'preview.compiled') }}</span>
      <select v-model="width" :aria-label="t('preview.width')">
        <option value="responsive">{{ t('preview.responsive') }}</option>
        <option value="375">375 px</option>
        <option value="768">768 px</option>
      </select>
      <button type="button" :aria-label="t('preview.refresh')" :title="t('preview.refresh')" @click="revision++"><RefreshCw :size="16" aria-hidden="true" /></button>
    </div>
    <div class="web-preview__viewport">
      <iframe :key="revision" v-bind="frameAttributes" sandbox="allow-scripts" referrerpolicy="no-referrer" :title="t('preview.frame')" :style="{ width: width === 'responsive' ? '100%' : `${width}px` }" />
    </div>
  </section>
</template>

<style scoped>
/* Measured from `.browser-root` in the reference workbench stylesheet:
   `display: flex; flex-direction: column; width: 100%; height: 100%`, with the
   navbar `padding: 6px 8px 3px; gap: 8px; flex-shrink: 0` on `editor-background`.
   The toolbar's own type is the URL display's 13 px (`padding: 4px 6px;
   font-size: 13px`), not 12 px, and the reference's action clusters space their
   children by 4 px (`.actions-container { gap: 4px }`), which is what separates the
   refresh button from the width selector. The asymmetric 6/3 vertical padding is
   the reference's own: the bar is flush to the pane header above it and leaves half
   the gap below. */
.web-preview { display: flex; flex-direction: column; min-width: 0; height: 100%; min-height: 200px; }
.web-preview__toolbar { display: flex; align-items: center; gap: 4px; padding: 6px 8px 3px; color: var(--text-muted); border-bottom: 1px solid var(--border); font-size: 13px; }
/* The width selector stands in for the reference's `.browser-url-container`, which
   is `border-radius: cornerRadius-medium` — the measured 6 px rung. The project has
   no 6 px token (the ladder jumps 4 → 8), so the value is written literally, as the
   fourteen other 6 px corners in the stylesheet do. */
.web-preview__toolbar select { margin-left: auto; height: 26px; padding: 2px 6px; font-size: 13px; border-radius: 6px; }
.web-preview__toolbar button { display: grid; place-items: center; width: 26px; height: 26px; padding: 0; border: 0; background: transparent; color: var(--text-muted); border-radius: var(--radius-control, 4px); }
.web-preview__toolbar button:hover { background: var(--surface-subtle); color: var(--text); }
.web-preview__viewport { flex: 1; min-height: 160px; overflow: auto; background: var(--chrome); text-align: center; }
iframe { display: block; max-width: 100%; height: 100%; min-height: 160px; margin: auto; border: 0; background: white; }
/* A fixed-width preview keeps its chosen width even when the pane is narrower,
   so the viewport's own horizontal scrolling can reveal the rest of the page.
   Responsive mode keeps `max-width: 100%` and still fits the available width. */
.web-preview--fixed iframe { max-width: none; }
</style>
