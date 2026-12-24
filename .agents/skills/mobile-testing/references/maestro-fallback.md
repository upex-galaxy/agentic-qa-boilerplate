# Why Appium, and the Maestro fallback

Appium plus WebdriverIO inside Playwright Test keeps one language (TypeScript), one runner, `@atc` ids, reports and TMS write-back, and lets a spec take `{ api, mobile }` so the API prepares data and the phone checks it.

## When to fall back

Use Maestro only if a real UiAutomator2 or XCUITest session cannot run under the Playwright runner on CI (the per-platform evidence is the device-evidence bullet of the `compact_rules` in `SKILL.md`).

| | Appium + Playwright Test | Maestro |
|---|---|---|
| Assertions | TypeScript, retrying | YAML flows |
| `{ api, mobile }` in one test | Yes | No: Maestro cannot share our API components |
| `@atc` ids and reports | Yes | Mapped by hand |
| Real iPhones | Out of scope here | Not supported either way without signing |

A fallback keeps the doctor, the locator contract, the build rules and the C0 record; only the session and the assertions move.
