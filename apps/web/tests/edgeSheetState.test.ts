import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

async function loadState(): Promise<typeof import('../src/components/edgeSheetState')> {
  vi.resetModules();
  return import('../src/components/edgeSheetState');
}

describe('edge sheet body scroll state', () => {
  beforeEach(() => {
    document.body.style.overflow = '';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.style.overflow = '';
  });

  test('keeps the body locked until every nested lock is released', async () => {
    const { lockBodyScroll, unlockBodyScroll } = await loadState();
    document.body.style.overflow = 'auto';

    lockBodyScroll();
    lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('auto');
  });

  test('ignores an unmatched unlock without affecting the next lock cycle', async () => {
    const { lockBodyScroll, unlockBodyScroll } = await loadState();
    document.body.style.overflow = 'clip';

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('clip');

    lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('clip');
  });

  test('restores the original inline overflow after nested locks and an extra unlock', async () => {
    const { lockBodyScroll, unlockBodyScroll } = await loadState();
    document.body.style.overflow = 'scroll';

    lockBodyScroll();
    document.body.style.overflow = 'auto';
    lockBodyScroll();
    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('scroll');

    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('scroll');
  });

  test('guards both operations without a DOM and leaves the next browser lock balanced', async () => {
    const { lockBodyScroll, unlockBodyScroll } = await loadState();
    const browserDocument = document;
    vi.stubGlobal('document', undefined);
    expect(document).toBeUndefined();

    expect(() => {
      lockBodyScroll();
      unlockBodyScroll();
    }).not.toThrow();
    expect(browserDocument.body.style.overflow).toBe('');

    vi.stubGlobal('document', browserDocument);
    browserDocument.body.style.overflow = 'scroll';
    lockBodyScroll();
    expect(document.body.style.overflow).toBe('hidden');
    unlockBodyScroll();
    expect(document.body.style.overflow).toBe('scroll');
  });
});
