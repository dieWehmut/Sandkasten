import { computed, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';
import { effectiveApiBaseUrl } from '../services/apiEndpoint';

export interface ApiRuntimeModeOptions {
  /** A user override loaded from browser storage. */
  configured?: MaybeRefOrGetter<string | undefined>;
  /** The public deployment value loaded from config.js. */
  bundled?: MaybeRefOrGetter<string | undefined>;
  /** Electron supplies a local API when neither explicit endpoint is set. */
  desktop?: MaybeRefOrGetter<boolean>;
}

export interface ApiRuntimeMode {
  /** The validated absolute endpoint, or an empty string in editor-only mode. */
  apiBaseUrl: ComputedRef<string>;
  hasBackend: ComputedRef<boolean>;
  offline: ComputedRef<boolean>;
}

/**
 * Resolves whether the WebUI should start the remote runner. A standalone
 * browser page without a configured endpoint remains an editor-only surface;
 * desktop continues to use its local API and any explicit endpoint keeps the
 * API runner enabled.
 */
export function useApiRuntimeMode(options: ApiRuntimeModeOptions = {}): ApiRuntimeMode {
  const apiBaseUrl = computed(() => effectiveApiBaseUrl({
    configured: toValue(options.configured),
    bundled: toValue(options.bundled),
    desktop: toValue(options.desktop ?? false),
  }));
  const offline = computed(() => apiBaseUrl.value === '');
  return {
    apiBaseUrl,
    hasBackend: computed(() => !offline.value),
    offline,
  };
}
