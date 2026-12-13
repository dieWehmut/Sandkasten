<script setup lang="ts">
import { computed } from 'vue';
import type { RemoteHost } from '../composables/use-remote-fleet';
import type { JobRecord } from '../composables/use-remote-control';
import { checkResult, executionCheck, isExecutionCheck } from '../execution-check';
import AppIcon from './AppIcon.vue';

const props = defineProps<{ host: RemoteHost }>();
defineEmits<{ open: [job: JobRecord] }>();
const control = props.host.control;
const available = computed(() => control.runtimes.value.some(runtime =>
  runtime.language === 'python' && (!runtime.status || ['ready', 'active'].includes(runtime.status))));
const latest = computed(() => control.jobs.value.find(isExecutionCheck));
const result = computed(() => latest.value && checkResult(latest.value));
const disabled = computed(() => control.busy.value || control.connectionStatus.value !== 'connected' || result.value?.state === 'pending');
function verify() {
  if (!disabled.value) void control.submit(executionCheck());
}
</script>

<template>
  <section v-if="available || latest" class="execution-check" aria-label="Python 执行验证">
    <div class="section-line">
      <div class="row-copy" role="status" :data-result="result?.state">
        <strong>Python · {{ result?.label ?? '执行验证' }}</strong>
        <small v-if="latest">{{ new Date(latest.submittedAt).toLocaleString() }}</small>
        <small v-else>在电脑运行一行代码，核对输入和输出</small>
      </div>
      <button v-if="available" class="tonal-button" :disabled="disabled" @click="verify">
        <AppIcon name="play" />{{ result?.state === 'pending' ? '验证中' : '验证执行' }}
      </button>
    </div>
    <button v-if="latest" class="check-detail" @click="$emit('open', latest)">
      <code>{{ result?.output ?? latest.jobId.slice(0, 8) }}</code>
      <span>查看任务</span><AppIcon name="chevron" />
    </button>
  </section>
</template>
