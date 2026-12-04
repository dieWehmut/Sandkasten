import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, test, vi } from 'vitest';
import SourceEditor from '../src/components/SourceEditor.vue';
import { TEST_CANVAS_CHAR_WIDTH, deterministicTextMetrics } from './testCanvas';

describe('test canvas contract', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  test('returns complete deterministic TextMetrics for measured text', () => {
    const metrics = deterministicTextMetrics('abc');
    expect(metrics).toEqual({
      width: 3 * TEST_CANVAS_CHAR_WIDTH,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 3 * TEST_CANVAS_CHAR_WIDTH,
      actualBoundingBoxAscent: 8,
      actualBoundingBoxDescent: 2,
      alphabeticBaseline: 0,
      emHeightAscent: 8,
      emHeightDescent: 2,
      fontBoundingBoxAscent: 8,
      fontBoundingBoxDescent: 2,
      hangingBaseline: 0,
      ideographicBaseline: 0,
    });
    expect(deterministicTextMetrics('abc')).toEqual(metrics);
  });

  test('renders a minimap update without CodeMirror plugin errors', async () => {
    const consoleErrors: unknown[][] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
      consoleErrors.push(args);
    });
    const wrapper = mount(SourceEditor, {
      attachTo: document.body,
      props: { modelValue: 'x = 1\n'.repeat(200), language: 'python', minimap: true },
    });

    try {
      const view = wrapper.vm.editorView as EditorView;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'y = 2\n'.repeat(200) } });
      view.requestMeasure();
      await nextTick();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(consoleErrors).toEqual([]);
    } finally {
      wrapper.unmount();
      consoleError.mockRestore();
    }
  });
});
