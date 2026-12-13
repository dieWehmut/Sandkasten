import { onBeforeUnmount, onMounted, ref } from 'vue'

// Pairing codes and tokens stay masked by default and re-mask when the field
// loses focus or the app moves to the background. Unmounting the page drops
// the state entirely, so returning to it always starts hidden again.
export function useSecretVisibility() {
  const visible = ref(false)
  function hide() { visible.value = false }
  function toggle() { visible.value = !visible.value }
  function onBlur(event: FocusEvent, toggleButton?: HTMLElement | null) {
    // Moving focus onto the eye button itself must not hide the value first.
    if (toggleButton && event.relatedTarget === toggleButton) return
    hide()
  }
  function onVisibilityChange() { if (document.visibilityState !== 'visible') hide() }
  onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange))
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibilityChange))
  return { visible, toggle, hide, onBlur }
}
