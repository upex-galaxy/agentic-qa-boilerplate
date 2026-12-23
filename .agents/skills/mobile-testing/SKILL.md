---
name: mobile-testing
description: "Native mobile testing with Appium 4 and WebdriverIO inside Playwright Test: device profiles, sessions, screens and ATCs on Android, iOS later. Use when the project declares mobile in capabilities and asks to explore or automate a native app. Scaffold: the engine arrives in Wave 2C."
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
  - The Appium plus Playwright Test pairing was verified at mock level only (a fake WebDriver server, Bun and Node 26): session create, element find and click, session delete and a JUnit failure all worked. A real UiAutomator2 driver on an emulator is unproven until Wave 2C runs it on a CI runner.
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
