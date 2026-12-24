import type { DeviceProfile } from './types.ts';

export type Devices = Record<string, DeviceProfile>;

function set(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

export function resolveProfile(devices: Devices, name: string, env: Record<string, string | undefined> = process.env): DeviceProfile {
  const base = devices[name];
  if (base === undefined) { throw new Error(`device profile "${name}" is not in devices.yaml`); }
  return {
    ...base,
    ...(set(env.MOBILE_PLATFORM_VERSION) ? { platformVersion: env.MOBILE_PLATFORM_VERSION } : {}),
    ...(set(env.MOBILE_UDID) ? { udid: env.MOBILE_UDID } : {}),
    ...(set(env.MOBILE_APP) ? { app: env.MOBILE_APP } : {}),
  };
}
