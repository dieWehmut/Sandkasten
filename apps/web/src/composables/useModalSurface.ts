import {
  computed,
  inject,
  onScopeDispose,
  provide,
  ref,
  watch,
  type ComputedRef,
  type InjectionKey,
} from 'vue';

interface ModalSurfaceRegistry {
  /** True while at least one child dialog or modal surface is open. */
  active: ComputedRef<boolean>;
  register(id: symbol): () => boolean;
  isTopmost(id: symbol): boolean;
}

const MODAL_SURFACE_REGISTRY: InjectionKey<ModalSurfaceRegistry> = Symbol('modal-surface-registry');

/**
 * Creates the one registry App uses to decide whether shell-wide shortcuts are
 * allowed. Components register from their own open state, so a new dialog is
 * protected without adding another app-level boolean to the keydown handler.
 */
export function provideModalSurfaceRegistry(): ModalSurfaceRegistry {
  const surfaces = ref<symbol[]>([]);
  const active = computed(() => surfaces.value.length > 0);

  const registry: ModalSurfaceRegistry = {
    active,
    register(id) {
      surfaces.value = [...surfaces.value, id];
      let registered = true;
      return () => {
        if (!registered) return false;
        registered = false;
        const wasTopmost = surfaces.value.at(-1) === id;
        surfaces.value = surfaces.value.filter((surface) => surface !== id);
        return wasTopmost;
      };
    },
    isTopmost(id) {
      return surfaces.value.at(-1) === id;
    },
  };
  provide(MODAL_SURFACE_REGISTRY, registry);
  return registry;
}

/**
 * Registers a dialog for as long as `open()` is true and returns a keydown
 * containment helper for the dialog root. The boundary handler is useful when
 * focus temporarily leaves the dialog: the app-wide guard still sees the open
 * registry, while the local handler keeps handled keys from reaching the shell.
 */
export function useModalSurface(open: () => boolean, label: string, manageFocus = false) {
  const registry = inject(MODAL_SURFACE_REGISTRY, null);
  const id = Symbol(label);
  let release: (() => boolean) | undefined;
  let localTopmost = false;
  let opener: HTMLElement | null = null;

  const isTopmost = computed(() => registry ? registry.isTopmost(id) : localTopmost);

  function sync(isOpen: boolean): void {
    if (isOpen && !release) {
      opener = manageFocus && document.activeElement instanceof HTMLElement ? document.activeElement : null;
      localTopmost = true;
      release = registry?.register(id);
    } else if (!isOpen && (release || localTopmost)) {
      const wasTopmost = release?.() ?? localTopmost;
      release = undefined;
      localTopmost = false;
      if (manageFocus && wasTopmost && opener?.isConnected) opener.focus();
    }
  }

  watch(open, sync, { immediate: true, flush: 'sync' });
  onScopeDispose(() => {
    const wasTopmost = release?.() ?? isTopmost.value;
    release = undefined;
    localTopmost = false;
    if (manageFocus && wasTopmost && opener?.isConnected) opener.focus();
  });

  function containKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
  }

  function trapFocus(event: KeyboardEvent, panel: HTMLElement | null): void {
    if (event.key !== 'Tab' || !isTopmost.value) return;
    event.preventDefault();
    if (!panel) return;

    const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]')
      && getComputedStyle(element).display !== 'none'
      && getComputedStyle(element).visibility !== 'hidden');
    if (!focusable.length) {
      panel.focus();
      return;
    }

    const current = focusable.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? (current <= 0 ? focusable.length - 1 : current - 1)
      : (current < 0 || current === focusable.length - 1 ? 0 : current + 1);
    focusable[next].focus({ preventScroll: true });
  }

  function focusInitial(element: HTMLElement | null): void {
    if (isTopmost.value) element?.focus();
  }

  return { containKeydown, trapFocus, focusInitial, isTopmost };
}
