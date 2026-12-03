<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Translator } from "../i18n/locale";
import { createTranslator } from "../i18n/locale";
import { LOCAL_API_BASE_URL, normalizeApiBaseUrl } from "../services/apiEndpoint";
import { useModalSurface } from "../composables/useModalSurface";

// A small modal for the runtime API endpoint. The value is stored per browser
// profile by the caller; this component only owns the draft, validation, and
// the open/close cycle.
const props = withDefaults(defineProps<{
  open: boolean;
  value?: string;
  desktop?: boolean;
  t?: Translator;
}>(), { value: "", desktop: false });

const emit = defineEmits<{
  save: [value: string];
  close: [];
}>();
const { containKeydown } = useModalSurface(() => props.open, "api-endpoint");

const englishTranslator = createTranslator("en");
const translate = computed(() => props.t ?? englishTranslator);
const draft = ref(props.value);
const validationError = ref("");
const input = ref<HTMLInputElement | null>(null);
const dialog = ref<HTMLElement | null>(null);
let returnFocus: HTMLElement | null = null;
let wasOpen = false;

const defaultHint = computed(() => (props.desktop
  ? translate.value("apiEndpoint.hint.local").replace("{url}", LOCAL_API_BASE_URL)
  : translate.value("apiEndpoint.hint.static")));

function resetDraft(): void {
  draft.value = props.value;
  validationError.value = "";
}

watch(() => props.open, (open) => {
  if (open) {
    if (!wasOpen) {
      const active = document.activeElement;
      returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
    }
    resetDraft();
    void nextTick(() => input.value?.focus());
  } else if (wasOpen) {
    const target = returnFocus;
    returnFocus = null;
    void nextTick(() => {
      if (target?.isConnected) target.focus();
    });
  }
  wasOpen = open;
}, { immediate: true });

function focusables(): HTMLElement[] {
  if (!dialog.value) return [];
  return Array.from(dialog.value.querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter((element) => !element.hasAttribute('hidden'));
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return;
  containKeydown(event);
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
    return;
  }
  if (event.key !== "Tab") return;

  const items = focusables();
  if (!items.length) {
    event.preventDefault();
    dialog.value?.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !dialog.value?.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !dialog.value?.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

onMounted(() => document.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  if (wasOpen && returnFocus?.isConnected) returnFocus.focus();
});

function submit(): void {
  try {
    const normalized = normalizeApiBaseUrl(draft.value);
    validationError.value = "";
    emit("save", normalized);
  } catch (error) {
    // The validator reports machine-readable reasons; the interface shows one
    // localized sentence so the dialog does not leak transport wording.
    void error;
    validationError.value = translate.value("apiEndpoint.invalid");
  }
}
</script>

<template>
  <div v-if="open" class="api-endpoint-layer" data-testid="api-endpoint-layer">
    <button
      type="button"
      class="api-endpoint-backdrop"
      tabindex="-1"
      :aria-label="translate('apiEndpoint.cancel')"
      @click="emit('close')"
    />
    <section
      ref="dialog"
      class="api-endpoint"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-endpoint-title"
      tabindex="-1"
      data-testid="api-endpoint-dialog"
    >
      <h2 id="api-endpoint-title">{{ translate('apiEndpoint.title') }}</h2>
      <p class="api-endpoint__hint" data-testid="api-endpoint-hint">{{ defaultHint }}</p>
      <form data-testid="api-endpoint-form" @submit.prevent="submit">
        <label class="api-endpoint__field">
          <span>{{ translate('apiEndpoint.label') }}</span>
          <input
            ref="input"
            v-model="draft"
            type="text"
            name="apiBaseUrl"
            inputmode="url"
            autocomplete="off"
            spellcheck="false"
            :placeholder="translate('apiEndpoint.placeholder')"
            data-testid="api-endpoint-input"
          >
        </label>
        <p v-if="validationError" class="api-endpoint__error" role="alert" data-testid="api-endpoint-error">
          {{ validationError }}
        </p>
        <div class="api-endpoint__actions">
          <button type="button" data-action="api-endpoint-cancel" @click="emit('close')">
            {{ translate('apiEndpoint.cancel') }}
          </button>
          <button type="submit" data-action="api-endpoint-save" class="api-endpoint__save">
            {{ translate('apiEndpoint.save') }}
          </button>
        </div>
      </form>
    </section>
  </div>
</template>
