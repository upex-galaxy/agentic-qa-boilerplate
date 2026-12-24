import { expect, test } from '../../core/mobile-fixture.ts';
import { exampleLoginSkipReason } from '../example-login.ts';
import { LoginScreen } from '../screens/login.screen.ts';

type SeedPayload = Parameters<typeof import('@ApiFixture').ApiFixture.prototype.example.createResourceSuccessfully>[0];

// The shipped example: NOT RUN (skipped) unless MOBILE_RUN_EXAMPLE_LOGIN=true and MOBILE_APP names a build.
test.describe('mobile login and check-in', () => {
  const reason = exampleLoginSkipReason();
  test.skip(reason !== undefined, reason);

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
