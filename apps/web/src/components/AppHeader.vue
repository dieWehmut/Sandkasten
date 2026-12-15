<script setup lang="ts">
import { computed, watch } from 'vue';
import { ArrowLeft, ArrowRight, Maximize, Minimize, PanelBottom, PanelLeft, Search } from '@lucide/vue';
import type { Theme } from '../composables/useTheme';
import { createTranslator, type Locale, type Translator } from '../i18n/locale';
import type { WindowChromeBridge } from '../services/desktopBridge';
import { ariaKeyshortcuts, isMacPlatform, shortcutLabel } from '../state/keyboardShortcuts';
import type { PaletteCommand } from '../composables/useCommandCenter';
import WebMenu from './WebMenu.vue';
import DesktopMenu from './DesktopMenu.vue';

const props = withDefaults(defineProps<{
  theme?: Theme;
  locale?: Locale;
  t?: Translator;
  windowTitle?: string;
  /** Present only inside the Electron shell with the integrated window chrome. */
  chrome?: WindowChromeBridge;
  platform?: string;
  canBack?: boolean;
  canForward?: boolean;
  paletteOpen?: boolean;
  commands?: readonly PaletteCommand[];
  compact?: boolean;
  sidebarVisible?: boolean;
  panelVisible?: boolean;
  zenActive?: boolean;
  editing?: boolean;
}>(), { theme: 'light', locale: 'en' });

const emit = defineEmits<{ navigateBack: []; navigateForward: []; quickOpen: []; commands: []; togglePanel: []; toggleSidebar: []; toggleZen: [] }>();

const englishTranslator = createTranslator('en');
const translate = computed(() => props.t ?? englishTranslator);
const integrated = computed(() => Boolean(props.chrome?.integrated));

// The native Windows/Linux overlay paints the caption buttons, so it has to
// follow the active theme instead of keeping the startup light colors.
watch(() => props.theme, (theme) => {
  if (!integrated.value) return;
  void props.chrome?.setTheme(theme).catch((error) => {
    console.warn('window chrome theme failed', error);
  });
}, { immediate: true });

const isMac = computed(() => isMacPlatform(props.platform));
const commandCenterShortcuts = computed(() => ariaKeyshortcuts(
  ['commandCenter', 'quickOpen', 'filePalette'],
  props.platform,
));
const commandCenterLabel = computed(() => shortcutLabel('commandCenter', props.platform));
</script>

<template>
  <header
    class="app-header"
    :class="{ 'app-header--integrated': integrated, 'app-header--mac': integrated && isMac }"
    data-testid="app-header"
  >
    <WebMenu v-if="commands && !integrated" :commands="commands" :compact="compact" :editing="editing"
      :t="translate" @commands="emit('commands')" />
    <nav class="editor-navigation" :aria-label="translate('navigation.label')">
      <button type="button" data-action="navigate-back" :disabled="!canBack"
        :aria-label="translate('navigation.back')" :title="`${translate('navigation.back')} (Alt+Left)`"
        aria-keyshortcuts="Alt+ArrowLeft" @click="emit('navigateBack')">
        <ArrowLeft :size="18" aria-hidden="true" />
      </button>
      <button type="button" data-action="navigate-forward" :disabled="!canForward"
        :aria-label="translate('navigation.forward')" :title="`${translate('navigation.forward')} (Alt+Right)`"
        aria-keyshortcuts="Alt+ArrowRight" @click="emit('navigateForward')">
        <ArrowRight :size="18" aria-hidden="true" />
      </button>
    </nav>
    <DesktopMenu
      v-if="integrated"
      :chrome="chrome"
      :locale="locale"
      :t="translate"
    />
    <button class="command-center" type="button" data-action="quick-open"
      :aria-label="translate('palette.title')" :title="`${translate('palette.title')} (${commandCenterLabel})`"
      aria-haspopup="dialog" :aria-expanded="Boolean(paletteOpen)" :aria-keyshortcuts="commandCenterShortcuts"
      @click="emit('quickOpen')">
      <Search :size="14" aria-hidden="true" />
      <span class="app-header__title" data-testid="window-title">{{ windowTitle || translate('brand.name') }}</span>
    </button>
    <div v-if="commands" class="layout-actions">
      <button v-if="!compact" type="button" data-action="toggle-sidebar" :aria-pressed="sidebarVisible"
        :aria-label="translate('palette.sidebar')" :title="translate('palette.sidebar')" @click="emit('toggleSidebar')">
        <PanelLeft :size="17" aria-hidden="true" />
      </button>
      <button type="button" data-action="toggle-panel" :aria-pressed="panelVisible"
        :aria-label="translate('palette.panel')" :title="translate('palette.panel')" @click="emit('togglePanel')">
        <PanelBottom :size="17" aria-hidden="true" />
      </button>
      <button v-if="!compact" type="button" data-action="toggle-zen" :aria-pressed="zenActive"
        :aria-label="translate('palette.zenMode')" :title="translate('palette.zenMode')" @click="emit('toggleZen')">
        <Minimize v-if="zenActive" :size="16" aria-hidden="true" />
        <Maximize v-else :size="16" aria-hidden="true" />
      </button>
      <slot />
    </div>
  </header>
</template>
