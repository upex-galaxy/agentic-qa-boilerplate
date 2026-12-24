import type { CheckResult } from './http-checks.ts';

export interface AtcMeta {
  id: string
  /** An active ATC may change data; it runs only when the guard allowed `--active`. */
  active: boolean
}

type AtcMethod = () => Promise<CheckResult>;
const REGISTRY = new WeakMap<object, AtcMeta>();

/** Same shape as the `@atc` of `@utils/decorators`, which only works inside a running Playwright test. */
export function atc(id: string, options: { active?: boolean } = {}) {
  return function <This>(method: (this: This) => Promise<CheckResult>, _context: ClassMethodDecoratorContext<This>): void {
    REGISTRY.set(method, { id, active: options.active === true });
  };
}

export interface BoundAtc extends AtcMeta {
  name: string
  run: AtcMethod
}

export function atcsOf(instance: object): BoundAtc[] {
  const out: BoundAtc[] = [];
  for (let proto: object | null = Object.getPrototypeOf(instance) as object | null; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const value: unknown = Object.getOwnPropertyDescriptor(proto, name)?.value;
      if (typeof value !== 'function') { continue; }
      const meta = REGISTRY.get(value);
      if (meta !== undefined && !out.some(a => a.name === name)) { out.push({ ...meta, name, run: (value as AtcMethod).bind(instance) }); }
    }
  }
  return out;
}
