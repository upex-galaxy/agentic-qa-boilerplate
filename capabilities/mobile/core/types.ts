/**
 * @fileoverview The only place that names the engine's shapes. Screens and
 * tests see `MobileDriver`, never a WebdriverIO type, so the engine can change
 * without rewriting every Screen.
 */

export type Platform = 'android' | 'ios';

export interface DeviceProfile {
  platform: Platform
  deviceName: string
  platformVersion?: string
  /** Absolute or relative path to the build under test (.apk or simulator .app). */
  app?: string
  /** Installed app id; used when no `app` path is given. */
  appId?: string
  udid?: string
}

export interface MobileElement {
  click: () => Promise<void>
  setValue: (value: string) => Promise<void>
  getText: () => Promise<string>
  isDisplayed: () => Promise<boolean>
}

export interface MobileDriver {
  $: (selector: string) => Promise<MobileElement> | MobileElement
  takeScreenshot: () => Promise<string>
  deleteSession: () => Promise<void>
}

export type Capabilities = Record<string, string | number | boolean>;

export interface SessionOptions {
  hostname: string
  port: number
  path: string
  logLevel: 'silent' | 'error'
  capabilities: Capabilities
  connectionRetryCount: number
  connectionRetryTimeout: number
}

export type RemoteFactory = (options: SessionOptions) => Promise<MobileDriver>;
