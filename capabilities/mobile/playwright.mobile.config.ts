import type { MobileOptions } from './core/mobile-fixture.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { parse } from 'yaml';

const here = import.meta.dirname;
const devices = parse(readFileSync(join(here, 'project/devices.yaml'), 'utf8')) as Record<string, { platform: 'android' | 'ios', deviceName: string, platformVersion?: string }>;
const app = process.env.MOBILE_APP;

function profile(name: string) {
  return { ...devices[name], ...(app ? { app } : {}) };
}

/** Mobile runs write to their own folder: web and mobile in one checkout must not overwrite each other. */
export default defineConfig<MobileOptions>({
  testDir: join(here, 'project/e2e'),
  testMatch: /.*\.test\.ts/,
  workers: 1,
  retries: 0,
  timeout: 180000,
  outputDir: join(process.env.MOBILE_RUN_DIR ?? 'reports/mobile', 'test-results'),
  reporter: [['list'], [join(here, 'core/contract-reporter.ts'), { outputDir: process.env.MOBILE_RUN_DIR ?? 'reports/mobile' }]],
  projects: [
    { name: 'mobile-android', use: { mobileProfile: profile('android-emulator') } },
    { name: 'mobile-ios', use: { mobileProfile: profile('ios-simulator') } },
  ],
});
