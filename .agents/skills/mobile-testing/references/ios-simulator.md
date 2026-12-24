# iOS simulator

| | Value |
|---|---|
| Host | macOS only |
| Tools | Xcode (current release for the macOS version), one simulator runtime, Node, Appium 4 with the `xcuitest` driver |
| Room | Xcode plus about 8 GB per runtime (forum figure, not measured here) |
| Build | A simulator `.app` built for the simulator architecture. A real iPhone needs a signed `.ipa` and is out of scope |

## Steps

1. Install Xcode, open it once, and add one simulator runtime in Settings.
2. `bun install --cwd capabilities/mobile`, then `bunx --cwd capabilities/mobile appium driver install xcuitest`.
3. `xcrun simctl list devices available` must list a device; put its name in `project/devices.yaml` (`ios-simulator.deviceName`).
4. Start the server and run the doctor with `--platform=ios`.

## On GitHub macOS runners

`capability-mobile.yml` has an `Ios` job on `macos-26` (arm64), by dispatch only. `cli.ts simulator` finds the `deviceName` of `devices.yaml` on the newest runtime of the image, the job boots that UDID, waits with `simctl bootstatus -b` and passes it to Appium through `MOBILE_UDID`. A name the image does not have stops the job with the list of what it has.

Leave `platformVersion` out of the iOS profile: runner images change it. `MOBILE_PLATFORM_VERSION` pins one for a single run.

## Traps

- Without macOS the doctor reports `unsupported`, not `missing`: use the macOS runner.
- A first session builds WebDriverAgent and can take many minutes. `core/timeouts.ts` holds the limits, and the `mobile` fixture has its own, so a cold start does not use up the test timeout.
- Android support does not imply iOS: each platform and version needs its own run before it is advertised.
