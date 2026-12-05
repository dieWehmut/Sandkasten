declare global {
  interface Window {
    __sandkastenErrors?: string[];
  }
}

interface RendererErrorSink {
  __sandkastenErrors?: string[];
}

export function installRendererErrorSink(target: Window & typeof globalThis): () => void {
  const errorTarget = target as Window & typeof globalThis & RendererErrorSink;
  const errors: string[] = [];
  errorTarget.__sandkastenErrors = errors;

  const record = (message: string) => {
    errors.push(message);
  };
  const originalConsoleError = target.console.error;
  target.console.error = (...data: unknown[]) => {
    record(`console: ${data.map(String).join(' ')}`);
    originalConsoleError.apply(target.console, data);
  };
  const onError = (event: ErrorEvent) => {
    record(`pageerror: ${event.message}`);
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    record(`unhandledrejection: ${String(event.reason)}`);
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onUnhandledRejection);
  return () => {
    target.console.error = originalConsoleError;
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onUnhandledRejection);
    delete errorTarget.__sandkastenErrors;
  };
}
