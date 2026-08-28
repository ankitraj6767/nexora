# ADR 0011 — Flutter for Android and iOS

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Staff Mobile Engineer, Engineering Lead, World-Class UI/UX Designer

## Context

Mobile is the primary surface. Our first market is India, where the median device is a mid-range
Android (4–6 GiB RAM, Snapdragon 6-series or a Dimensity equivalent) on intermittent 4G. A social
feed on that device must scroll at 60 fps with images decoding, and the app must start fast and stay
small.

We need both platforms at genuinely equal quality with a small team, and we need a design system
that looks identical on both — because a bespoke visual language is part of the product, not a
platform default.

## Decision

**Flutter 3.44 / Dart 3.** One codebase for Android and iOS, with tablet layouts where the surface
warrants it.

| Concern           | Choice                                                                                                                                                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| State management  | Riverpod 2 (compile-safe providers, testable without a widget tree, no `BuildContext` for business logic)                                                                      |
| Navigation        | `go_router` with typed routes, deep links (`nexora://`), and universal/app links                                                                                               |
| HTTP              | Dio with interceptors for auth refresh, correlation ids, retry, and offline queueing                                                                                           |
| Local persistence | Drift (SQLite) for the feed/profile/message cache and the outgoing mutation queue; `flutter_secure_storage` for tokens                                                         |
| Images            | `cached_network_image` over a Dio client that requests the correct variant for the slot size                                                                                   |
| Design system     | Custom widget library in `lib/design/`, driven by generated tokens from `packages/design-tokens`. Material 3 primitives are used where they fit and replaced where they do not |
| Testing           | `flutter_test` widget tests, `integration_test` for critical journeys, golden tests for the design system                                                                      |

## Alternatives considered

| Alternative                         | Why rejected                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Native Android + native iOS         | The best ceiling on platform integration and performance, and the honest choice for a large team. Rejected because it means two implementations of every screen, two bug backlogs, and inevitably one platform lagging — with a small team that gap becomes months                                                                                                                               |
| React Native (new architecture)     | Real and viable; the JS ecosystem and shared code with our Next.js web app are genuine advantages. Rejected on the rendering path: for a media-dense, continuously-scrolling feed on a mid-range Android, Flutter's own rendering pipeline gave us more predictable frame times in our prototype than the bridge-plus-native-view model, and the design system is easier to make pixel-identical |
| Kotlin Multiplatform with native UI | Excellent architecture — share logic, native UI per platform. Rejected because the UI is the majority of the work here, so sharing only logic leaves most of the duplication in place                                                                                                                                                                                                            |
| PWA only                            | No push on iOS at the quality we need, no reliable background upload, poor app-store discovery, and a scroll experience that does not match a native feed                                                                                                                                                                                                                                        |
| Capacitor/Ionic web wrapper         | WebView scroll performance on the target device class is not acceptable for a feed                                                                                                                                                                                                                                                                                                               |

## Consequences

**Positive.** One team ships both platforms simultaneously. The design system is genuinely identical
across platforms because we draw every pixel. Hot reload makes UI iteration fast. Widget and golden
tests cover UI logic without a device farm. Dart's sound null safety removes a whole bug class.

**Negative.** App size is larger than native (~10 MB baseline before assets) — material on a
data-conscious market, mitigated with split-per-ABI APKs, deferred components for the
short-video and creator surfaces, and tree-shaken icon fonts. Platform-specific work (share sheets,
notification channels, photo pickers, passkeys) needs platform channels or a well-maintained plugin,
and each plugin is a dependency we own the risk of. Flutter's accessibility story requires deliberate
`Semantics` work rather than coming free from native widgets. Hiring Flutter engineers is a smaller
pool than hiring Android or iOS engineers, though larger than Kotlin Multiplatform.

**Neutral.** No backend consequence at all: the API is platform-agnostic, and
`X-Nexora-Platform: android|ios` drives version floors and telemetry either way.

## Explicit mitigations we commit to

| Risk                      | Mitigation                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App size                  | Split-per-ABI, deferred loading for `shortvideo` and `creator-studio` surfaces, no bundled fonts (Google Fonts at runtime with a bundled fallback), asset compression in CI with a size budget that fails the build |
| Jank on mid-range devices | `ListView.builder` with strict item extents where possible, `RepaintBoundary` on feed cards, image decode at display size, a 16 ms frame budget checked in an integration test on a low-end profile                 |
| Accessibility             | `Semantics` on every interactive widget, minimum 48 dp targets, dynamic text scaling to 200 %, reduced-motion honoured, screen-reader passes as a release gate                                                      |
| Plugin risk               | Every plugin is pinned, reviewed, and has a documented fallback or a plan to vendor it                                                                                                                              |
| Offline                   | Drift-backed cache plus a durable mutation queue, so nothing a user typed is lost on a dropped connection                                                                                                           |

## Revisit when

App size becomes a measured install-conversion problem that split builds cannot solve, or a platform
capability we need is unavailable through platform channels.
