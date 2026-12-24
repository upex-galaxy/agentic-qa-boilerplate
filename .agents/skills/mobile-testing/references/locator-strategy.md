# Locator strategy

One kebab-case id per element, the same id as the web `data-testid`. `ScreenBase` turns it into the locator each platform needs, so a Screen never writes XPath or a class chain.

| Platform | What the id is | Locator `ScreenBase` sends |
|---|---|---|
| Android | `resource-id` | `android=new UiSelector().resourceId("<id>")` |
| iOS | accessibility id | `~<id>` |

On Android a React Native `testID` becomes the `resource-id`. The accessibility id there is `content-desc`, which holds the `accessibilityLabel`, so `~<testID>` finds nothing.

| App stack | How developers set the id |
|---|---|
| React Native / Expo | `testID` |
| Flutter | `Semantics(identifier: ...)` |
| SwiftUI | `.accessibilityIdentifier(...)` |
| Jetpack Compose | `testTag` with `testTagsAsResourceId = true` |
| Native Android views | `android:id`; the `resource-id` then carries the package, so the id is `com.example.app:id/login_button` |
| Native Android views with only a `contentDescription` | No id to use: `this.tap(this.byAccessibilityId('<contentDescription>'))` |
| Native iOS views | `accessibilityIdentifier` |

## Rules

- Ask developers for the id before writing the ATC. A missing id is reported as a gap in the ticket, not worked around with a position or text locator.
- One Screen class serves both platforms. Use `byPlatform({ android, ios })` only where the apps really differ, as with a package-prefixed Android id.
- Ids are not secrets and not data: never build one from a user's value.
- A locator used by two ATCs or more moves to a constant in the Screen; a single use stays inline (KATA rule).
- Passwords go through `fillSecret`; the value never reaches a message from the Screen layer.
