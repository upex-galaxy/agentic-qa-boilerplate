import type { MobileOptions } from './core/mobile-fixture.ts';
import type { Devices } from './core/profile.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';
import { parse } from 'yaml';
import { resolveProfile } from './core/profile.ts';

const here = import.meta.dirname;
const devices = parse(readFileSync(join(here, 'project/devices.yaml'), 'utf8')) as Devices;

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
    { name: 'mobile-android', use: { mobileProfile: resolveProfile(devices, 'android-emulator') } },
    { name: 'mobile-ios', use: { mobileProfile: resolveProfile(devices, 'ios-simulator') } },
  ],
});
