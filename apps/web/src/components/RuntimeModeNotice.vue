<script setup lang="ts">
import { computed } from 'vue';
import { CloudOff } from '@lucide/vue';
import type { Translator } from '../i18n/locale';
import { createTranslator } from '../i18n/locale';

const props = withDefaults(defineProps<{
  offline?: boolean;
  t?: Translator;
}>(), { offline: false });

const emit = defineEmits<{ configure: [] }>();
const englishTranslator = createTranslator('en');
const translate = computed(() => props.t ?? englishTranslator);
</script>

<template>
  <aside
    v-if="offline"
    class="runtime-mode-notice"
    role="status"
    data-testid="runtime-mode-notice"
  >
    <CloudOff :size="17" aria-hidden="true" />
    <p class="runtime-mode-notice__copy">
      <strong>{{ translate('runtimeMode.offlineTitle') }}</strong>
      <span>{{ translate('runtimeMode.offlineDescription') }}</span>
    </p>
    <button type="button" data-action="configure-api-endpoint" @click="emit('configure')">
      {{ translate('apiEndpoint.open') }}
    </button>
  </aside>
</template>
