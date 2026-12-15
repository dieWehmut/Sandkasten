<script setup lang="ts">
import { computed, useId } from 'vue';
import { FilePlus, Save } from '@lucide/vue';
import type { WorkspaceFile } from '../composables/useWorkspace';
import type { IconTheme } from '../editor/fileIcon';
import EditorTabs from './ide/EditorTabs.vue';
import type { OutputTab } from '../composables/useRunner';
import type { TerminalController } from '../composables/useTerminal';
import type { ExecutionPhase } from '../composables/execution';
import type { JobResponse, Runtime } from '../services/sandkastenApi';
import type { EditorSettings } from '../state/editorSettings';
import JobTimeline from './JobTimeline.vue';
import OutputTabs from './OutputTabs.vue';
import SourceEditor from './SourceEditor.vue';
import WorkbenchToolbar from './WorkbenchToolbar.vue';
import { useTranslation } from '../i18n/useTranslation';

const props = defineProps<{
  files?: readonly WorkspaceFile[];
  activePath?: string;
  iconTheme?: IconTheme;
  cursor?: { line: number; column: number };
  runtimes: Runtime[];
  language: string;
  source: string;
  editorSettings?: Partial<EditorSettings>;
  phase: ExecutionPhase;
  currentJob?: JobResponse;
  result?: JobResponse;
  error?: string;
  pollingStopped?: boolean;
  activeOutputTab: OutputTab;
  canRun: boolean;
  canResume?: boolean;
  disabled?: boolean;
  terminal?: TerminalController;
  panelVisible?: boolean;
}>();
const tabsId = useId();
const dirty = computed(() => props.files?.some((file) => file.path === props.activePath && file.dirty));
const emit = defineEmits<{
  selectFile: [path: string];
  closeFile: [path: string];
  closeFiles: [paths: string[]];
  moveFile: [payload: { from: string; toIndex: number }];
  copyFilePath: [path: string];
  saveFile: [];
  newFile: [];
  'update:cursor': [position: { line: number; column: number }];
  'update:language': [language: string];
  'update:source': [source: string];
  'update:activeOutputTab': [tab: OutputTab];
  run: [];
  stop: [];
  resume: [];
}>();
const t = useTranslation();
</script>

<template>
  <main class="source-workbench" :aria-label="t('workbench.source')">
    <div v-if="files" class="compact-tabs">
      <EditorTabs v-if="files.length && activePath" :id="tabsId" :panel-id="`${tabsId}-panel`"
        :files="files" :active-path="activePath" :icon-theme="iconTheme" compact
        @select="emit('selectFile', $event)" @close="emit('closeFile', $event)"
        @close-many="emit('closeFiles', $event)" @copy-path="emit('copyFilePath', $event)"
        @move="emit('moveFile', $event)" />
      <button v-if="dirty" type="button" data-action="compact-save" :title="t('ide.workspace.save')"
        :aria-label="t('ide.workspace.save')" @click="emit('saveFile')">
        <Save :size="17" aria-hidden="true" />
      </button>
      <button type="button" data-action="compact-new-file" :title="t('ide.explorer.newFile')"
        :aria-label="t('ide.explorer.newFile')" @click="emit('newFile')">
        <FilePlus :size="17" aria-hidden="true" />
      </button>
    </div>
    <WorkbenchToolbar
      :runtimes="runtimes"
      :language="language"
      :phase="phase"
      :can-run="canRun"
      :can-resume="canResume"
      @update:language="emit('update:language', $event)"
      @run="emit('run')"
      @stop="emit('stop')"
      @resume="emit('resume')"
    />
    <section class="editor-region" :aria-label="t('workbench.editor')" :id="`${tabsId}-panel`"
      :role="activePath ? 'tabpanel' : undefined"
      :aria-labelledby="activePath ? `${tabsId}-${encodeURIComponent(activePath)}-tab` : undefined">
      <SourceEditor v-if="!files || files.length" :document-id="activePath" :open-paths="files?.map(file => file.path)"
        :model-value="source" :language="language" :options="editorSettings"
        :disabled="disabled" :label="t('workbench.programSource')" @update:model-value="emit('update:source', $event)"
        @update:cursor="emit('update:cursor', $event)" />
      <button v-else type="button" class="compact-start-file" @click="emit('newFile')">{{ t('ide.explorer.newFile') }}</button>
    </section>
    <div class="compact-status">
      <JobTimeline :phase="phase" :current-job="currentJob" :error="error" :polling-stopped="pollingStopped" />
      <span v-if="cursor && activePath">{{ t('ide.status.line') }} {{ cursor.line }}, {{ t('ide.status.column') }} {{ cursor.column }}</span>
    </div>
    <section v-if="panelVisible !== false" class="output-region" :aria-label="t('workbench.resultOutput')">
      <OutputTabs :source="source" :language="language" :terminal="terminal" :result="result" :error="error" :model-value="activeOutputTab" @update:model-value="emit('update:activeOutputTab', $event)" />
    </section>
  </main>
</template>
