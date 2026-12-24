import type { Capabilities, DeviceProfile } from './types.ts';
import { SIMULATOR_STARTUP_TIMEOUT, WDA_LAUNCH_TIMEOUT } from './timeouts.ts';

/** W3C capabilities for one device profile: UiAutomator2 on Android, XCUITest on iOS. */
export function buildCapabilities(profile: DeviceProfile): Capabilities {
  const caps: Capabilities = {
    'platformName': profile.platform === 'android' ? 'Android' : 'iOS',
    'appium:automationName': profile.platform === 'android' ? 'UiAutomator2' : 'XCUITest',
    'appium:deviceName': profile.deviceName,
    'appium:newCommandTimeout': 120,
    'appium:noReset': false,
  };
  if (profile.platformVersion !== undefined) { caps['appium:platformVersion'] = profile.platformVersion; }
  if (profile.udid !== undefined) { caps['appium:udid'] = profile.udid; }
  if (profile.app !== undefined) { caps['appium:app'] = profile.app; }
  else if (profile.appId !== undefined) {
    caps[profile.platform === 'android' ? 'appium:appPackage' : 'appium:bundleId'] = profile.appId;
  }
  if (profile.platform === 'android') { caps['appium:autoGrantPermissions'] = true; }
  else {
    caps['appium:wdaLaunchTimeout'] = WDA_LAUNCH_TIMEOUT;
    caps['appium:wdaConnectionTimeout'] = WDA_LAUNCH_TIMEOUT;
    caps['appium:simulatorStartupTimeout'] = SIMULATOR_STARTUP_TIMEOUT;
  }
  return caps;
}
