import { createRenderer } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSecretVisibility } from '../src/composables/use-secret-visibility';

type RenderNode = { parent?: RenderNode };
const renderer = createRenderer<RenderNode, RenderNode>({ insert: (node, parent) => { node.parent = parent; }, remove: node => { delete node.parent; }, createElement: () => ({}), createText: () => ({}), createComment: () => ({}), setText: () => {}, setElementText: () => {}, parentNode: node => node.parent ?? null, nextSibling: () => null, patchProp: () => {} });

let visibility: string;
let listeners: Map<string, Set<() => void>>;
let secret: ReturnType<typeof useSecretVisibility>;
let app: { unmount: () => void };

beforeEach(() => {
  visibility = 'visible';
  listeners = new Map();
  vi.stubGlobal('document', {
    get visibilityState() { return visibility; },
    addEventListener: (type: string, handler: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(handler);
    },
    removeEventListener: (type: string, handler: () => void) => { listeners.get(type)?.delete(handler); },
  });
  const created = renderer.createApp({ setup() { secret = useSecretVisibility(); return () => null; } });
  created.mount({});
  app = { unmount: () => created.unmount() };
});
afterEach(() => { app.unmount(); vi.unstubAllGlobals(); });

const fireVisibility = () => { for (const handler of listeners.get('visibilitychange') ?? []) handler(); };

it('starts hidden, toggles visible and hides again', () => {
  expect(secret.visible.value).toBe(false);
  secret.toggle();
  expect(secret.visible.value).toBe(true);
  secret.toggle();
  expect(secret.visible.value).toBe(false);
});

it('hides when focus leaves the field but keeps focus on the eye button itself', () => {
  const button = {} as HTMLElement;
  secret.toggle();
  secret.onBlur({ relatedTarget: button } as unknown as FocusEvent, button);
  expect(secret.visible.value).toBe(true);
  secret.onBlur({ relatedTarget: null } as unknown as FocusEvent, button);
  expect(secret.visible.value).toBe(false);
});

it('hides when the app goes to the background and stays usable after returning', () => {
  secret.toggle();
  visibility = 'hidden';
  fireVisibility();
  expect(secret.visible.value).toBe(false);
  visibility = 'visible';
  fireVisibility();
  expect(secret.visible.value).toBe(false);
  secret.toggle();
  expect(secret.visible.value).toBe(true);
});

it('removes its visibility listener on unmount so page switches start hidden', () => {
  secret.toggle();
  app.unmount();
  expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
  const created = renderer.createApp({ setup() { secret = useSecretVisibility(); return () => null; } });
  created.mount({});
  app = { unmount: () => created.unmount() };
  expect(secret.visible.value).toBe(false);
});
