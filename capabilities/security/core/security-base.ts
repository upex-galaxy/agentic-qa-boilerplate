import type { Target } from './guard.ts';
import type { HttpProbe } from './http-probe.ts';

export interface Surface {
  publicPaths: readonly string[]
  protectedPaths: readonly string[]
}

export function surfaceOf(target: Target): Surface {
  return { publicPaths: target.public_paths ?? ['/'], protectedPaths: target.protected_paths ?? [] };
}

/** Base of every `project/checks/*.security.ts` component: the probe and the paths the target declares. */
export abstract class SecurityBase {
  constructor(protected readonly probe: HttpProbe, protected readonly surface: Surface) {}
}

export type SecurityComponent = new (probe: HttpProbe, surface: Surface) => SecurityBase;
