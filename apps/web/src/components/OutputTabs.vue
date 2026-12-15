<script setup lang="ts">
import { Play } from '@lucide/vue';
import { computed, nextTick, ref, watch } from 'vue';
import { decodeOutput, type JobResponse } from '../services/sandkastenApi';
import type { OutputTab } from '../composables/useRunner';
import OutputViewer from './OutputViewer.vue';
import { useTranslation } from '../i18n/useTranslation';
import type { TerminalController } from '../composables/useTerminal';
import { runProblemCounts } from '../state/diagnostics';
import TerminalPanel from './ide/TerminalPanel.vue';
import WebPreview from './WebPreview.vue';
import { webPreviewDocument } from '../editor/preview';

const props = withDefaults(defineProps<{ canRun?: boolean; result?: JobResponse; error?: string; modelValue?: OutputTab; terminal?: TerminalController; language?: string; source?: string }>(), { modelValue: 'output' });
const emit = defineEmits<{ run: []; 'update:modelValue': [value: OutputTab] }>();
const t = useTranslation();
type PanelTab = OutputTab | 'terminal' | 'preview';
const preview = computed(() => webPreviewDocument(props.language ?? '', props.source, props.result));
const tabs = computed<Array<{ id: PanelTab; labelKey: Parameters<typeof t>[0] }>>(() => [
  { id: 'output', labelKey: 'output.output' },
  { id: 'errors', labelKey: 'output.errors' },
  { id: 'compile', labelKey: 'output.compile' },
  { id: 'diagnostics', labelKey: 'output.diagnostics' },
  ...(preview.value ? [{ id: 'preview' as const, labelKey: 'output.preview' as const }] : []),
  ...(props.terminal ? [{ id: 'terminal' as const, labelKey: 'terminal.title' as const }] : []),
]);
const selected = ref<OutputTab | 'preview'>(props.modelValue);
const active = computed<PanelTab>(() => props.terminal?.shown.value ? 'terminal' : selected.value);
const tabElements = ref<HTMLButtonElement[]>([]);
const instanceId = `output-tabs-${Math.random().toString(36).slice(2)}`;
// The reference puts a count badge on its problems view; this tab is that view's
// counterpart, so it carries the same error and warning total.
const problems = computed(() => runProblemCounts(props.result, props.error));
const badgeFor = (tab: PanelTab): number => (tab === 'diagnostics' ? problems.value.errors + problems.value.warnings : 0);
const badgeKind = computed(() => (problems.value.errors > 0 ? 'error' : 'warning'));
const badgeLabel = (count: number): string => t('output.problemCount').replace('{count}', String(count));

function hasChannelContent(tab: PanelTab): boolean {
  if (tab === 'terminal' || tab === 'preview') return false;
  const job = props.result;
  if (tab === 'output') {
    const decoded = decodeOutput(job?.stdout, job?.stdoutEncoding);
    return Boolean(decoded.text || decoded.warning || job?.truncated?.stdout);
  }
  if (tab === 'errors') {
    const decoded = decodeOutput(job?.stderr, job?.stderrEncoding);
    return Boolean(decoded.text || decoded.warning || job?.truncated?.stderr);
  }
  if (tab === 'compile') {
    const stdout = decodeOutput(job?.compileStdout, job?.compileStdoutEncoding);
    const stderr = decodeOutput(job?.compileStderr, job?.compileStderrEncoding);
    return Boolean(stdout.text || stdout.warning || stderr.text || stderr.warning);
  }
  return Boolean(props.error || job?.errorMessage || (job?.diagnostics && Object.keys(job.diagnostics).length));
}

watch(() => props.modelValue, (value) => { selected.value = value; });
watch(preview, (value) => { if (!value && selected.value === 'preview') selected.value = props.modelValue; });

function choose(tab: PanelTab) {
  if (tab === 'terminal') {
    props.terminal?.show();
    if (!props.terminal?.sessions.value.length && !props.terminal?.pending.value) void props.terminal?.create();
    void nextTick(() => props.terminal?.focus());
    return;
  }
  props.terminal?.showOutput();
  selected.value = tab;
  if (tab !== 'preview') emit('update:modelValue', tab);
}

async function move(event: KeyboardEvent, index: number) {
  let next = index;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % tabs.value.length;
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + tabs.value.length) % tabs.value.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = tabs.value.length - 1;
  else return;
  event.preventDefault();
  choose(tabs.value[next].id);
  await nextTick();
  tabElements.value[next]?.focus();
}
</script>

<template>
  <section class="output-tabs" :class="{ 'output-tabs--terminal': active === 'terminal' }">
    <!-- One title row carries the tabs and the panel actions, the way VS Code's
         composite title does, and stays pinned while the panel body scrolls. -->
    <div class="output-tabs__title">
      <div role="tablist" :aria-label="t('workbench.jobOutput')">
        <button
          v-for="(tab, index) in tabs"
          :id="`${instanceId}-${tab.id}-tab`"
          :key="tab.id"
          :ref="(element) => { if (element) tabElements[index] = element as HTMLButtonElement; }"
          type="button"
          :data-action="`select-output-${tab.id}`"
          role="tab"
          :aria-selected="active === tab.id"
          :aria-controls="`${instanceId}-panel`"
          :tabindex="active === tab.id ? 0 : -1"
          @click="choose(tab.id)"
          @keydown="move($event, index)"
        >
          {{ t(tab.labelKey) }}
          <span
            v-if="badgeFor(tab.id)"
            class="output-tabs__badge"
            :data-kind="badgeKind"
            data-testid="output-tab-badge"
            :aria-label="badgeLabel(badgeFor(tab.id))"
          >{{ badgeFor(tab.id) }}</span>
          <span v-else-if="hasChannelContent(tab.id)" class="tab-indicator" :aria-label="t('output.containsContent')">*</span>
        </button>
      </div>
      <div v-if="$slots.actions" class="output-tabs__actions">
        <slot name="actions" />
      </div>
    </div>
    <div
      :id="`${instanceId}-panel`"
      role="tabpanel"
      :aria-labelledby="`${instanceId}-${active}-tab`"
      :tabindex="active === 'terminal' ? -1 : 0"
    >
      <TerminalPanel v-if="terminal && active === 'terminal'" :controller="terminal" />
      <WebPreview v-else-if="active === 'preview' && preview" :document="preview" />
      <button v-else-if="active === 'output' && canRun && !result && !error"
        type="button" class="output-tabs__run" data-action="run-current-file" @click="emit('run')">
        <Play :size="14" aria-hidden="true" />
        {{ t('palette.run') }}
        <kbd>F5</kbd>
      </button>
      <OutputViewer v-else :result="result" :error="error" :tab="selected === 'preview' ? modelValue : selected" />
    </div>
  </section>
</template>
