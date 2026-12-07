import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, nextTick, ref } from 'vue';
import { afterEach, describe, expect, test } from 'vitest';
import ApiEndpointDialog from '../src/components/ApiEndpointDialog.vue';
import DiscardChangesDialog from '../src/components/DiscardChangesDialog.vue';
import { provideModalSurfaceRegistry } from '../src/composables/useModalSurface';

function translation(key: string): string {
  return key;
}

const Harness = defineComponent({
  components: { ApiEndpointDialog, DiscardChangesDialog },
  setup() {
    provideModalSurfaceRegistry();
    const discardOpen = ref(false);
    const apiOpen = ref(false);
    return { discardOpen, apiOpen };
  },
  template: `
    <button id="opener" @click="discardOpen = true">Close tab</button>
    <DiscardChangesDialog
      :open="discardOpen"
      file="nested.txt"
      :t="translation"
      @cancel="discardOpen = false"
      @discard="discardOpen = false"
    />
    <button v-if="discardOpen" id="configure" @click="apiOpen = true">Configure endpoint</button>
    <ApiEndpointDialog
      :open="apiOpen"
      :t="translation"
      @close="apiOpen = false"
      @save="apiOpen = false"
    />
  `,
  methods: { translation },
});

describe('stacked dialog accessibility', () => {
  afterEach(() => document.body.replaceChildren());

  test('only the topmost dialog owns focus, Tab, and Escape across the close sequence', async () => {
    const wrapper = mount(Harness, { attachTo: document.body });
    const opener = wrapper.get<HTMLButtonElement>('#opener');
    opener.element.focus();
    await opener.trigger('click');
    await flushPromises();

    expect(document.activeElement).toBe(wrapper.get('[data-action="discard-cancel"]').element);
    const configure = wrapper.get<HTMLButtonElement>('#configure');
    configure.element.focus();
    await configure.trigger('click');
    await flushPromises();
    const input = wrapper.get<HTMLInputElement>('[data-testid="api-endpoint-input"]');
    expect(document.activeElement).toBe(input.element);

    await input.trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(wrapper.get('[data-action="api-endpoint-cancel"]').element);
    input.element.focus();
    await input.trigger('keydown', { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(wrapper.get('[data-action="api-endpoint-save"]').element);
    await wrapper.get('[data-action="api-endpoint-save"]').trigger('keydown', { key: 'Tab' });
    expect(document.activeElement).toBe(input.element);

    await input.trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('[data-testid="api-endpoint-dialog"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(wrapper.get('#configure').element);

    await wrapper.get('[data-testid="discard-dialog"]').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(false);
    expect(document.activeElement).toBe(opener.element);
    wrapper.unmount();
  });

  test('a covered dialog cannot restore focus or close on a bubbled child event', async () => {
    const wrapper = mount(Harness, { attachTo: document.body });
    await wrapper.get('#opener').trigger('click');
    await flushPromises();
    const configure = wrapper.get<HTMLButtonElement>('#configure');
    configure.element.focus();
    await configure.trigger('click');
    await flushPromises();
    const input = wrapper.get('[data-testid="api-endpoint-input"]');

    await nextTick();
    await input.trigger('keydown', { key: 'Tab' });
    expect(wrapper.find('[data-action="discard-cancel"]').element).not.toBe(document.activeElement);
    input.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();

    expect(wrapper.find('[data-testid="discard-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(wrapper.get('#configure').element);
    wrapper.unmount();
  });
});
