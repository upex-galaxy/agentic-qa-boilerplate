import type { TestContextOptions } from '@TestContext';
import type { MobileDriver, MobileElement, Platform } from './types.ts';
import { expect } from '@playwright/test';
import { TestContext } from '@TestContext';

export interface ScreenOptions extends TestContextOptions {
  driver: MobileDriver
  platform: Platform
}

const DEFAULT_TIMEOUT = 10000;

/**
 * L2 for a phone. A locator is one kebab-case id, the same id as the web
 * `data-testid`: the `resource-id` on Android, the accessibility id on iOS. Assertions retry with `expect.poll()` / `toPass()`, so
 * a screen that is still animating never fails a test by itself.
 */
export class ScreenBase extends TestContext {
  protected readonly driver: MobileDriver;

  readonly platform: Platform;

  constructor(options: ScreenOptions) {
    super(options);
    this.driver = options.driver;
    this.platform = options.platform;
  }

  /** The value for this platform when the two apps really differ. */
  byPlatform<T>(values: Record<Platform, T>): T {
    return values[this.platform];
  }

  /** For a native Android view whose only handle is `contentDescription`; pass the result where an id goes. */
  byAccessibilityId(id: string): string {
    return `~${id}`;
  }

  protected selector(id: string): string {
    if (id.startsWith('~')) { return id; }
    return this.platform === 'android'
      ? `android=new UiSelector().resourceId(${JSON.stringify(id)})`
      : this.byAccessibilityId(id);
  }

  protected async element(id: string): Promise<MobileElement> {
    return this.driver.$(this.selector(id));
  }

  async tap(id: string): Promise<void> {
    await this.expectVisible(id);
    await (await this.element(id)).click();
  }

  async fill(id: string, value: string): Promise<void> {
    await this.expectVisible(id);
    await (await this.element(id)).setValue(value);
  }

  /** Same as `fill`, but the value never appears in a message or an error from this layer. */
  async fillSecret(id: string, value: string): Promise<void> {
    await this.expectVisible(id);
    await (await this.element(id)).setValue(value);
  }

  async text(id: string): Promise<string> {
    await this.expectVisible(id);
    return (await this.element(id)).getText();
  }

  async expectVisible(id: string, timeout = DEFAULT_TIMEOUT): Promise<void> {
    await expect.poll(async () => {
      try { return await (await this.element(id)).isDisplayed(); }
      catch { return false; }
    }, { message: `"${id}" should be visible`, timeout }).toBe(true);
  }

  async expectText(id: string, expected: string | RegExp, timeout = DEFAULT_TIMEOUT): Promise<void> {
    await expect(async () => {
      const actual = await (await this.element(id)).getText();
      if (typeof expected === 'string') { expect(actual).toBe(expected); }
      else { expect(actual).toMatch(expected); }
    }, `"${id}" text`).toPass({ timeout });
  }
}
