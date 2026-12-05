<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue';
import type { Locale, Translator } from '../i18n/locale';
import type { InstallMode, RuntimePreset } from '../setup/installGuide';
import LocaleSwitcher from './LocaleSwitcher.vue';
import SetupGuide from './SetupGuide.vue';
import { useModalSurface } from '../composables/useModalSurface';

withDefaults(defineProps<{ t: Translator; locale?: Locale }>(), { locale: 'en' });
const emit = defineEmits<{ dismiss: []; changeLocale: [locale: Locale] }>();
const { containKeydown, trapFocus } = useModalSurface(() => true, 'setup-welcome');
const mode = ref<InstallMode>('cli');
const runtimePreset = ref<RuntimePreset>('core');
const title = ref<HTMLElement | null>(null);

onMounted(() => {
  void nextTick(() => title.value?.focus());
});

function onKeydown(event: KeyboardEvent): void {
  containKeydown(event);
  trapFocus(event, event.currentTarget as HTMLElement);
}
</script>

<template>
  <main class="setup-welcome" role="dialog" aria-modal="true" aria-labelledby="setup-title" data-testid="setup-welcome" @keydown="onKeydown">
    <header class="setup-welcome__intro">
      <div class="setup-welcome__toolbar">
        <p class="eyebrow">{{ t('brand.name') }}</p>
        <LocaleSwitcher :locale="locale" :t="t" @change="emit('changeLocale', $event)" />
      </div>
      <h1 id="setup-title" ref="title" data-testid="setup-title" tabindex="-1">{{ t('setup.title') }}</h1>
      <p>{{ t('setup.subtitle') }}</p>
    </header>

    <SetupGuide
      v-model:mode="mode"
      v-model:runtime-preset="runtimePreset"
      :t="t"
    />

    <div class="setup-welcome__actions">
      <button type="button" data-testid="setup-dismiss" data-action="dismiss-setup" @click="emit('dismiss')">
        {{ t('setup.dismiss') }}
      </button>
    </div>
  </main>
</template>
