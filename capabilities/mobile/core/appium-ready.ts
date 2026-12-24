export interface WaitOptions {
  timeoutMs: number
  intervalMs?: number
}

async function isReady(status: string): Promise<boolean> {
  try {
    const response = await fetch(status, { signal: AbortSignal.timeout(5000) });
    const body = await response.json() as { value?: { ready?: boolean } };
    return response.ok && body.value?.ready === true;
  }
  catch { return false; }
}

export async function waitForAppium(url: string, options: WaitOptions): Promise<number> {
  const started = Date.now();
  const status = `${url.replace(/\/+$/, '')}/status`;
  while (!await isReady(status)) {
    if (Date.now() - started >= options.timeoutMs) { throw new Error(`Appium did not answer at ${status} within ${options.timeoutMs} ms`); }
    await Bun.sleep(options.intervalMs ?? 1000);
  }
  return Date.now() - started;
}
