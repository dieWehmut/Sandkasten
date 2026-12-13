<script setup lang="ts">
import { computed, ref } from 'vue';
import { Capacitor } from '@capacitor/core';
import AppIcon from '../components/AppIcon.vue';
import CompanionPanel from '../components/CompanionPanel.vue';
import { usePairingScan } from '../composables/use-pairing-scan';
import { useSecretVisibility } from '../composables/use-secret-visibility';
import type { SavedDevice } from '../composables/use-remote-control';
defineProps<{ devices: SavedDevice[]; busy: boolean; native: boolean }>();
const address = defineModel<string>('address', { required: true });
const token = defineModel<string>('token', { required: true });
const name = defineModel<string>('name', { required: true });
const lanAvailable = Capacitor.isPluginAvailable('LanHttp');
const android = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
defineEmits<{ connect: [device?: SavedDevice]; forget: [device: SavedDevice]; edit: [device: SavedDevice] }>();

const { state: scanState, scannedAddress, remainingSeconds, scan } = usePairingScan(address, token);
const { visible: secretVisible, toggle: toggleSecret, onBlur: onSecretBlur } = useSecretVisibility();
const secretToggle = ref<HTMLButtonElement>();
const scanning = computed(() => scanState.value === 'scanning');
const countdown = computed(() => remainingSeconds.value >= 120 ? `${Math.ceil(remainingSeconds.value / 60)} 分钟` : `${remainingSeconds.value} 秒`);

function selectHost(next: string) {
  token.value = '';
  address.value = next;
}
</script>
<template>
  <h2 v-if="devices.length" class="subheading">已保存的电脑</h2>
  <div v-if="devices.length" class="list-panel device-list">
    <div v-for="device in devices" :key="device.address" class="saved-device">
      <button class="list-row" :disabled="busy" @click="$emit('connect', device)"><span class="icon-disc secondary"><AppIcon name="computer" /></span><span class="row-copy"><strong>{{ device.name }}</strong><small>{{ device.address }}</small></span><AppIcon class="chevron" name="chevron" /></button>
      <div class="output-actions"><button class="text-button remove-device" :disabled="busy" @click="$emit('edit', device)">更新访问令牌</button><button class="text-button remove-device" :disabled="busy" @click="$emit('forget', device)">从本机移除</button></div>
    </div>
  </div>
  <h2 class="subheading">连接电脑</h2>
  <section v-if="android" class="panel scan-panel" aria-label="扫码配对">
    <div class="scan-heading">
      <span class="icon-disc tertiary"><AppIcon name="scan" /></span>
      <div class="row-copy"><h2>扫码配对</h2><small>扫描电脑端「手机配对」二维码，自动填入地址和配对码。</small></div>
    </div>
    <div v-if="scanState === 'ready'" class="scan-status scan-confirm" role="status">
      <p>已填入配对码，请确认电脑地址无误后再连接。</p>
      <strong class="scan-address">{{ scannedAddress }}</strong>
      <p class="scan-countdown">配对码 {{ countdown }}后过期</p>
    </div>
    <p v-else-if="scanState === 'expired'" class="scan-status scan-warning" role="status">配对码已过期，请在电脑上刷新二维码后重新扫码。</p>
    <p v-else-if="scanState === 'cancelled'" class="scan-status" role="status">已取消扫码，可随时重试。</p>
    <p v-else-if="scanState === 'error'" class="scan-status scan-warning" role="status">扫码失败，请重试，或在下方手动输入。</p>
    <button type="button" class="tonal-button full-width" :disabled="scanning || busy" @click="scan">
      <AppIcon name="scan" />{{ scanning ? '正在打开相机…' : scanState === 'idle' ? '扫码配对' : '重新扫码' }}
    </button>
  </section>
  <form class="panel form-panel" @submit.prevent="$emit('connect')">
    <label>电脑 IP 或地址<input v-model="address" :placeholder="lanAvailable ? 'http://10.0.0.8:18082' : 'https://192.168.1.20:8080'" required autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="url" /></label>
    <template v-if="lanAvailable">
      <CompanionPanel discovery :hint="address" :disabled="busy" @select="selectHost" />
      <p class="hint">经子网路由请填电脑的局域网 IP。HTTP 明文传输令牌和代码，仅限可信网络。</p>
    </template>
    <label>电脑名称<input v-model="name" maxlength="64" required autocomplete="off" /></label>
    <div class="secret-field">
      <label for="pairing-secret">访问令牌</label>
      <div class="secret-control">
        <input id="pairing-secret" v-model="token" :type="secretVisible ? 'text' : 'password'" :placeholder="android ? '扫码填入的配对码或电脑端令牌' : '电脑端 SANDKASTEN_API_TOKEN'" autocomplete="off" autocapitalize="off" spellcheck="false" @blur="onSecretBlur($event, secretToggle)" />
        <button
          ref="secretToggle"
          type="button"
          class="secret-toggle"
          :aria-pressed="secretVisible"
          :aria-label="secretVisible ? '隐藏访问令牌' : '显示访问令牌'"
          @pointerdown.prevent
          @click="toggleSecret"
        ><AppIcon :name="secretVisible ? 'eye-off' : 'eye'" /></button>
      </div>
      <p class="hint secret-hint">{{ android ? '扫码后配对码会填在这里；' : '' }}点击眼睛可核对内容，移开焦点自动隐藏。</p>
    </div>
    <button type="submit" class="primary-button full-width" :disabled="busy">{{ busy ? '正在连接…' : '连接并保存' }}</button>
  </form>
  <p class="hint page-note">{{ native ? '访问令牌通过 Android Keystore 加密保存，点击已保存的电脑即可重连。' : '浏览器仅在本次会话保存令牌；安装版支持安全保存。' }}电脑未设置认证时可留空。</p>
  <template v-if="android">
    <h2 class="subheading">应用更新</h2>
    <div class="list-panel"><CompanionPanel /></div>
  </template>
</template>

<style scoped>
.scan-panel {
  display: grid;
  gap: 14px;
}
.scan-heading {
  display: flex;
  align-items: center;
  gap: 14px;
}
.scan-heading small {
  display: block;
  margin-top: 5px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}
.scan-status {
  border-radius: 16px;
  background: var(--raised);
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--muted);
  animation: scan-status-in 180ms ease-out;
}
@keyframes scan-status-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
.scan-confirm {
  border: 1px solid color-mix(in srgb, var(--secondary) 55%, var(--line));
  color: var(--text);
}
.scan-address {
  display: block;
  margin: 6px 0;
  font-family: ui-monospace, "Cascadia Code", monospace;
  font-size: 14px;
  color: var(--secondary);
  overflow-wrap: anywhere;
}
.scan-countdown {
  color: var(--tertiary);
  font-size: 12px;
}
.scan-warning {
  border: 1px solid color-mix(in srgb, var(--primary) 55%, var(--line));
  color: var(--primary);
}
.secret-field {
  margin-bottom: 24px;
}
.secret-field label {
  margin-bottom: 0;
}
.secret-control {
  position: relative;
}
.secret-control input {
  padding-right: 58px;
}
.secret-toggle {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 48px;
  min-height: 48px;
  border-radius: 12px;
  color: var(--muted);
  transition: color 120ms ease-out;
}
.secret-toggle[aria-pressed="true"] {
  color: var(--primary);
}
.secret-toggle:active {
  background: var(--raised);
}
.secret-hint {
  margin-top: 8px;
}
.list-panel :deep(.companion) {
  border-top: 0;
  padding: 10px 18px;
}
@media (max-width: 350px) {
  .scan-heading {
    gap: 10px;
  }
  .scan-heading .icon-disc {
    width: 38px;
    height: 38px;
  }
}
</style>
