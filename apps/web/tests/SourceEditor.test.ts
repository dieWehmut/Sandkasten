import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { selectNextOccurrence } from '@codemirror/search';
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

  function press(view: EditorView, key: string, modifiers: { ctrlKey?: boolean; altKey?: boolean } = {}) {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
      key, code: key === 'ArrowDown' ? 'ArrowDown' : key, ...modifiers, bubbles: true, cancelable: true,
    }));
  }

  test('adds cursors and edits every range through the normal keymaps', async () => {
    const { wrapper, view } = mountEditor('name = 1\nname = 2\nname = 3');
    // jsdom has no line layout. Preserve the command's real line movement while
    // supplying the geometry that a browser would have measured.
    vi.spyOn(view, 'moveVertically').mockImplementation((range, forward) => {
      const line = view.state.doc.lineAt(range.head);
      const target = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, line.number + (forward ? 1 : -1))));
      return EditorSelection.cursor(target.from + Math.min(range.head - line.from, target.length));
    });
    view.dispatch({ selection: { anchor: 0 } });

    press(view, 'ArrowDown', { ctrlKey: true, altKey: true });
    press(view, 'ArrowDown', { ctrlKey: true, altKey: true });

    expect(view.state.selection.ranges.map((range) => range.head)).toEqual([0, 9, 18]);

    view.dispatch(view.state.replaceSelection('label'));
    await nextTick();
    expect(view.state.doc.toString()).toBe('labelname = 1\nlabelname = 2\nlabelname = 3');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['labelname = 1\nlabelname = 2\nlabelname = 3']);

    const second = view.state.doc.line(2).from;
    const third = view.state.doc.line(3).from;
    view.dispatch({ selection: { anchor: 5, head: 0 } });
    press(view, 'd', { ctrlKey: true });
    expect(view.state.selection.ranges.map((range) => [range.from, range.to])).toEqual([[0, 5], [second, second + 5]]);

    selectNextOccurrence(view);
    expect(view.state.selection.ranges.map((range) => [range.from, range.to])).toEqual([[0, 5], [second, second + 5], [third, third + 5]]);

    press(view, 'Escape');
    expect(view.state.selection.ranges).toHaveLength(1);
    wrapper.unmount();
  });

  test('keeps and edits multiple ranges with the selection drawing layer mounted', () => {
    const { wrapper, view } = mountEditor('alpha = 1\nbeta = 2\ngamma = 3');
    const secondLine = view.state.doc.line(2);
    const thirdLine = view.state.doc.line(3);
    view.dispatch({ selection: EditorSelection.create([
      EditorSelection.range(0, 5),
      EditorSelection.range(secondLine.from, secondLine.from + 4),
      EditorSelection.range(thirdLine.from, thirdLine.from + 5),
    ]) });

    expect(view.state.selection.ranges.map((range) => view.state.sliceDoc(range.from, range.to))).toEqual(['alpha', 'beta', 'gamma']);
    expect(view.dom.querySelectorAll('.cm-selectionLayer')).toHaveLength(1);
    expect(view.dom.querySelectorAll('.cm-cursorLayer')).toHaveLength(1);

    view.dispatch(view.state.replaceSelection('token'));
    expect(view.state.doc.toString()).toBe('token = 1\ntoken = 2\ntoken = 3');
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
