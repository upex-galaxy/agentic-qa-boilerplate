import type { DeviceProfile, MobileDriver, RemoteFactory, SessionOptions } from './types.ts';
import { buildCapabilities } from './capabilities.ts';
import { SESSION_REQUEST_TIMEOUT } from './timeouts.ts';

export interface SessionConfig {
  profile: DeviceProfile
  /** Appium server address; defaults to a local server. */
  appiumUrl?: string
  remote?: RemoteFactory
}

export function sessionOptions(config: SessionConfig): SessionOptions {
  const url = new URL(config.appiumUrl ?? 'http://127.0.0.1:4723');
  return {
    hostname: url.hostname,
    port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
    path: url.pathname === '' ? '/' : url.pathname,
    logLevel: 'error',
    capabilities: buildCapabilities(config.profile),
    connectionRetryCount: 1,
    connectionRetryTimeout: SESSION_REQUEST_TIMEOUT[config.profile.platform],
  };
}

/**
 * Loads WebdriverIO only when a session starts, from the nested manifest, so a
 * project that did not install it pays nothing and the root type check stays green.
 */
export const defaultRemote: RemoteFactory = async (options) => {
  const specifier = 'webdriverio';
  const wdio = await import(specifier) as { remote: RemoteFactory };
  return wdio.remote(options);
};

let override: RemoteFactory | undefined;

/** Swap the engine for a fake (mock runs) or another client; pass undefined to restore WebdriverIO. */
export function overrideRemote(factory: RemoteFactory | undefined): void {
  override = factory;
}

export async function startSession(config: SessionConfig): Promise<MobileDriver> {
  const remote = config.remote ?? override ?? defaultRemote;
  return remote(sessionOptions(config));
}

/** Always closes the session: after success, failure, timeout and cancellation. */
export async function withSession<T>(config: SessionConfig, run: (driver: MobileDriver) => Promise<T>): Promise<T> {
  const driver = await startSession(config);
  try {
    return await run(driver);
  }
  finally {
    try { await driver.deleteSession(); }
    catch { /* the session is already gone: nothing left to close */ }
  }
}

export async function closeSession(driver: MobileDriver): Promise<void> {
  try { await driver.deleteSession(); }
  catch { /* already closed */ }
}
