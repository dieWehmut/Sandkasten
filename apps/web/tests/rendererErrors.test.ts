import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRendererErrorSink } from '../src/rendererErrors';

describe('renderer error sink', () => {
  afterEach(() => vi.restoreAllMocks());

  it('records console errors, runtime errors and rejected promises for E2E assertions', () => {
    const originalError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dispose = installRendererErrorSink(window);
    expect(window.__sandkastenErrors).toEqual([]);

    console.error('failed to render', 42);
    window.dispatchEvent(new ErrorEvent('error', { message: 'uncaught failure' }));
    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', {
      promise: Promise.resolve(),
      reason: new Error('rejected failure'),
    }));

    expect(window.__sandkastenErrors).toEqual([
      'console: failed to render 42',
      'pageerror: uncaught failure',
      'unhandledrejection: Error: rejected failure',
    ]);
    expect(originalError).toHaveBeenCalledWith('failed to render', 42);

    dispose();
    expect(window.__sandkastenErrors).toBeUndefined();
  });

  it('replaces a stale sink when the renderer entrypoint is evaluated again', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = installRendererErrorSink(window);
    const second = installRendererErrorSink(window);
    console.error('current failure');

    expect(window.__sandkastenErrors).toEqual(['console: current failure']);
    second();
    first();
  });
});
