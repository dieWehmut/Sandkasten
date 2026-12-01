<script setup lang="ts">
import { computed } from 'vue';
import EdgeSheet from './EdgeSheet.vue';
import { PALETTE_COMMAND_AREAS, type PaletteCommand } from '../composables/useCommandCenter';
import type { Translator } from '../i18n/locale';

const props = defineProps<{
  open: boolean;
  commands: readonly PaletteCommand[];
  t: Translator;
}>();

const sections = computed(() => PALETTE_COMMAND_AREAS.map((area) => ({
  area,
  label: props.t(`shortcuts.section.${area}`),
  commands: props.commands.filter((command) => command.enabled !== false && command.area === area),
})));
</script>

<template>
  <EdgeSheet
    :open="open"
    side="right"
    wide
    :title="t('shortcuts.title')"
    :dismiss-label="t('shortcuts.dismiss')"
    :close-label="t('shortcuts.close')"
    @close="$emit('close')"
  >
    <div class="keyboard-shortcuts" data-testid="keyboard-shortcuts">
      <section
        v-for="section in sections"
        :key="section.area"
        class="keyboard-shortcuts__group"
        :data-shortcut-area="section.area"
        :aria-labelledby="`shortcuts-${section.area}`"
      >
        <h3 :id="`shortcuts-${section.area}`">{{ section.label }}</h3>
        <ul v-if="section.commands.length" class="keyboard-shortcuts__commands">
          <li
            v-for="command in section.commands"
            :key="command.id"
            class="keyboard-shortcuts__command"
            :data-command-id="command.id"
            :data-label="command.label"
            :data-accelerator="command.accelerator"
          >
            <span class="keyboard-shortcuts__details">
              <code>{{ command.id }}</code>
              <span>{{ command.label }}</span>
            </span>
            <kbd v-if="command.accelerator">{{ command.accelerator }}</kbd>
          </li>
        </ul>
      </section>
    </div>
  </EdgeSheet>
</template>

<style scoped>
.keyboard-shortcuts {
  padding: 8px 16px 20px;
}

.keyboard-shortcuts__group + .keyboard-shortcuts__group {
  margin-top: 18px;
}

.keyboard-shortcuts__group h3 {
  margin: 10px 0 6px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: .04em;
  text-transform: uppercase;
}

.keyboard-shortcuts__commands {
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  list-style: none;
  overflow: hidden;
}

.keyboard-shortcuts__command {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  min-width: 0;
  padding: 9px 10px;
  background: var(--surface);
}

.keyboard-shortcuts__command + .keyboard-shortcuts__command {
  border-top: 1px solid var(--border);
}

.keyboard-shortcuts__details {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.keyboard-shortcuts__details code {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.keyboard-shortcuts__details > span {
  font-size: 13px;
  line-height: 1.35;
}

.keyboard-shortcuts__command kbd {
  align-self: start;
  max-width: 13rem;
  padding: 2px 6px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  color: var(--text-muted);
  background: var(--surface-subtle);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
  text-align: center;
}

@media (max-width: 480px) {
  .keyboard-shortcuts__command {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .keyboard-shortcuts__command kbd {
    justify-self: start;
    max-width: 100%;
  }
}
</style>
