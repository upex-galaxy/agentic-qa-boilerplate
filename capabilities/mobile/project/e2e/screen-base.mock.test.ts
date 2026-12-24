import type { MobileElement } from '../../core/types.ts';
import { expect, test } from '../../core/mobile-fixture.ts';
import { ScreenBase } from '../../core/screen-base.ts';
import { overrideRemote } from '../../core/session.ts';

// Runs without a device: a fake driver proves that retrying assertions wait for a screen that is still loading.
let shown = false;
const element: MobileElement = { click: async () => {}, setValue: async () => {}, getText: async () => 'Welcome', isDisplayed: async () => shown };

test.beforeAll(() => overrideRemote(async () => ({ $: () => element, takeScreenshot: async () => '', deleteSession: async () => {} })));
test.afterAll(() => overrideRemote(undefined));

test('expectVisible and expectText retry until the screen settles', async ({ mobile }) => {
  shown = false;
  setTimeout(() => { shown = true; }, 600);
  const screen = new ScreenBase({ driver: mobile.driver, platform: mobile.platform });
  await screen.expectVisible('home-header');
  await screen.expectText('home-header', 'Welcome');
});

test('expectVisible fails with the id when the element never shows', async ({ mobile }) => {
  shown = false;
  const screen = new ScreenBase({ driver: mobile.driver, platform: mobile.platform });
  await expect(screen.expectVisible('missing-id', 300)).rejects.toThrow('missing-id');
});

test.describe('a cold session', () => {
  test.describe.configure({ timeout: 1000 });
  test.beforeAll(() => overrideRemote(async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    return { $: () => element, takeScreenshot: async () => '', deleteSession: async () => {} };
  }));

  test('does not spend the time of the test', async ({ mobile }) => {
    expect(mobile.platform).toBeDefined();
  });
});
