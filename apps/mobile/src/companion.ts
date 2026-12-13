import { registerPlugin } from '@capacitor/core'

export interface DiscoveredHost { name: string; address: string; network: string }
export interface PairingScan { address: string; code: string; expiresAt: number }

// One shared registration keeps the discovery panel and the pairing form on
// the same "Companion" proxy instead of registering the plugin twice.
export const companion = registerPlugin<{
  find(options: { hint: string }): Promise<{ devices: DiscoveredHost[] }>
  checkUpdate(): Promise<void>
  scanPairing(): Promise<PairingScan>
}>('Companion')
