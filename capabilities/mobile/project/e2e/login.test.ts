import { expect, test } from '../../core/mobile-fixture.ts';
import { LoginScreen } from '../screens/login.screen.ts';

type SeedPayload = Parameters<typeof import('@ApiFixture').ApiFixture.prototype.example.createResourceSuccessfully>[0];

// Needs a running Appium server, a device and a build: it is NOT RUN (skipped) without MOBILE_APP.
test.describe('mobile login and check-in', () => {
  test.skip(() => (process.env.MOBILE_APP ?? '') === '', 'MOBILE_APP is not set: no build to test');

  test('PROJ-301: a user created over the API logs in on the phone', async ({ api, mobile, mobileProfile }) => {
    const email = `mobile-auto-${Date.now().toString(16)}@example.com`;
    const password = process.env.MOBILE_TEST_PASSWORD ?? '';
    expect(password, 'MOBILE_TEST_PASSWORD must be set').not.toBe('');
    const [response] = await api.example.createResourceSuccessfully({ email, password } as SeedPayload);
    expect(response.status()).toBe(201);

    const screen = new LoginScreen({ driver: mobile.driver, platform: mobile.platform });
    await screen.loginSuccessfully({ email, password });
    expect(mobileProfile.platform).toBe(mobile.platform);
  });
});
