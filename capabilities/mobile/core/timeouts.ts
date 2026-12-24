const MINUTE = 60_000;

export const APPIUM_READY_TIMEOUT = 2 * MINUTE;
export const SIMULATOR_STARTUP_TIMEOUT = 10 * MINUTE;
export const WDA_LAUNCH_TIMEOUT = 10 * MINUTE;
export const SESSION_REQUEST_TIMEOUT = { android: 5 * MINUTE, ios: 20 * MINUTE } as const;
export const MOBILE_FIXTURE_TIMEOUT = 22 * MINUTE;
