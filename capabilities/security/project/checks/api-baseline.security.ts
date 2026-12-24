import type { CheckResult } from '../../core/http-checks.ts';
import { atc } from '../../core/atc.ts';
import { checkAnonymousAccess, checkCookies, checkCors, checkErrorLeakage, checkReadMethodTampering, checkSecurityHeaders, checkWriteMethodTampering } from '../../core/http-checks.ts';
import { SecurityBase } from '../../core/security-base.ts';

/** The baseline every web or API target gets. Replace the PROJ ids with the project's own test keys. */
export default class ApiBaselineSecurity extends SecurityBase {
  @atc('PROJ-401')
  async publicPagesSendSecurityHeaders(): Promise<CheckResult> {
    return checkSecurityHeaders(this.probe, this.surface.publicPaths);
  }

  @atc('PROJ-402')
  async foreignOriginsCannotReadResponses(): Promise<CheckResult> {
    return checkCors(this.probe, [...this.surface.publicPaths, ...this.surface.protectedPaths]);
  }

  @atc('PROJ-403')
  async protectedRoutesRejectAnonymousCallers(): Promise<CheckResult> {
    return checkAnonymousAccess(this.probe, this.surface.protectedPaths);
  }

  @atc('PROJ-404')
  async cookiesCarryTheirFlags(): Promise<CheckResult> {
    return checkCookies(this.probe, this.surface.publicPaths);
  }

  @atc('PROJ-405')
  async errorsDoNotLeakInternals(): Promise<CheckResult> {
    return checkErrorLeakage(this.probe, this.surface.protectedPaths);
  }

  @atc('PROJ-406')
  async readMethodsDoNotBypassAccessControl(): Promise<CheckResult> {
    return checkReadMethodTampering(this.probe, this.surface.publicPaths, this.surface.protectedPaths);
  }

  @atc('PROJ-407', { active: true })
  async writeMethodsRejectAnonymousCallers(): Promise<CheckResult> {
    return checkWriteMethodTampering(this.probe, this.surface.protectedPaths);
  }
}
