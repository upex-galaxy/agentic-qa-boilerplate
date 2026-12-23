# Locator strategy

One kebab-case id per element, the same id as the web `data-testid`. `ScreenBase` finds it by accessibility id, so a Screen never writes XPath or a class chain.

| App stack | How developers set the id |
|---|---|
| React Native / Expo | `testID` |
| Flutter | `Semantics(identifier: ...)` |
| SwiftUI | `.accessibilityIdentifier(...)` |
| Jetpack Compose | `testTag` with `testTagsAsResourceId = true` |
| Native views | `contentDescription` (Android), `accessibilityIdentifier` (iOS) |

## Rules

- Ask developers for the id before writing the ATC. A missing id is reported as a gap in the ticket, not worked around with a position or text locator.
- One Screen class serves both platforms. Use `byPlatform({ android, ios })` only where the apps really differ.
- Ids are not secrets and not data: never build one from a user's value.
- A locator used by two ATCs or more moves to a constant in the Screen; a single use stays inline (KATA rule).
- Passwords go through `fillSecret`; the value never reaches a message from the Screen layer.
