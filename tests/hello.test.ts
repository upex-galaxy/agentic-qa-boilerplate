import { expect, test } from '@playwright/test';

test('hello: Chromium opens a public page with no login', async ({ page }) => {
  await page.goto('https://playwright.dev/');

  await expect(page).toHaveTitle(/Playwright/);
});
