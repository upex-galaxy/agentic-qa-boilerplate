# CI and evidence

`.github/workflows/capability-mobile.yml` is opt-in twice: the `Gate` job reads `capabilities:` in `.agents/project.yaml`, and a dispatch always runs.

| | Android | iOS |
|---|---|---|
| Runner | `ubuntu-latest`, KVM, `reactivecircus/android-emulator-runner` | `macos-26`, arm64 |
| When | Pull requests that touch `capabilities/mobile/**`, and dispatch | Dispatch only |
| Public repo | Free | Free |
| Private repo | About $0.006 a minute | About $0.062 a minute (about 10 times more) |
| 20-minute run, private | About $0.12 | About $1.24 |

## Build under test

- `app_url` is an authorised https URL chosen by a person. The workflow downloads it; it never uploads a build anywhere.
- Uploading a build to a device cloud or a store needs a person's authorisation and is not part of this workflow.
- iOS: the zip holds exactly one `.app`, with any name.
- The shipped example login stays NOT RUN unless `MOBILE_RUN_EXAMPLE_LOGIN` is `true`.
- Empty `app_url`: device specs report NOT RUN, mock specs still pass. Read the record before calling a run green.

## Evidence

Each job uploads `reports/mobile/capability-run.json` and `junit.xml` (contract C0). The record has no field for data values or tokens. To gate a run in EDD, point a `test-run` check at `bunx --bun playwright test -c capabilities/mobile/playwright.mobile.config.ts` with `MOBILE_RUN_DIR={out}`.

Appium's agent tooling (`appium-mcp`) is useful to explore a screen but is an optional user-level tool: the project adds no MCP for it.
