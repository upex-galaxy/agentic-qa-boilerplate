# Android emulator

| | Value |
|---|---|
| Host | macOS, Windows or Linux |
| Tools | JDK 17 or newer, Android SDK (`platform-tools`, `emulator`, one system image), Node, Appium 4 with the `uiautomator2` driver |
| Image | `arm64-v8a` on Apple silicon, `x86_64` elsewhere (KVM on Linux) |
| Room | About 16 GB free disk and 16 GB RAM (secondary source, not measured here) |
| Build | `.apk` (debug builds need no signing) |

## Steps

1. Set `ANDROID_HOME` to the SDK folder and put `platform-tools` and `emulator` on `PATH`.
2. Create one AVD and boot it; `adb devices` must list it.
3. `bun install --cwd capabilities/mobile`, then `bunx --cwd capabilities/mobile appium driver install uiautomator2`.
4. Start the server: `bunx --cwd capabilities/mobile appium`.
5. Run `bun capabilities/mobile/core/cli.ts doctor --platform=android`; it must print `android: ready`.
6. Put the AVD name in `project/devices.yaml` (`android-emulator.deviceName`) and the build path in `MOBILE_APP`.

## Traps

- `autoGrantPermissions` is on, so a permission dialog does not hide the screen under test.
- A cold emulator boot can take minutes; boot it before the run, not inside the spec.
- A machine with little free disk cannot hold the SDK, an image and an AVD: the doctor cannot see that, check `df` first.
