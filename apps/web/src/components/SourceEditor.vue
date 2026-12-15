<script setup lang="ts">
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, redoDepth, selectAll, undo, undoDepth } from '@codemirror/commands';
import { bracketMatching, indentUnit } from '@codemirror/language';
import { openSearchPanel, highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, crosshairCursor, drawSelection, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view';
import { showMinimap } from '@replit/codemirror-minimap';
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { languageExtensionForRuntime } from '../editor/language';
import { sourceCompletion } from '../editor/completion';
import { sourceHighlighting } from '../editor/highlight';
import { indentGuides } from '../editor/indentGuides';
import { foldingExtensions } from '../editor/folding';
import { stickyScroll } from '../editor/stickyScroll';
import { scrollShadows } from '../editor/scrollShadows';
import { bracketColorization } from '../editor/rainbowBrackets';
import { scrollBeyondLastLine } from '../editor/scrollBeyond';
import { renderWhitespace } from '../editor/renderWhitespace';
import { FindWidgetPanel } from '../editor/findWidget';
import { EDITOR_MENU, editorMenuEntries, type EditorMenuAction } from '../editor/editorMenu';
import type { ContextMenuEntry } from './contextMenu';
import ContextMenu from './ContextMenu.vue';
import { useTranslation } from '../i18n/useTranslation';
import { normalizeUserSettings, type EditorSettings } from '../state/editorSettings';

const props = withDefaults(defineProps<{
  modelValue: string;
  documentId?: string;
  openPaths?: readonly string[];
  language?: string;
  disabled?: boolean;
  label?: string;
  minimap?: boolean;
  options?: Partial<EditorSettings>;
}>(), {
  language: '',
  disabled: false,
  label: 'Source code',
  minimap: false,
});

const emit = defineEmits<{ 'update:modelValue': [value: string]; 'update:cursor': [position: { line: number; column: number }] }>();
const t = useTranslation();
const editorOptions = computed(() => ({
  ...normalizeUserSettings({ editor: props.options }).editor,
  // Keep the standalone/mobile component's legacy minimap default. The shared
  // settings object, when supplied by the workbench, takes precedence.
  minimap: props.options?.minimap ?? props.minimap,
}));
const editorHost = ref<HTMLElement>();
// CodeMirror commands must see the same unproxied state as the view.
const editorView = shallowRef<EditorView>();
let editorResizeObserver: ResizeObserver | undefined;
const languageCompartment = new Compartment();
const editableCompartment = new Compartment();
const minimapCompartment = new Compartment();
const optionsCompartment = new Compartment();
const completionCompartment = new Compartment();
let applyingExternalValue = false;

// Right-click opens the editor's own menu instead of the browser's.
const menuOpen = ref(false);
const menuAt = ref({ x: 0, y: 0 });
const menuEntries = ref<ContextMenuEntry[]>([]);
const clipboardMessage = ref('');
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

function currentView(): EditorView | undefined {
  return editorView.value;
}

// The reference opens the editor menu from the keyboard too (Shift+F10, or the
// dedicated menu key). It anchors at the caret, falling back to the editor's own
// box when the platform cannot report caret coordinates.
function openEditorMenuAtCaret(): boolean {
  const view = currentView();
  if (!view) return false;
  const head = view.state.selection.main.head;
  const coords = view.coordsAtPos(head);
  const box = editorHost.value?.getBoundingClientRect();
  openEditorMenu({
    clientX: coords?.left ?? box?.left ?? 0,
    clientY: coords?.bottom ?? box?.top ?? 0,
  } as MouseEvent);
  return true;
}

// VS Code keeps the selection when the editor is right-clicked, but CodeMirror
// resets the selection on any mouse press, so keep the secondary press away from
// CodeMirror and let the menu decide where the caret goes.
function onMouseDown(event: MouseEvent): void {
  if (event.button === 2) event.stopPropagation();
}

function openEditorMenu(event: MouseEvent): void {
  const view = currentView();
  if (!view) return;
  // VS Code moves the caret to the click unless it lands inside the selection.
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
  const selection = view.state.selection.main;
  if (at != null && (at < selection.from || at > selection.to)) {
    view.dispatch({ selection: { anchor: at } });
  }
  menuEntries.value = readEditorMenu();
  menuAt.value = { x: event.clientX, y: event.clientY };
  clipboardMessage.value = '';
  menuOpen.value = true;
  view.focus();
}

function readEditorMenu(): ContextMenuEntry[] {
  const view = currentView();
  if (!view) return [];
  return editorMenuEntries(t, {
    hasSelection: !view.state.selection.main.empty,
    canPaste: Boolean(globalThis.navigator?.clipboard?.readText),
    canUndo: undoDepth(view.state) > 0,
    canRedo: redoDepth(view.state) > 0,
    modifier: isMac ? 'Cmd' : 'Ctrl',
  });
}

async function runEditorMenuAction(id: string): Promise<void> {
  menuOpen.value = false;
  const view = currentView();
  if (!view) return;
  const selection = view.state.selection.main;
  clipboardMessage.value = '';
  const selected = view.state.sliceDoc(selection.from, selection.to);
  // CodeMirror's history and selection commands take a state target rather than
  // a view, so hand them one bound to this editor.
  const target = { state: view.state, dispatch: (transaction: Transaction) => view.dispatch(transaction) };

  try {
    if (id === 'cut' && selected) {
      await navigator.clipboard.writeText(selected);
      if (view.state !== target.state) return;
      view.dispatch({ changes: { from: selection.from, to: selection.to, insert: '' } });
    } else if (id === 'copy' && selected) {
      await navigator.clipboard.writeText(selected);
    } else if (id === 'paste') {
      const clip = await navigator.clipboard.readText();
      if (view.state !== target.state) return;
      if (clip) view.dispatch(view.state.replaceSelection(clip));
    }
  } catch {
    // The browser can refuse clipboard access; the keyboard shortcut still works.
    clipboardMessage.value = t('editor.clipboardDenied');
  }

  if (id === 'selectAll') selectAll(target);
  else if (id === 'find') {
    openSearchPanel(view);
    return;
  }
  else if (id === 'undo') undo(target);
  else if (id === 'redo') redo(target);
  view.focus();
}

function menuAction(id: string): void {
  void runEditorMenuAction(id as EditorMenuAction);
}

// Closing the menu (Escape or a click outside) hands focus back to the editor
// instead of dropping it on the document.
function closeEditorMenu(): void {
  menuOpen.value = false;
  currentView()?.focus();
}

// The minimap mounts its own column inside the editor, so the configuration
// rides in a compartment: toggling it never rebuilds the document or the
// cursors the user is working with. The plugin computes its own geometry from
// the editor's client height (`height = clientHeight / SizeRatio` for the box,
// `clientHeight` for the canvas), so nothing here sizes it.
//
// `showOverlay: 'mouse-over'` mirrors the reference's `minimap.showSlider`
// default of `"mouseover"`: the viewport slider stays hidden until the pointer
// enters the strip. The plugin's other value paints it permanently, which was
// the visible discrepancy.
function minimapExtension(): Extension {
  if (!editorOptions.value.minimap) return [];
  return showMinimap.compute([], () => ({
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'source-editor__minimap';
      return { dom };
    },
    displayText: 'characters',
    showOverlay: 'mouse-over',
  }));
}

function languageExtension(): Extension {
  return languageExtensionForRuntime(props.language) ?? [];
}

function completionExtension(): Extension {
  return sourceCompletion(props.language, editorOptions.value.quickSuggestions);
}

function optionsExtensions(): Extension[] {
  const options = editorOptions.value;
  return [
    EditorState.tabSize.of(options.tabSize),
    indentUnit.of(options.insertSpaces ? ' '.repeat(options.tabSize) : '\t'),
    // `EditorView.lineWrapping` is a view-level facet: a compartment can add it
    // but cannot take it away again, so toggling the preference off left the
    // editor wrapped. Swap the same class the facet would add instead — it carries
    // `white-space`, `word-break` and `overflow-wrap` from CodeMirror's own theme,
    // and `.cm-lineWrapping .cm-content { min-width: 0 }` lets the content shrink
    // to the viewport so lines can actually wrap. A bare `white-space: pre-wrap`
    // left the content at `min-width: max-content` and nothing wrapped.
    options.wordWrap
      ? EditorView.contentAttributes.of({ class: 'cm-lineWrapping' })
      : EditorView.contentAttributes.of({ style: 'white-space: pre;' }),
    options.lineNumbers ? lineNumbers() : [],
    // Folding, with the reference's chevron column beside the line numbers.
    foldingExtensions({ gutter: options.lineNumbers }),
    // The enclosing scope pinned to the editor's top edge, as
    // `editor.stickyScroll.enabled` does by default in the reference.
    options.stickyScroll ? stickyScroll() : [],
    // The fade along a scrolled edge, which the reference draws unconditionally.
    scrollShadows(),
    // Nesting-depth bracket colours, on by default in the reference.
    bracketColorization(options.bracketPairColorization),
    // `editor.scrollBeyondLastLine` is on by default, so the last line can be
    // brought to the top of the viewport.
    scrollBeyondLastLine(options.scrollBeyondLastLine),
    // `editor.renderWhitespace` defaults to `selection`.
    renderWhitespace(options.renderWhitespace),
    // Without a shared preference, retain document-detected guide spacing.
    options.indentGuides ? indentGuides(props.options?.tabSize === undefined ? undefined : options.tabSize) : [],
  ];
}

function editableExtensions(label: string, disabled: boolean): Extension[] {
  return [
    EditorState.readOnly.of(disabled),
    EditorView.editable.of(!disabled),
    EditorView.contentAttributes.of({
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': label,
      'aria-disabled': String(disabled),
      spellcheck: 'false',
    }),
  ];
}

function cursorOf(state: EditorState): { line: number; column: number } {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return { line: line.number, column: head - line.from + 1 };
}

function editorExtensions(): Extension[] {
  return [
    // VS Code adds a cursor on Alt-click. Shift is reserved for extending a
    // rectangular selection, so a shifted drag must not also retain a click
    // cursor created from the Ctrl modifier.
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.button === 0 && event.altKey && !event.shiftKey),
    drawSelection(),
    rectangularSelection(),
    crosshairCursor(),
    optionsCompartment.of(optionsExtensions()),
    highlightSpecialChars(),
    history(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    // `editor.css` styles `.cm-activeLineGutter` (the reference's
    // `editorLineNumber-activeForeground`), but CodeMirror only puts that class on
    // the gutter element when this extension is present — without it the rule and
    // its comment described a highlight that never appeared.
    highlightActiveLineGutter(),
    sourceHighlighting(),
    // VS Code highlights the other occurrences of the selected word.
    highlightSelectionMatches(),
    // The find widget floats over the editor's top-right corner, the way VS
    // Code's does, instead of CodeMirror's default strip inside the editor.
    search({ createPanel: (view) => new FindWidgetPanel(view, t) }),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      indentWithTab,
      // Keyboard access to the editor menu, as the reference offers it.
      { key: 'Shift-F10', run: () => openEditorMenuAtCaret() },
      { key: 'ContextMenu', run: () => openEditorMenuAtCaret() },
    ]),
    languageCompartment.of(languageExtension()),
    completionCompartment.of(completionExtension()),
    minimapCompartment.of(minimapExtension()),
    editableCompartment.of(editableExtensions(props.label, props.disabled)),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !applyingExternalValue) emit('update:modelValue', update.state.doc.toString());
      if (update.selectionSet || update.docChanged || update.focusChanged) emit('update:cursor', cursorOf(update.state));
      // rebuilt after the update that changed it (a reconfigure cannot run from
      // inside the update itself).
    }),
  ];
}

onMounted(() => {
  if (!editorHost.value) return;
  const state = EditorState.create({ doc: props.modelValue, extensions: editorExtensions() });
  editorView.value = new EditorView({ state, parent: editorHost.value });
  emit('update:cursor', cursorOf(state));

  // The minimap plugin sizes its box to `clientHeight / SizeRatio`, a quarter of
  // the editor, and its canvas to the full client height. Publishing the visible
  // height lets the stylesheet restate the box without touching the canvas.
  const host = editorHost.value;
  const syncHeight = (): void => {
    host.style.setProperty('--editor-visible-height', `${editorView.value?.dom.clientHeight ?? 0}px`);
  };
  syncHeight();
  // jsdom, which the unit tests run in, has no ResizeObserver.
  if (typeof ResizeObserver !== 'undefined') {
    editorResizeObserver = new ResizeObserver(syncHeight);
    editorResizeObserver.observe(host);
  }
});

// A tab switch must never be an edit that Undo can replay into another file.
// Keep each open file's selection, undo stack and scroll offsets with its state.
const savedTabs = new Map<string, { state: EditorState; top: number; left: number }>();
watch(() => props.openPaths, (paths) => {
  for (const id of savedTabs.keys()) if (!paths?.includes(id)) savedTabs.delete(id);
});

watch([() => props.documentId, () => props.modelValue], ([id, value], [previousId]) => {
  const view = editorView.value;
  if (!view) return;
  if (previousId !== id) {
    const scroller = view.scrollDOM;
    if (previousId && props.openPaths?.includes(previousId)) {
      savedTabs.set(previousId, { state: view.state, top: scroller.scrollTop, left: scroller.scrollLeft });
    }
    const cached = id ? savedTabs.get(id) : undefined;
    if (id) savedTabs.delete(id);
    // A file edited outside this view must use its latest contents. Apply any
    // settings changed while the tab was in the background before restoring it.
    const tab = cached?.state.doc.toString() === value ? cached : undefined;
    const state = tab ? tab.state.update({ effects: [
      optionsCompartment.reconfigure(optionsExtensions()),
      languageCompartment.reconfigure(languageExtension()),
      completionCompartment.reconfigure(completionExtension()),
      minimapCompartment.reconfigure(minimapExtension()),
      editableCompartment.reconfigure(editableExtensions(props.label, props.disabled)),
    ] }).state : EditorState.create({ doc: value, extensions: editorExtensions() });
    view.setState(state);
    scroller.scrollTop = tab?.top ?? 0;
    scroller.scrollLeft = tab?.left ?? 0;
    emit('update:cursor', cursorOf(state));
    return;
  }
  if (value === view.state.doc.toString()) return;
  applyingExternalValue = true;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  applyingExternalValue = false;
});

watch(() => props.language, () => {
  editorView.value?.dispatch({ effects: [
    languageCompartment.reconfigure(languageExtension()),
    completionCompartment.reconfigure(completionExtension()),
  ] });
});

watch(editorOptions, (options, previous) => {
  const effects = [optionsCompartment.reconfigure(optionsExtensions())];
  if (options.minimap !== previous.minimap) effects.push(minimapCompartment.reconfigure(minimapExtension()));
  if (options.quickSuggestions !== previous.quickSuggestions) effects.push(completionCompartment.reconfigure(completionExtension()));
  editorView.value?.dispatch({ effects });
}, { deep: true });

watch(() => [props.disabled, props.label] as const, ([disabled, label]) => {
  editorView.value?.dispatch({
    effects: editableCompartment.reconfigure(editableExtensions(label, disabled)),
  });
});

onBeforeUnmount(() => {
  editorResizeObserver?.disconnect();
  editorResizeObserver = undefined;
  editorView.value?.destroy();
  editorView.value = undefined;
});

// Search results use 1-based line numbers. A file may have changed since
// the search, so always land on a valid line even if the text no longer matches.
function reveal(lineNumber: number, query: string, caseSensitive: boolean): void {
  const view = currentView();
  if (!view) return;
  const line = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, lineNumber)));
  const normalize = (value: string) => caseSensitive ? value : value.toLowerCase();
  const index = normalize(line.text).indexOf(normalize(query));
  const anchor = Math.min(line.to, line.from + Math.max(0, index));
  const head = index < 0 ? anchor : Math.min(line.to, anchor + query.length);
  view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
  view.focus();
}

const menuController = inject(EDITOR_MENU, undefined);
onMounted(() => {
  if (menuController) menuController.value = { entries: readEditorMenu, execute: menuAction, reveal };
});
onBeforeUnmount(() => {
  if (menuController?.value?.execute === menuAction) menuController.value = undefined;
});

defineExpose({ editorView });
</script>

<template>
  <div class="source-editor" data-testid="source-editor" :style="{ '--editor-font-size': `${editorOptions.fontSize}px` }" @mousedown.capture="onMouseDown" @contextmenu.prevent="openEditorMenu">
    <div ref="editorHost" class="source-editor__surface" />
    <p v-if="clipboardMessage" class="source-editor__status" role="alert">{{ clipboardMessage }}</p>
    <ContextMenu
      :open="menuOpen"
      :x="menuAt.x"
      :y="menuAt.y"
      :entries="menuEntries"
      :label="t('editor.contextMenu')"
      @select="menuAction"
      @close="closeEditorMenu"
    />
  </div>
</template>
