import type { DeviceProfile, MobileDriver, Platform } from './types.ts';
import { test as base } from '@TestFixture';
import { closeSession, startSession } from './session.ts';
import { MOBILE_FIXTURE_TIMEOUT } from './timeouts.ts';

export interface MobileFixture {
  driver: MobileDriver
  platform: Platform
}

export interface MobileOptions {
  mobileProfile: DeviceProfile
  appiumUrl: string
}

/** `{ api, mobile }` in one test: the API creates data, the phone checks it. */
export const test = base.extend<{ mobile: MobileFixture } & MobileOptions>({
  mobileProfile: [{ platform: 'android', deviceName: 'Pixel_7_API_35' }, { option: true }],
  appiumUrl: ['http://127.0.0.1:4723', { option: true }],

  mobile: [async ({ mobileProfile, appiumUrl }, use) => {
    const driver = await startSession({ profile: mobileProfile, appiumUrl });
    try {
      await use({ driver, platform: mobileProfile.platform });
    }
    finally {
      await closeSession(driver);
    }
  }, { timeout: MOBILE_FIXTURE_TIMEOUT }],
});

export { expect } from '@playwright/test';
