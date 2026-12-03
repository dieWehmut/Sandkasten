import { ref } from 'vue';
import { describe, expect, test } from 'vitest';
import { LOCAL_API_BASE_URL } from '../src/services/apiEndpoint';
import { useApiRuntimeMode } from '../src/composables/useApiRuntimeMode';

describe('useApiRuntimeMode', () => {
  test('keeps an unconfigured browser in editor-only mode', () => {
    const mode = useApiRuntimeMode({ configured: '', bundled: '', desktop: false });
    expect(mode.apiBaseUrl.value).toBe('');
    expect(mode.hasBackend.value).toBe(false);
    expect(mode.offline.value).toBe(true);
  });

  test('tracks explicit and bundled endpoints', () => {
    const configured = ref('');
    const bundled = ref('');
    const mode = useApiRuntimeMode({ configured, bundled, desktop: false });

    configured.value = 'https://user.example.com';
    expect(mode.apiBaseUrl.value).toBe('https://user.example.com');
    expect(mode.hasBackend.value).toBe(true);
    expect(mode.offline.value).toBe(false);

    configured.value = '';
    bundled.value = 'https://deployment.example.com/api';
    expect(mode.apiBaseUrl.value).toBe('https://deployment.example.com/api');
    expect(mode.hasBackend.value).toBe(true);
  });

  test('keeps the desktop local API available without a bundled endpoint', () => {
    const mode = useApiRuntimeMode({ desktop: true });
    expect(mode.apiBaseUrl.value).toBe(LOCAL_API_BASE_URL);
    expect(mode.hasBackend.value).toBe(true);
    expect(mode.offline.value).toBe(false);
  });
});
