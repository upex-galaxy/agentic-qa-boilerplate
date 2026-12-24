import type { DeviceProfile } from './types.ts';

export interface SimctlList {
  devices: Record<string, { name: string, udid: string, isAvailable?: boolean }[]>
}

function runtimeVersion(runtime: string): string | undefined {
  return /iOS-(\d+(?:-\d+)*)$/.exec(runtime)?.[1].replaceAll('-', '.');
}

export function pickSimulator(list: SimctlList, profile: DeviceProfile): { udid: string, version: string } {
  const phones = Object.entries(list.devices).flatMap(([runtime, devices]) => {
    const version = runtimeVersion(runtime);
    return version === undefined ? [] : devices.filter(d => d.isAvailable !== false).map(d => ({ name: d.name, udid: d.udid, version }));
  });
  const wanted = profile.platformVersion;
  const match = phones
    .filter(d => profile.udid === undefined ? d.name === profile.deviceName && (wanted === undefined || d.version === wanted) : d.udid === profile.udid)
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))[0];
  if (match === undefined) {
    const asked = profile.udid ?? `${profile.deviceName}${wanted === undefined ? '' : ` (iOS ${wanted})`}`;
    const available = phones.map(d => `${d.name} (iOS ${d.version})`).join(', ') || 'none';
    throw new Error(`no available simulator matches ${asked}; available: ${available}`);
  }
  return { udid: match.udid, version: match.version };
}
