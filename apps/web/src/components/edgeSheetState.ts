const returnFocusByPanel = new WeakMap<HTMLElement, HTMLElement | null>();
let latestReturnFocus: HTMLElement | null = null;

/**
 * A compact sheet can replace another sheet without first closing through the
 * normal path. In that hand-off, the focused control belongs to the sheet that
 * is about to be removed, so carry the previous sheet's original opener forward.
 * Vue can remove the old sheet before activating the replacement, which briefly
 * leaves focus on the body; latestReturnFocus bridges that same render pass.
 */
export function retainSheetReturnFocus(
  panel: HTMLElement,
  focused: HTMLElement | null,
): HTMLElement | null {
  const focusedPanel = focused?.closest<HTMLElement>('[data-testid="edge-sheet-panel"]') ?? null;
  const nestedReturnFocus = focusedPanel ? returnFocusByPanel.get(focusedPanel) : undefined;
  const externalTarget = focused && focused !== document.body && focused.isConnected ? focused : null;
  const target = nestedReturnFocus !== undefined
    ? nestedReturnFocus
    : externalTarget ?? (latestReturnFocus?.isConnected ? latestReturnFocus : null);
  returnFocusByPanel.set(panel, target);
  latestReturnFocus = target;
  return target;
}

export function releaseSheetReturnFocus(panel: HTMLElement): void {
  returnFocusByPanel.delete(panel);
  // Wait until the whole render pass settles: the replacement sheet may mount
  // after the old sheet deactivates and still need the original opener.
  queueMicrotask(() => {
    if (!document.querySelector('[data-testid="edge-sheet-panel"]')) latestReturnFocus = null;
  });
}

let bodyLockCount = 0;
let bodyOverflowBeforeLock = '';

export function lockBodyScroll(): void {
  if (typeof document === 'undefined') return;
  if (bodyLockCount === 0) bodyOverflowBeforeLock = document.body.style.overflow;
  bodyLockCount += 1;
  document.body.style.overflow = 'hidden';
}

export function unlockBodyScroll(): void {
  if (typeof document === 'undefined' || bodyLockCount === 0) return;
  bodyLockCount -= 1;
  if (bodyLockCount === 0) document.body.style.overflow = bodyOverflowBeforeLock;
}
