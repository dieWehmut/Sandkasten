import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { undo, undoDepth } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import SourceEditor from '../src/components/SourceEditor.vue';
import { languageExtensionForRuntime, languageForPath } from '../src/editor/language';

describe('SourceEditor', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function mountEditor(modelValue: string) {
    const wrapper = mount(SourceEditor, { attachTo: document.body, props: { modelValue, language: 'python' } });
    const view = wrapper.vm.editorView as EditorView;
    view.requestMeasure();
    view.focus();
    return { wrapper, view };
  }

  function press(view: EditorView, key: string, modifiers: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
      key, code: key === 'ArrowDown' ? 'ArrowDown' : key, ...modifiers, bubbles: true, cancelable: true,
    });
    view.contentDOM.dispatchEvent(event);
    return event;
  }

  test('keeps undo and selection with each open tab and forgets closed files', async () => {
    const openPaths = ['a.py', 'b.py'];
    const wrapper = mount(SourceEditor, {
      attachTo: document.body, props: { modelValue: 'one', language: 'python', documentId: 'a.py', openPaths },
    });
    const view = wrapper.vm.editorView as EditorView;
    view.dispatch({ changes: { from: 3, insert: '!' }, selection: { anchor: 4 } });
    await wrapper.setProps({ documentId: 'b.py', modelValue: 'two' });
    expect(undoDepth(view.state)).toBe(0);
    expect(view.state.selection.main.head).toBe(0);
    view.dispatch({ changes: { from: 3, insert: '?' } });
    await wrapper.setProps({ documentId: 'a.py', modelValue: 'one!' });
    expect(view.state.selection.main.head).toBe(4);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe('one');
    await wrapper.setProps({ openPaths: ['a.py'] });
    await wrapper.setProps({ documentId: 'b.py', modelValue: 'two?', openPaths });
    expect(undoDepth(view.state)).toBe(0);
    wrapper.unmount();
  });

  test('uses keyboard shortcuts to add, edit, and collapse multiple selections', async () => {
    const { wrapper, view } = mountEditor('name = 1\nname = 2\nname = 3');
    // jsdom has no line layout. Preserve the command's real line movement while
    // supplying the geometry that a browser would have measured.
    vi.spyOn(view, 'moveVertically').mockImplementation((range, forward) => {
      const line = view.state.doc.lineAt(range.head);
      const target = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, line.number + (forward ? 1 : -1))));
      return EditorSelection.cursor(target.from + Math.min(range.head - line.from, target.length));
    });
    view.dispatch({ selection: { anchor: 0 } });

    expect(press(view, 'ArrowDown', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(press(view, 'ArrowDown', { ctrlKey: true, altKey: true }).defaultPrevented).toBe(true);

    expect(view.state.selection.ranges.map((range) => range.head)).toEqual([0, 9, 18]);

    view.dispatch(view.state.replaceSelection('label'));
    await nextTick();
    expect(view.state.doc.toString()).toBe('labelname = 1\nlabelname = 2\nlabelname = 3');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['labelname = 1\nlabelname = 2\nlabelname = 3']);

    const second = view.state.doc.line(2).from;
    const third = view.state.doc.line(3).from;
    view.dispatch({ selection: { anchor: 5, head: 0 } });
    expect(press(view, 'd', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(view.state.selection.ranges.map((range) => [range.from, range.to])).toEqual([[0, 5], [second, second + 5]]);

    expect(press(view, 'd', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(view.state.selection.ranges.map((range) => [range.from, range.to])).toEqual([[0, 5], [second, second + 5], [third, third + 5]]);

    expect(press(view, 'Escape').defaultPrevented).toBe(true);
    expect(view.state.selection.ranges).toHaveLength(1);
    wrapper.unmount();
  });

  test('uses Alt-click for an additional cursor without retaining a shifted click range', () => {
    const { wrapper, view } = mountEditor('alpha\nbravo\ncharlie');
    view.dispatch({ selection: EditorSelection.cursor(0) });
    const secondLine = view.state.doc.line(2);
    vi.spyOn(view, 'posAtCoords').mockReturnValue(secondLine.from + 2);

    const plainClick = new MouseEvent('mousedown', { button: 0 });
    const ctrlClick = new MouseEvent('mousedown', { button: 0, ctrlKey: true });
    const altClick = new MouseEvent('mousedown', { button: 0, altKey: true });
    const altShiftClick = new MouseEvent('mousedown', { button: 0, altKey: true, shiftKey: true });
    const ctrlAltShiftClick = new MouseEvent('mousedown', { button: 0, ctrlKey: true, altKey: true, shiftKey: true });
    const addsSelectionRange = view.state.facet(EditorView.clickAddsSelectionRange)[0];
    expect(addsSelectionRange(plainClick)).toBe(false);
    expect(addsSelectionRange(ctrlClick)).toBe(false);
    expect(addsSelectionRange(altClick)).toBe(true);
    expect(addsSelectionRange(altShiftClick)).toBe(false);
    expect(addsSelectionRange(ctrlAltShiftClick)).toBe(false);

    const style = view.state.facet(EditorView.mouseSelectionStyle)
      .map((makeStyle) => makeStyle(view, altClick))
      .find((candidate) => candidate != null);
    if (!style) throw new Error('Alt-click should keep the rectangular selection style');
    expect(style.get(altClick, false, true).ranges.map((range) => range.head)).toEqual([0, secondLine.from + 2]);
    wrapper.unmount();
  });

  test('builds multiple ranges for an Alt drag and keeps decorative layers out of the accessibility tree', () => {
    const { wrapper, view } = mountEditor('abc\nabcd\nabcde');
    const thirdLine = view.state.doc.line(3);
    const start = new MouseEvent('mousedown', { button: 0, altKey: true, clientX: 0, clientY: 0 });
    const end = new MouseEvent('mousemove', { buttons: 1, altKey: true, clientX: 14, clientY: 20 });
    const positions = new Map<number, number>([[0, 0], [20, thirdLine.from + 2]]);
    vi.spyOn(view, 'posAtCoords').mockImplementation(({ x, y }) => positions.get(y) ?? x / 7);

    const style = view.state.facet(EditorView.mouseSelectionStyle)
      .map((makeStyle) => makeStyle(view, start))
      .find((candidate) => candidate != null);
    if (!style) throw new Error('Alt-left-drag should use the rectangular selection style');
    expect(style.get(end, false, false).ranges.map((range) => view.state.sliceDoc(range.from, range.to))).toEqual(['ab', 'ab', 'ab']);

    expect(view.contentDOM.getAttribute('role')).toBe('textbox');
    expect(view.contentDOM.getAttribute('aria-multiline')).toBe('true');
    expect(view.dom.querySelector('.cm-selectionLayer')?.getAttribute('aria-hidden')).toBe('true');
    expect(view.dom.querySelector('.cm-cursorLayer')?.getAttribute('aria-hidden')).toBe('true');
    expect(view.dom.querySelector('.cm-announced')?.getAttribute('aria-live')).toBe('polite');
    wrapper.unmount();
  });

  test('shows a crosshair only while Alt enables rectangular selection', () => {
    const { wrapper, view } = mountEditor('x = 1');
    expect(view.contentDOM.style.cursor).toBe('');

    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true, bubbles: true }));
    expect(view.contentDOM.style.cursor).toBe('crosshair');

    view.contentDOM.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', bubbles: true }));
    expect(view.contentDOM.style.cursor).toBe('');
    wrapper.unmount();
  });

  test('maps the requested runtimes to CodeMirror language support and keeps unknown runtimes plain text', () => {
    for (const runtime of ['javascript', 'typescript', 'python', 'go', 'rust', 'c', 'cpp', 'c++', 'java', 'json']) {
      expect(languageExtensionForRuntime(runtime), runtime).not.toBeNull();
    }
    expect(languageExtensionForRuntime('future-language')).toBeNull();
  });

  test('highlights every file extension the explorer tells users it knows', () => {
    // A mapped extension that resolves to no parser renders the file as flat
    // text while the explorer still shows a language icon, so the two maps are
    // checked together: whatever the explorer calls a language must highlight.
    const covered = [
      'app.py', 'app.js', 'app.mjs', 'app.cjs', 'app.ts', 'app.tsx', 'app.jsx',
      'main.go', 'lib.rs', 'main.c', 'main.cpp', 'Main.java', 'data.json',
      'site.css', 'theme.scss', 'page.html', 'page.htm', 'App.vue',
      'README.md', 'docs.mdx', 'query.sql', 'config.yaml', 'config.yml',
      'run.sh', 'build.bash',
    ];
    for (const file of covered) {
      const runtime = languageForPath(file);
      expect(runtime, file + ' must resolve to a runtime').not.toBe('');
      expect(languageExtensionForRuntime(runtime), file + ' must highlight as ' + runtime).not.toBeNull();
    }
  });

  test('edits source through CodeMirror and follows external model updates', async () => {
    const wrapper = mount(SourceEditor, {
      props: {
        modelValue: 'console.log("first")',
        language: 'javascript',
        label: 'Program source',
      },
    });
    const view = wrapper.vm.editorView as EditorView;

    expect(wrapper.get('[role="textbox"]').attributes('aria-label')).toBe('Program source');
    expect(view.state.doc.toString()).toBe('console.log("first")');

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'console.log("second")' } });
    await nextTick();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['console.log("second")']);

    await wrapper.setProps({ modelValue: 'console.log("external")' });
    expect(view.state.doc.toString()).toBe('console.log("external")');
  });

  test('updates the contenteditable aria-label when the parent changes the editor label', async () => {
    const wrapper = mount(SourceEditor, {
      props: {
        modelValue: 'print("ok")',
        language: 'python',
        label: 'Program source',
      },
    });

    expect(wrapper.get('[role="textbox"]').attributes('aria-label')).toBe('Program source');

    await wrapper.setProps({ label: '程序源码' });

    expect(wrapper.get('[role="textbox"]').attributes('aria-label')).toBe('程序源码');
  });

  test('updates language and disabled state without recreating the editor, then destroys it on unmount', async () => {
  });

  test('mounts the minimap only when asked and toggles it without recreating the editor', async () => {
    const wrapper = mount(SourceEditor, {
      props: { modelValue: 'print("ok")', language: 'python' },
    });
    const view = wrapper.vm.editorView as EditorView;

    expect(wrapper.find('.cm-minimap-gutter').exists()).toBe(false);

    await wrapper.setProps({ minimap: true });
    expect(wrapper.find('.cm-minimap-gutter').exists()).toBe(true);
    expect(wrapper.vm.editorView).toBe(view);

    await wrapper.setProps({ minimap: false });
    expect(wrapper.find('.cm-minimap-gutter').exists()).toBe(false);
    expect(wrapper.vm.editorView).toBe(view);
  });

  test('hides the minimap slider until the pointer enters the strip', async () => {
    // The reference's `minimap.showSlider` default is `"mouseover"`, and the
    // plugin expresses that as this class: it starts the overlay container at
    // `opacity: 0` and reveals it on hover. A permanently painted slider is the
    // regression this guards.
    const wrapper = mount(SourceEditor, {
      props: { modelValue: 'x = 1', language: 'python', minimap: true },
    });
    const container = wrapper.get('.cm-minimap-overlay-container');
    expect(container.classes()).toContain('cm-minimap-overlay-mouse-over');
    expect(container.classes()).not.toContain('cm-minimap-overlay-active');
    wrapper.unmount();
  });

  test('publishes the editor height the minimap needs, and survives no ResizeObserver', () => {
    // The minimap plugin sizes its box to `clientHeight / SizeRatio`, so the
    // stylesheet needs the real visible height. jsdom reports no layout, which
    // makes this the case where the observer is missing entirely.
    const original = globalThis.ResizeObserver;
    // @ts-expect-error -- the point of the test is the missing implementation.
    delete globalThis.ResizeObserver;
    try {
      const wrapper = mount(SourceEditor, {
        props: { modelValue: 'x = 1', language: 'python', minimap: true },
      });
      // Mounting at all is the assertion: a hard dependency on ResizeObserver
      // would throw here.
      expect(wrapper.find('.source-editor__surface').exists()).toBe(true);
      const surface = wrapper.get('.source-editor__surface').element as HTMLElement;
      // jsdom reports clientHeight 0, so the published value is "0px" — the
      // variable exists and is a length, which is what the stylesheet consumes.
      expect(surface.style.getPropertyValue('--editor-visible-height')).toMatch(/^\d+px$/);
      wrapper.unmount();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  test('updates language and disabled state without recreating the editor, then destroys it on unmount', async () => {
    const destroy = vi.spyOn(EditorView.prototype, 'destroy');
    const wrapper = mount(SourceEditor, {
      props: { modelValue: 'print("ok")', language: 'python', disabled: false },
    });
    const view = wrapper.vm.editorView as EditorView;

    await wrapper.setProps({ language: 'rust', disabled: true, label: 'Disabled source' });
    expect(wrapper.vm.editorView).toBe(view);
    expect(wrapper.get('[role="textbox"]').attributes('aria-label')).toBe('Disabled source');
    expect(wrapper.get('[role="textbox"]').attributes('aria-disabled')).toBe('true');

    wrapper.unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
    destroy.mockRestore();
  });
});
