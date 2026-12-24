# HTTP and API checks

The built-in engine sends plain HTTP requests from Bun. No Docker, no browser, no scanner.

## What ships

`project/checks/api-baseline.security.ts` holds one ATC per question.

| ATC method | Finds | OWASP |
|---|---|---|
| `publicPagesSendSecurityHeaders` | missing CSP, `nosniff`, frame protection, HSTS (HTTPS only); version disclosure | A05:2021 |
| `foreignOriginsCannotReadResponses` | a reflected `Origin`, with or without credentials; `*` | A05:2021 |
| `protectedRoutesRejectAnonymousCallers` | a protected route that answers with no session or with a made-up token | A01:2021, API2 and API5:2023 |
| `cookiesCarryTheirFlags` | no `HttpOnly`, `Secure` (HTTPS only) or `SameSite` | A05:2021 |
| `errorsDoNotLeakInternals` | stack traces, database errors, server paths | A05:2021 |
| `readMethodsDoNotBypassAccessControl` | TRACE enabled; HEAD open where GET is denied | A01:2021 |
| `writeMethodsRejectAnonymousCallers` | an anonymous write that succeeds. Active: it runs only with `--active` | A01:2021 |

The paths come from the target in `project/targets.yaml`: `public_paths` and `protected_paths`.

## How an answer is judged

| A protected route answers | Outcome |
|---|---|
| 401, 403 or a redirect to a login page | denied: `passed` |
| 2xx | `violation` |
| 404, 5xx or any other redirect | `incomplete`: the path is wrong or the server broke, so nothing was proved |

## Add a check

1. Create `project/checks/<area>.security.ts` with a default class that extends `SecurityBase`.
2. Give each method an `@atc('<TMS key>')`. It returns `{ findings, unjudged }`. Add `{ active: true }` when it may change data.
3. Build findings with `makeFinding`, which redacts and fingerprints them. Never put a response body, a header value or a cookie value in a title.
4. Put what could not be judged in `unjudged`. A check that swallows an error reports a false green.
5. Add the ATC to `manifest.json` (the self-test compares both) and prove it fails on a broken answer.

```ts
export default class OrdersSecurity extends SecurityBase {
  @atc('PROJ-410')
  async exportNeedsSession(): Promise<CheckResult> {
    return checkAnonymousAccess(this.probe, ['/api/orders/export']);
  }
}
```

This `@atc` comes from `core/atc.ts`. The one in `@utils/decorators` works only inside a running Playwright test.

## Limits

- It knows two callers: nobody and a forged token. Whether user A can read user B's order is a KATA API test with two real sessions.
- It does not crawl. A path nobody declared is not checked.
