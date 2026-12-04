// jsdom has no canvas backend. CodeMirror's minimap calls `measureText()` while
// rendering, so the test context must return the complete, deterministic
// TextMetrics contract rather than the `undefined` a generic no-op would give.
export const TEST_CANVAS_CHAR_WIDTH = 7;

export function deterministicTextMetrics(text: string): TextMetrics {
  const width = Array.from(String(text)).length * TEST_CANVAS_CHAR_WIDTH;
  return {
    width,
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: width,
    actualBoundingBoxAscent: 8,
    actualBoundingBoxDescent: 2,
    alphabeticBaseline: 0,
    emHeightAscent: 8,
    emHeightDescent: 2,
    fontBoundingBoxAscent: 8,
    fontBoundingBoxDescent: 2,
    hangingBaseline: 0,
    ideographicBaseline: 0,
  };
}

export function createTestCanvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const state: Record<PropertyKey, unknown> = {};
  return new Proxy(state, {
    get: (target, property) => {
      if (property === 'measureText') return (text: string) => deterministicTextMetrics(text);
      if (property === 'canvas') return canvas;
      return target[property] ?? (() => undefined);
    },
    set: (target, property, value) => {
      target[property] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}
