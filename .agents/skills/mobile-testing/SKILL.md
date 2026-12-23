---
name: mobile-testing
description: "Native mobile testing with Appium 4 and WebdriverIO inside Playwright Test: device profiles, sessions, Screens, ATCs, the doctor and the run record, on Android emulators and iOS simulators. Use when the project declares mobile in capabilities and asks to explore, automate or run a native app; check Android or iOS prerequisites; or set up the mobile CI workflow. Not for web UI (ui-testing) or ATC rules (test-automation)."
license: MIT
compatibility: [claude-code, copilot, cursor, codex, opencode, pi, antigravity]
complementary_categories: [testing-e2e]
metadata:
  kind: core
compact_rules: |
  - Opt-in: this skill and `capabilities/mobile/` exist in a project only when `capabilities:` in `.agents/project.yaml` lists `mobile`. A web or API project installs no mobile tool.
  - Mobile is full KATA: real `@atc` ids and the ATC rules of `test-automation`, which this skill cites and does not copy. The runner is Playwright Test; WebdriverIO `remote()` is only the client, and its types stay inside `capabilities/mobile/core/` so Screens call `ScreenBase` methods and the engine can change without rewriting every Screen.
  - The nested mobile manifest never declares `@playwright/test`: two copies of Playwright Test in one run break it.
  - Check prerequisites before any session starts (Android SDK and an emulator, or Xcode and a simulator, Java for Appium drivers). A missing tool is reported by the doctor and never fails it for a project that did not declare mobile.
  - Android support does not imply iOS: each advertised platform and version combination needs its own execution evidence. Sessions are closed after success, failure, timeout and cancellation.
  - Uploading a build to a device cloud or any external service needs a person's authorisation. Device profiles and build locations belong to the project, not to the synced core.
  - The Appium plus Playwright Test pairing is verified at mock level only (a fake driver under Bun: retrying assertions, session cleanup, the run record). A real UiAutomator2 or XCUITest session on a device is unproven until `capability-mobile.yml` runs it on a runner; never report a device result that no run produced.
  - Locators are one kebab-case accessibility id per element, the same id as the web `data-testid`. `byPlatform()` is for a real difference between the two apps, never a way to hide a missing id.
  - Never put a credential, a signing key or a store token in `devices.yaml`, `apps.yaml` or a spec. A secret goes through `fillSecret` and an environment variable name.
---

# Mobile testing (scaffold)

A KATA capability for native apps, kept in TypeScript so ATCs, `@atc` ids, reports and TMS write-back stay one system. It is opt-in and, in this release, a scaffold: the contract and the rules exist, the engine does not.

## Status

| Piece | State |
|---|---|
| C0 outcomes, JUnit writer, run-record schema | Delivered in `capabilities/_contract/` |
| `ScreenBase`, `MobileFixture`, sessions, doctor | Wave 2C, Android first |
| iOS, real devices, device clouds | Wave 4, on macOS runners |
| Fallback | Maestro, if the real-driver check fails (assertions move to YAML flows; real iPhones unsupported) |

## Position among the skills

Mobile ATC code is `test-automation` work (Playwright Test with Appium behind it). This skill adds what is specific to a phone: prerequisites, sessions, locators and builds. Manual or exploratory mobile checks are `exploratory-testing` composing this skill for the mobile surface.

## Not here

- ATC rules, fixtures and KATA layers: `test-automation`.
- Web UI sessions: `ui-testing`.
---

# Mobile testing

A KATA capability for native apps in TypeScript, so ATCs, `@atc` ids, reports and TMS write-back stay one system. It is opt-in: it exists in a project only when `capabilities:` lists `mobile`.

## What ships

| Piece | Where |
|---|---|
| `ScreenBase` (L2): tap, fill, `fillSecret`, `expectVisible`, `expectText` (retrying with `expect.poll()` and `toPass()`), `byPlatform()` | `capabilities/mobile/core/screen-base.ts` |
| `{ mobile }` fixture on top of `@TestFixture`, so a test takes `{ api, mobile }` | `core/mobile-fixture.ts` |
| Session: Appium url, UiAutomator2 / XCUITest capabilities, close after pass, fail, timeout and cancel | `core/session.ts`, `core/capabilities.ts` |
| Doctor: checks Android and iOS prerequisites before any session | `core/doctor.ts`, `bun capabilities/mobile/core/cli.ts doctor` |
| Reporter: writes `junit.xml` and `capability-run.json` (contract C0) | `core/contract-reporter.ts` |
| Project-owned: devices, builds, Screens, specs | `project/devices.yaml`, `project/apps.yaml`, `project/screens/`, `project/e2e/` |
| Runner config with `mobile-android` and `mobile-ios` projects | `playwright.mobile.config.ts` |
| Opt-in CI | `.github/workflows/capability-mobile.yml` |

## Workflow

1. **Doctor first.** `bun capabilities/mobile/core/cli.ts doctor --platform=android` (or `ios`, `all`). A missing tool is reported with a hint; a project that did not declare mobile gets one line and exit 0.
2. **Install the engine** from the nested manifest: `bun install --cwd capabilities/mobile`, then `appium driver install uiautomator2` (Android) or `xcuitest` (iOS). The root `package.json` stays untouched.
3. **Write a Screen** that extends `ScreenBase`; ATCs call `ScreenBase` methods only. One Screen serves both platforms through shared ids.
4. **Write the spec** under `project/e2e/` (so `bun test` skips it) taking `{ api, mobile }`: the API prepares data, the phone checks it.
5. **Run** `MOBILE_APP=<build> bunx --bun playwright test -c capabilities/mobile/playwright.mobile.config.ts --project=mobile-android`. Without `MOBILE_APP` the device specs are NOT RUN and the mock specs still run.
6. **Read the record** in `reports/mobile/` (`MOBILE_RUN_DIR` changes it). Outcomes follow `capabilities/_contract/`: an assertion is a `violation`, a driver or session problem is a `tool-error`, a timeout or cancel is `incomplete`, a skipped device spec is `unsupported`.

## References

| Need | Read |
|---|---|
| Android emulator on macOS, Linux, Windows; sizes and apple-silicon image | `references/android-emulator.md` |
| iOS simulator on macOS and on GitHub macOS runners | `references/ios-simulator.md` |
| Accessibility id per stack, `byPlatform()`, what to ask developers for | `references/locator-strategy.md` |
| The workflow, cost, build upload authorisation, outcomes in CI | `references/ci-and-evidence.md` |
| Why Appium, and when Maestro is the fallback | `references/maestro-fallback.md` |

## Position among the skills

Mobile ATC code is `test-automation` work (Playwright Test with Appium behind it). This skill adds what is specific to a phone: prerequisites, sessions, locators and builds. Manual or exploratory mobile checks are `exploratory-testing` composing this skill for the mobile surface.

## Not here

- ATC rules, fixtures and KATA layers: `test-automation`.
- Web UI sessions: `ui-testing`.
- Device clouds, real iPhones and signed builds: out of scope until a person authorises the upload and the signing.
