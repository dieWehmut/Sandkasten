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
  register(label: string): () => void;
}

const MODAL_SURFACE_REGISTRY: InjectionKey<ModalSurfaceRegistry> = Symbol('modal-surface-registry');

/**
 * Creates the one registry App uses to decide whether shell-wide shortcuts are
 * allowed. Components register from their own open state, so a new dialog is
 * protected without adding another app-level boolean to the keydown handler.
 */
export function provideModalSurfaceRegistry(): ModalSurfaceRegistry {
  const openCount = ref(0);
  const labels = new Map<symbol, string>();
  const active = computed(() => openCount.value > 0);

  const registry: ModalSurfaceRegistry = {
    active,
    register(label) {
      const id = Symbol(label);
      labels.set(id, label);
      openCount.value = labels.size;
      let registered = true;
      return () => {
        if (!registered) return;
        registered = false;
        labels.delete(id);
        openCount.value = labels.size;
      };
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
export function useModalSurface(open: () => boolean, label: string) {
  const registry = inject(MODAL_SURFACE_REGISTRY, null);
  let release: (() => void) | undefined;

  function sync(isOpen: boolean): void {
    if (isOpen && !release) {
      release = registry?.register(label);
    } else if (!isOpen && release) {
      release();
      release = undefined;
    }
  }

  watch(open, sync, { immediate: true, flush: 'sync' });
  onScopeDispose(() => {
    release?.();
    release = undefined;
  });

  function containKeydown(event: KeyboardEvent): void {
    event.stopPropagation();
  }

  function trapFocus(event: KeyboardEvent, panel: HTMLElement | null): void {
    if (event.key !== 'Tab') return;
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
    focusable[next].focus();
  }

  return { containKeydown, trapFocus };
}
