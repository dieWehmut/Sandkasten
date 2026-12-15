<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Menu } from '@lucide/vue';
import type { PaletteCommand } from '../composables/useCommandCenter';
import { EDITOR_MENU } from '../editor/editorMenu';
import type { Translator } from '../i18n/locale';
import { shortcutLabel } from '../state/keyboardShortcuts';
import ContextMenu from './ContextMenu.vue';
import { menuSeparator, type ContextMenuEntry } from './contextMenu';

const props = defineProps<{
  commands: readonly PaletteCommand[];
  compact?: boolean;
  editing?: boolean;
  t: Translator;
}>();
const emit = defineEmits<{ commands: [] }>();
const editor = inject(EDITOR_MENU, undefined);
const menus = ['file', 'edit', 'view', 'run', 'help'] as const;
type MenuId = typeof menus[number] | 'label';
const bar = ref<HTMLElement>();
const shown = ref<MenuId>();
const anchor = ref<HTMLElement>();
const position = ref({ x: 0, y: 0 });
const editorItems = ref<ContextMenuEntry[]>([]);
const visibleMenus = computed<readonly MenuId[]>(() => props.compact
  ? ['label']
  : menus.filter((id) => id !== 'edit' || props.editing));

// Reuse the palette's labels, accelerators, enabled state and actions. Each
// inner array is one group, so absent capabilities leave no empty dividers.
const groups: Record<Exclude<MenuId, 'edit'>, string[][]> = {
  file: [['file.new'], ['file.save', 'file.saveAll'], ['file.closeTab'], ['settings.open']],
  view: [['palette.commands'], ['view.showExplorer', 'view.showSearch', 'view.showRuns', 'view.showContext'],
    ['view.toggleSidebar', 'view.togglePanel', 'view.toggleZenMode', 'view.resetPaneSizes'],
    ['theme.toggle', 'locale.en', 'locale.zh-CN']],
  run: [['run.start', 'run.stop'], ['view.showRuns', 'history.clear'], ['apiEndpoint.open']],
  help: [['help.keyboardShortcuts', 'view.toggleSetup'], ['help.github']],
  label: [['palette.commands', 'file.new', 'file.save'], ['view.showSearch', 'view.history', 'view.inspector'],
    ['navigation.back', 'navigation.forward'], ['locale.en', 'locale.zh-CN', 'help.keyboardShortcuts', 'view.toggleSetup']],
};

const entries = computed<ContextMenuEntry[]>(() => {
  if (!shown.value) return [];
  if (shown.value === 'edit') return editorItems.value;
  const commands = new Map(props.commands.map((command) => [command.id, command]));
  const result: ContextMenuEntry[] = [];
  for (const group of groups[shown.value]) {
    const items: ContextMenuEntry[] = [];
    for (const id of group) {
      if (id === 'palette.commands') {
        items.push({ kind: 'item', id, label: props.t('palette.commands'), keybinding: shortcutLabel('commandCenter') });
        continue;
      }
      const command = commands.get(id);
      if (!command || (id.startsWith('locale.') && !command.enabled)) continue;
      items.push({ kind: 'item', id, label: command.label, keybinding: command.accelerator, disabled: command.enabled === false });
    }
    if (!items.length) continue;
    if (result.length) result.push(menuSeparator());
    result.push(...items);
  }
  return result;
});

function show(id: MenuId, target: HTMLElement): void {
  const box = target.getBoundingClientRect();
  if (id === 'edit') editorItems.value = editor?.value?.entries() ?? [];
  anchor.value = target;
  position.value = { x: box.left, y: box.bottom + 2 };
  shown.value = id;
}

function close(): void {
  if (shown.value) anchor.value?.focus({ preventScroll: true });
  shown.value = undefined;
}

function onKeydown(event: KeyboardEvent): void {
  if (props.compact || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  event.preventDefault();
  const id = shown.value ?? (event.target as HTMLElement).dataset.webMenu as MenuId;
  const items = visibleMenus.value;
  const index = (items.indexOf(id) + (event.key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length;
  const target = bar.value?.querySelector<HTMLElement>(`[data-web-menu="${items[index]}"]`);
  if (!target) return;
  if (shown.value) show(items[index], target);
  else target.focus();
}

function select(id: string): void {
  const edit = shown.value === 'edit';
  close();
  if (edit) editor?.value?.execute(id);
  else if (id === 'palette.commands') emit('commands');
  else props.commands.find((item) => item.id === id && item.enabled !== false)?.execute();
}

watch(() => props.compact, close);
onMounted(() => window.addEventListener('resize', close));
onBeforeUnmount(() => window.removeEventListener('resize', close));
</script>

<template>
  <nav ref="bar" class="web-menu" :aria-label="t('menu.label')" @keydown="onKeydown">
    <button v-for="id in visibleMenus" :key="id" type="button" class="desktop-menu__button"
      :data-web-menu="id" :aria-label="t(`menu.${id}`)" aria-haspopup="menu" :aria-expanded="shown === id"
      @click="shown === id ? close() : show(id, $event.currentTarget as HTMLElement)"
      @pointerenter="shown && shown !== id && show(id, $event.currentTarget as HTMLElement)"
      @keydown.down.prevent="show(id, $event.currentTarget as HTMLElement)">
      <Menu v-if="id === 'label'" :size="18" aria-hidden="true" />
      <template v-else>{{ t(`menu.${id}`) }}</template>
    </button>
    <ContextMenu v-if="shown" open :x="position.x" :y="position.y" :anchor="bar"
      :entries="entries" :label="t(`menu.${shown}`)" @close="close" @select="select" />
  </nav>
</template>
