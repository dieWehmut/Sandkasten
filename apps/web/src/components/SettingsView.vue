<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { ArrowLeft, BookOpen, Clock, Code, ExternalLink, Files, Info, Palette, RotateCcw, Search, Server, Settings, X } from '@lucide/vue';
import type { AppearanceColor, AppearanceColors } from '../composables/useAppearance';
import type { Theme, ThemePreference } from '../composables/useTheme';
import type { ConnectionState } from '../composables/useRunner';
import { DEFAULT_LOCALE, type Locale, type Translator } from '../i18n/locale';
import type { MessageKey } from '../i18n/messages';
import { DEFAULT_EDITOR_SETTINGS, DEFAULT_FILE_SETTINGS, DEFAULT_WORKBENCH_SETTINGS, normalizeUserSettings, type EditorSettings, type FileSettings, type UserSettings, type WorkbenchSettings } from '../state/editorSettings';
import { DEFAULT_COLOR_SCHEME, colorSchemeOptions, type ColorScheme } from '../theme/colorScheme';
import { ariaKeyshortcuts, SETTINGS_SEARCH_SHORTCUTS, shortcutLabel } from '../state/keyboardShortcuts';
import LocaleSwitcher from './LocaleSwitcher.vue';
import SearchMatch from './SearchMatch.vue';
import DropdownSelect from './DropdownSelect.vue';
import type { DropdownOption } from './dropdownOptions';
const props = defineProps<{
  preference: ThemePreference; theme: Theme; colors: AppearanceColors; colorScheme: ColorScheme;
  locale: Locale; t: Translator; connectionState: ConnectionState; apiEndpoint: string;
  platform?: string;
  customized?: Partial<Record<AppearanceColor, boolean>>;
  userSettings?: UserSettings;
}>();
const emit = defineEmits<{
  back: []; changeTheme: [value: ThemePreference]; changeColor: [key: AppearanceColor, value: string];
  resetColors: []; resetColor: [key: AppearanceColor]; changeColorScheme: [value: ColorScheme]; changeLocale: [value: Locale];
  changeEditorSetting: [key: keyof EditorSettings, value: EditorSettings[keyof EditorSettings]];
  changeFileSetting: [key: keyof FileSettings, value: FileSettings[keyof FileSettings]];
  changeWorkbenchSetting: [key: keyof WorkbenchSettings, value: boolean];
  openApiEndpoint: []; openSetup: []; showHistory: []; showInspector: []; openGithub: [];
}>();
type Section = 'general' | 'appearance' | 'editor' | 'files' | 'connection' | 'workbench';
type PreferenceGroup = 'editor' | 'files' | 'workbench';
interface PreferenceRow {
  group: PreferenceGroup;
  key: keyof EditorSettings | keyof FileSettings | keyof WorkbenchSettings;
  id: string;
  label: MessageKey;
  description: MessageKey;
  kind: 'number' | 'boolean' | 'select';
  min?: number;
  max?: number;
  /** Choice rows carry their own ordered options; each value names its label. */
  options?: { value: string; label: MessageKey }[];
}
const row = (group: PreferenceGroup, key: PreferenceRow['key'], id: string, kind: PreferenceRow['kind'], min?: number, max?: number): PreferenceRow => ({
  group, key, id, kind, min, max, label: `settings.${key}` as MessageKey, description: `settings.${key}Description` as MessageKey,
});
const preferenceRows: PreferenceRow[] = [
  row('editor', 'fontSize', 'editor.fontSize', 'number', 10, 32),
  row('editor', 'wordWrap', 'editor.wordWrap', 'boolean'),
  row('editor', 'tabSize', 'editor.tabSize', 'number', 1, 8),
  row('editor', 'insertSpaces', 'editor.insertSpaces', 'boolean'),
  row('editor', 'lineNumbers', 'editor.lineNumbers', 'boolean'),
  row('editor', 'minimap', 'editor.minimap.enabled', 'boolean'),
  row('editor', 'indentGuides', 'editor.guides.indentation', 'boolean'),
  row('editor', 'stickyScroll', 'editor.stickyScroll.enabled', 'boolean'),
  row('editor', 'bracketPairColorization', 'editor.bracketPairColorization.enabled', 'boolean'),
  row('editor', 'scrollBeyondLastLine', 'editor.scrollBeyondLastLine', 'boolean'),
  row('editor', 'quickSuggestions', 'editor.quickSuggestions', 'boolean'),
  { ...row('editor', 'renderWhitespace', 'editor.renderWhitespace', 'select'), options: [
    { value: 'none', label: 'settings.renderWhitespaceNone' },
    { value: 'boundary', label: 'settings.renderWhitespaceBoundary' },
    { value: 'selection', label: 'settings.renderWhitespaceSelection' },
    { value: 'trailing', label: 'settings.renderWhitespaceTrailing' },
    { value: 'all', label: 'settings.renderWhitespaceAll' },
  ] },
  { ...row('files', 'autoSave', 'files.autoSave', 'select'), options: [
    { value: 'off', label: 'settings.autoSaveOff' },
    { value: 'afterDelay', label: 'settings.autoSaveAfterDelay' },
    { value: 'onFocusChange', label: 'settings.autoSaveOnFocusChange' },
  ] },
  row('files', 'autoSaveDelay', 'files.autoSaveDelay', 'number', 100, 10000),
  row('workbench', 'sidebarVisible', 'workbench.sideBar.visible', 'boolean'),
  row('workbench', 'panelVisible', 'workbench.panel.visible', 'boolean'),
  // Mirrors `explorer.excludeGitIgnore`, whose default is false: ignored entries
  // stay in the Explorer and are tinted, and this hides them instead.
  row('workbench', 'excludeGitIgnore', 'settings.excludeGitIgnore', 'boolean'),
];
const search = ref('');
const searchInput = ref<HTMLInputElement>();
const searchShortcutAria = computed(() => ariaKeyshortcuts(SETTINGS_SEARCH_SHORTCUTS, props.platform));
const searchPrimaryLabel = computed(() => shortcutLabel('focusSettingsSearch', props.platform));
const selected = ref<Section>('appearance');
const heading = ref<HTMLElement>();
const sections: { id: Section; icon: typeof Settings; keys: MessageKey[] }[] = [
  { id: 'general', icon: Settings, keys: ['locale.label', 'setup.guide', 'header.github'] },
  { id: 'appearance', icon: Palette, keys: ['settings.theme', 'settings.system', 'settings.light', 'settings.dark', 'settings.accent', 'settings.background', 'settings.foreground', 'header.colorScheme'] },
  { id: 'editor', icon: Code, keys: [] },
  { id: 'files', icon: Files, keys: [] },
  { id: 'connection', icon: Server, keys: ['apiEndpoint.title', 'apiEndpoint.label', 'settings.connectionStatus'] },
  { id: 'workbench', icon: Info, keys: ['header.history.show', 'header.inspector.show'] },
];
const values = computed(() => props.userSettings ?? normalizeUserSettings());
const defaults = { editor: DEFAULT_EDITOR_SETTINGS, files: DEFAULT_FILE_SETTINGS, workbench: DEFAULT_WORKBENCH_SETTINGS };
function valueOf(item: PreferenceRow): number | boolean | string {
  return (values.value[item.group] as unknown as Record<string, number | boolean | string>)[item.key];
}
function defaultOf(item: PreferenceRow): number | boolean | string {
  return (defaults[item.group] as unknown as Record<string, number | boolean | string>)[item.key];
}
// The two list-shaped preferences render in the same themed control as the
// workbench, so their option lists are translated here rather than in the template.
function preferenceOptions(item: PreferenceRow): DropdownOption[] {
  return (item.options ?? []).map((choice) => ({ value: choice.value, label: props.t(choice.label) }));
}
const colorSchemeDropdown = computed<DropdownOption[]>(
  () => colorSchemeOptions.map((option) => ({ value: option.id, label: props.t(`colorScheme.${option.id}`) })),
);
const onlyModified = computed(() => /(?:^|\s)@modified(?:\s|$)/i.test(search.value));
const queryTerms = computed(() => search.value.replace(/(?:^|\s)@modified(?=\s|$)/gi, ' ').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean));
function matches(keys: MessageKey[], modified = false, id = '', section?: Section, value?: string | number | boolean): boolean {
  if (onlyModified.value && !modified) return false;
  const text = [id, value, ...keys.map(props.t), section ? props.t(`settings.${section}`) : ''].join(' ').toLocaleLowerCase();
  return queryTerms.value.every((term) => text.includes(term));
}
function preferenceValue(item: PreferenceRow): string {
  const option = item.options?.find((choice) => choice.value === valueOf(item));
  return option ? `${option.value} ${props.t(option.label)}` : String(valueOf(item));
}
function valueMatchesSearch(value: string): boolean {
  const text = value.toLocaleLowerCase();
  return queryTerms.value.some((term) => text.includes(term));
}
function visibleRows(section: Section): PreferenceRow[] {
  return preferenceRows.filter((item) => item.group === section && matches([item.label, item.description], valueOf(item) !== defaultOf(item), item.id, section, preferenceValue(item)));
}
function existingCount(section: Section): number {
  if (section === 'general') return Number(matches(['locale.label'], props.locale !== 'en', 'workbench.language', section, props.t(`locale.${props.locale === 'en' ? 'english' : 'chinese'}`))) + Number(matches(['setup.guide'], false, '', section)) + Number(matches(['header.github'], false, '', section));
  if (section === 'appearance') return Number(matches(['settings.theme', 'settings.system', 'settings.light', 'settings.dark'], props.preference !== 'system', 'workbench.colorTheme', section, props.t(`settings.${props.preference}`))) + Number(matches(['header.colorScheme'], props.colorScheme !== DEFAULT_COLOR_SCHEME, 'workbench.colorScheme', section, props.t(`colorScheme.${props.colorScheme}`))) + colorKeys.filter((key) => matches([`settings.${key}`], Boolean(props.customized?.[key]), `workbench.colorCustomizations.${key}`, section, props.colors[key])).length;
  if (section === 'connection') return Number(matches(['settings.connectionStatus'], false, '', section, props.t(`connection.${props.connectionState}`))) + Number(matches(['apiEndpoint.title', 'apiEndpoint.label'], Boolean(props.apiEndpoint), 'connection.apiEndpoint', section, props.apiEndpoint || props.t('settings.defaultEndpoint')));
  if (section === 'workbench') return Number(matches(['header.history.show'], false, '', section)) + Number(matches(['header.inspector.show'], false, '', section));
  return 0;
}
const visibleSections = computed(() => sections.filter((section) => existingCount(section.id) + visibleRows(section.id).length > 0));
const current = computed(() => visibleSections.value.find((section) => section.id === selected.value) ?? visibleSections.value[0]);
const searching = computed(() => Boolean(search.value.trim()));
const renderedSections = computed(() => searching.value ? visibleSections.value : current.value ? [current.value] : []);
const resultCount = computed(() => visibleSections.value.reduce((total, section) => total + existingCount(section.id) + visibleRows(section.id).length, 0));
const modes: ThemePreference[] = ['system', 'light', 'dark'];
const colorKeys: AppearanceColor[] = ['accent', 'background', 'foreground'];
const drafts = ref({ ...props.colors });
const numberDrafts = ref<Record<string, string>>({});
watch(() => props.colors, (value) => { drafts.value = { ...value }; }, { deep: true });
watch(values, () => {
  for (const item of preferenceRows) if (item.kind === 'number') numberDrafts.value[item.id] = String(valueOf(item));
}, { deep: true, immediate: true });
const validColor = (value: string) => /^#[\da-f]{6}$/i.test(value);
function validNumber(item: PreferenceRow): boolean {
  const draft = numberDrafts.value[item.id];
  const value = Number(draft);
  return draft.trim() !== '' && Number.isInteger(value) && value >= (item.min ?? 0) && value <= (item.max ?? Infinity);
}
function changeColor(key: AppearanceColor, value: string): void {
  drafts.value[key] = value;
  if (validColor(value)) emit('changeColor', key, value.toLowerCase());
}
function resetThemePreference(): void {
  emit('changeTheme', 'system');
}
function resetColorScheme(): void {
  emit('changeColorScheme', DEFAULT_COLOR_SCHEME);
}
function resetLanguage(): void {
  emit('changeLocale', DEFAULT_LOCALE);
}
function changePreference(item: PreferenceRow, value: number | boolean | string): void {
  if (item.group === 'editor') emit('changeEditorSetting', item.key as keyof EditorSettings, value as number | boolean);
  else if (item.group === 'files') emit('changeFileSetting', item.key as keyof FileSettings, value as FileSettings[keyof FileSettings]);
  else emit('changeWorkbenchSetting', item.key as keyof WorkbenchSettings, Boolean(value));
}
function changeNumber(item: PreferenceRow, value: string): void {
  numberDrafts.value[item.id] = value;
  if (validNumber(item)) changePreference(item, Number(value));
}
function resetPreference(item: PreferenceRow): void {
  numberDrafts.value[item.id] = String(defaultOf(item));
  changePreference(item, defaultOf(item));
}
function toggleModified(): void {
  search.value = onlyModified.value ? search.value.replace(/(?:^|\s)@modified(?=\s|$)/gi, ' ').trim() : `@modified ${search.value}`.trim();
}
function formatMessage(key: MessageKey, parameters: Record<string, number>): string {
  return props.t(key).replace(/\{(\w+)\}/g, (placeholder, name: string) => String(parameters[name] ?? placeholder));
}
function selectSection(id: Section): void {
  selected.value = id;
  if (searching.value) document.querySelector<HTMLElement>(`[data-settings-group="${id}"]`)?.scrollIntoView?.({ block: 'start' });
  else void nextTick(() => heading.value?.focus());
}
function focusSearch(): void {
  searchInput.value?.focus();
}
function clearSearch(): boolean {
  if (search.value === '') return false;
  search.value = '';
  searchInput.value?.focus();
  return true;
}
defineExpose({ clearSearch, focusSearch });
onMounted(() => heading.value?.focus());
</script>

<template>
  <section class="settings-view" data-testid="settings-view" :aria-label="t('settings.title')">
    <div class="settings-page">
      <header class="settings-page__header">
        <button class="settings-back" type="button" data-action="settings-back" @click="emit('back')"><ArrowLeft :size="16" aria-hidden="true" />{{ t('settings.back') }}</button>
        <div class="settings-search">
          <Search :size="16" aria-hidden="true" />
          <input ref="searchInput" v-model="search" type="search" :aria-label="t('settings.search')" :aria-keyshortcuts="searchShortcutAria" :placeholder="t('settings.search')" />
          <span class="settings-search__shortcuts" data-testid="settings-search-shortcuts" aria-hidden="true"><kbd>{{ searchPrimaryLabel }}</kbd><kbd>/</kbd></span>
          <button v-if="search" class="settings-search__clear" type="button" data-action="settings-search-clear" :aria-label="t('settings.clearSearch')" :title="t('settings.clearSearch')" @click="clearSearch"><X :size="15" aria-hidden="true" /></button>
        </div>
      </header>

      <aside class="settings-sidebar">
        <nav :aria-label="t('settings.sections')" class="settings-sections">
          <button v-for="section in visibleSections" :key="section.id" type="button" :data-section="section.id" :data-action="`settings-section-${section.id}`" :aria-current="current?.id === section.id ? 'page' : undefined" @click="selectSection(section.id)">
            <component :is="section.icon" :size="17" aria-hidden="true" />{{ t(`settings.${section.id}`) }}
          </button>
        </nav>
      </aside>

    <main class="settings-content">
      <header class="settings-header">
        <div class="settings-header__row">
          <h1 ref="heading" tabindex="-1">{{ searching || !current ? t('settings.title') : t(`settings.${current.id}`) }}</h1>

        </div>
        <div class="settings-header__controls"><button type="button" data-action="settings-filter-modified" :aria-pressed="onlyModified" @click="toggleModified">{{ t('settings.modified') }}</button><span v-if="searching && resultCount" role="status">{{ formatMessage('settings.searchResults', { count: resultCount }) }}</span></div>
      </header>
      <div class="settings-content__inner">
        <section v-for="section in renderedSections" :key="section.id" :data-settings-group="section.id" class="settings-group">
          <h2 v-if="searching" class="settings-group-title">{{ t(`settings.${section.id}`) }}</h2>
          <template v-if="section.id === 'appearance'">
            <fieldset v-if="matches(['settings.theme', 'settings.system', 'settings.light', 'settings.dark'], preference !== 'system', 'workbench.colorTheme', 'appearance')" class="settings-theme-picker"><legend>{{ t('settings.theme') }}</legend>
              <button v-if="preference !== 'system'" type="button" class="settings-reset-setting settings-theme-reset" data-reset-setting="workbench.colorTheme" :title="t('settings.resetSetting')" :aria-label="`${t('settings.resetSetting')}: ${t('settings.theme')}`" @click="resetThemePreference"><RotateCcw :size="14" aria-hidden="true" /></button>
              <div class="settings-theme-options">
                <button v-for="mode in modes" :key="mode" type="button" :data-theme-choice="mode" :data-action="`theme-${mode}`" :aria-pressed="preference === mode" @click="emit('changeTheme', mode)">
                  <span class="settings-theme-preview" :class="`settings-theme-preview--${mode}`" aria-hidden="true"><span class="settings-theme-preview__toolbar" /><span class="settings-theme-preview__window"><i /><i /><i /></span><span v-if="mode === 'system'" class="settings-theme-preview__split" /></span><span>{{ t(`settings.${mode}`) }}</span>
                </button>
              </div>
            </fieldset>
              <section v-if="existingCount('appearance') > Number(matches(['settings.theme', 'settings.system', 'settings.light', 'settings.dark'], preference !== 'system', 'workbench.colorTheme', 'appearance', t(`settings.${preference}`)))" class="settings-card" :aria-label="t('settings.colors')">
              <header class="settings-card__header"><div><h2>{{ t(theme === 'light' ? 'settings.lightColors' : 'settings.darkColors') }}</h2><p>{{ t('settings.perTheme') }}</p></div><button type="button" class="settings-text-button" data-action="reset-colors" @click="emit('resetColors')">{{ t('settings.reset') }}</button></header>
              <div v-if="matches(['header.colorScheme'], colorScheme !== DEFAULT_COLOR_SCHEME, 'workbench.colorScheme', 'appearance', t(`colorScheme.${colorScheme}`))" class="settings-row" :class="{ 'settings-row--modified': colorScheme !== DEFAULT_COLOR_SCHEME }"><span :id="'settings-color-scheme-label'">{{ t('header.colorScheme') }}</span><div class="settings-row__actions"><DropdownSelect :model-value="colorScheme" :options="colorSchemeDropdown" :label="t('header.colorScheme')" data-testid="settings-color-scheme" @update:model-value="emit('changeColorScheme', $event as ColorScheme)" /><button v-if="colorScheme !== DEFAULT_COLOR_SCHEME" type="button" class="settings-reset-setting" data-reset-setting="workbench.colorScheme" :title="t('settings.resetSetting')" :aria-label="`${t('settings.resetSetting')}: ${t('header.colorScheme')}`" @click="resetColorScheme"><RotateCcw :size="14" aria-hidden="true" /></button></div></div>
              <template v-for="key in colorKeys" :key="key"><div v-if="matches([`settings.${key}`], Boolean(customized?.[key]), `workbench.colorCustomizations.${key}`, 'appearance', colors[key])" class="settings-row" :class="{ 'settings-row--modified': customized?.[key] }"><label :for="`settings-${key}`">{{ t(`settings.${key}`) }}</label><div class="settings-row__actions"><div class="settings-color-control"><input type="color" :value="colors[key]" :aria-label="t(`settings.${key}`)" @input="changeColor(key, ($event.target as HTMLInputElement).value)" /><input :id="`settings-${key}`" :data-color="key" :value="drafts[key]" :aria-invalid="!validColor(drafts[key])" :aria-describedby="!validColor(drafts[key]) ? 'settings-color-error' : undefined" spellcheck="false" maxlength="7" @input="changeColor(key, ($event.target as HTMLInputElement).value)" /></div><button v-if="customized?.[key]" type="button" class="settings-reset-setting" :data-reset-setting="`workbench.colorCustomizations.${key}`" :title="t('settings.resetSetting')" :aria-label="`${t('settings.resetSetting')}: ${t(`settings.${key}`)}`" @click="emit('resetColor', key)"><RotateCcw :size="14" aria-hidden="true" /></button></div></div></template>
              <p v-if="colorKeys.some((key) => !validColor(drafts[key]))" id="settings-color-error" class="settings-error" role="alert">{{ t('settings.invalidColor') }}</p><p class="settings-card__note">{{ t('settings.contrast') }}</p>
            </section>
          </template>
          <section v-if="section.id === 'general'" class="settings-card">
            <div v-if="matches(['locale.label'], locale !== DEFAULT_LOCALE, 'workbench.language', 'general', t(locale === DEFAULT_LOCALE ? 'locale.english' : 'locale.chinese'))" class="settings-row" :class="{ 'settings-row--modified': locale !== DEFAULT_LOCALE }"><span>{{ t('locale.label') }}</span><div class="settings-row__actions"><LocaleSwitcher :locale="locale" :t="t" @change="emit('changeLocale', $event)" /><button v-if="locale !== DEFAULT_LOCALE" type="button" class="settings-reset-setting" data-reset-setting="workbench.language" :title="t('settings.resetSetting')" :aria-label="`${t('settings.resetSetting')}: ${t('locale.label')}`" @click="resetLanguage"><RotateCcw :size="14" aria-hidden="true" /></button></div></div>
            <button v-if="matches(['setup.guide'], false, '', 'general')" class="settings-link-row" type="button" data-action="open-setup-guide" data-testid="settings-open-setup" @click="emit('openSetup')"><BookOpen :size="19" aria-hidden="true" />{{ t('setup.guide') }}<span aria-hidden="true">→</span></button>
            <button v-if="matches(['header.github'], false, '', 'general')" class="settings-link-row" type="button" data-action="open-github" @click="emit('openGithub')"><ExternalLink :size="19" aria-hidden="true" />{{ t('header.github') }}<span aria-hidden="true">↗</span></button>
          </section>
          <section v-if="section.id === 'connection'" class="settings-card">
            <div v-if="matches(['settings.connectionStatus'], false, '', 'connection', t(`connection.${connectionState}`))" class="settings-row"><span>{{ t('settings.connectionStatus') }}</span><span class="settings-connection" :data-state="connectionState"><i aria-hidden="true" />{{ t(`connection.${connectionState}`) }}</span></div>
            <div v-if="matches(['apiEndpoint.title', 'apiEndpoint.label'], Boolean(apiEndpoint), 'connection.apiEndpoint', 'connection', apiEndpoint || t('settings.defaultEndpoint'))" class="settings-row settings-row--endpoint" :class="{ 'settings-row--modified': apiEndpoint }"><div><h2>{{ t('apiEndpoint.title') }}</h2><p>{{ apiEndpoint || t('settings.defaultEndpoint') }}</p></div><button type="button" class="settings-text-button" data-action="open-api-endpoint" @click="emit('openApiEndpoint')">{{ t('settings.configure') }}</button></div>
          </section>
          <div v-for="item in visibleRows(section.id)" :key="item.id" class="settings-row settings-preference" :class="{ 'settings-row--modified': valueOf(item) !== defaultOf(item) }" :data-setting-row="item.id">
            <div class="settings-preference__copy">
              <label :for="`settings-${item.id}`"><SearchMatch :text="t(item.label)" :terms="queryTerms" /></label>
              <code><SearchMatch :text="item.id" :terms="queryTerms" /></code>
              <p :id="`settings-description-${item.id}`"><SearchMatch :text="t(item.description)" :terms="queryTerms" /></p>
              <p v-if="searching && valueMatchesSearch(preferenceValue(item))" class="settings-preference__current" :data-search-value="item.id"><span>{{ t('settings.currentValue') }}</span><code><SearchMatch :text="preferenceValue(item)" :terms="queryTerms" /></code></p>
            </div>
            <div class="settings-preference__control">
              <input v-if="item.kind === 'boolean'" :id="`settings-${item.id}`" type="checkbox" :data-setting="item.id" :checked="Boolean(valueOf(item))" :aria-describedby="`settings-description-${item.id}`" @change="changePreference(item, ($event.target as HTMLInputElement).checked)" />
              <template v-else-if="item.kind === 'number'"><input :id="`settings-${item.id}`" type="number" :data-setting="item.id" :value="numberDrafts[item.id]" :min="item.min" :max="item.max" step="1" :aria-invalid="!validNumber(item)" :aria-describedby="`settings-description-${item.id}${!validNumber(item) ? ` settings-error-${item.id}` : ''}`" @input="changeNumber(item, ($event.target as HTMLInputElement).value)" /><p v-if="!validNumber(item)" :id="`settings-error-${item.id}`" class="settings-error" role="alert">{{ formatMessage('settings.invalidNumber', { min: item.min ?? 0, max: item.max ?? 0 }) }}</p></template>
              <DropdownSelect v-else :model-value="String(valueOf(item))" :options="preferenceOptions(item)" :label="t(item.label)" :data-setting="item.id" @update:model-value="changePreference(item, $event)" />
              <button v-if="valueOf(item) !== defaultOf(item)" type="button" class="settings-reset-setting" :data-reset-setting="item.id" :title="t('settings.resetSetting')" :aria-label="`${t('settings.resetSetting')}: ${t(item.label)}`" @click="resetPreference(item)"><RotateCcw :size="14" aria-hidden="true" /></button>
            </div>
          </div>
          <section v-if="section.id === 'workbench'" class="settings-card">
            <button v-if="matches(['header.history.show'], false, '', 'workbench')" class="settings-link-row" type="button" data-action="settings-show-history" @click="emit('showHistory')"><Clock :size="19" aria-hidden="true" />{{ t('header.history.show') }}<span aria-hidden="true">→</span></button>
            <button v-if="matches(['header.inspector.show'], false, '', 'workbench')" class="settings-link-row" type="button" data-action="settings-show-inspector" @click="emit('showInspector')"><Info :size="19" aria-hidden="true" />{{ t('header.inspector.show') }}<span aria-hidden="true">→</span></button>
          </section>
        </section>
        <p v-if="!renderedSections.length" class="settings-empty" role="status">{{ t('settings.noResults') }}</p>
      </div>
    </main>
    </div>
  </section>
</template>

<style src="../styles/settings.css"></style>
