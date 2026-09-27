# Nexora Mobile

The Flutter client for Android and iOS. It talks to the same backend API as the web clients, holds
its session in the platform secure store (the mobile equivalent of the web app's httpOnly cookie),
and mirrors the shared design tokens so it looks like one product.

## What it does

Everything here is wired to the real API. Nothing is a static mock, and a control only appears when the
endpoint behind it exists in `packages/contracts/openapi.json`.

- **Welcome and auth.** A signed-out person lands on `/welcome` (language picker, create account, sign in).
  The router sends every non-auth route to `/welcome` while signed out. After that: register, verify
  email, a two-step sign-in with an inline second factor, and phone, Google and Apple sign-in.
- **Onboarding.** Every step can be skipped:
  - a profile photo, uploaded through the media pipeline and applied with `PATCH /users/me/profile {avatarMediaId}`;
  - bio;
  - people and communities to follow;
  - notification preferences, explained before the OS prompt, which only appears after tapping _Turn on_;
  - default audience.
- **Shell.** The bottom bar is Home, Discover, Create, Messages, Profile. Create pushes `/compose` over the
  current tab. Notifications are a bell in Home's app bar with an unread badge. `/activity` is still a
  full route for push deep links. Badge counts live in `Services.badges`.
- **Home.** Three feeds with cursor pagination, pull-to-refresh and a cached first page for offline launch.
- **Composer.**
  - `@mention` autocomplete from `GET /search/users/suggest`.
  - `#hashtag` suggestions from `GET /search/hashtags`.
  - A GIF picker, shown only when `allowedImageTypes` includes `image/gif`.
  - Photos, video, polls and reply settings.
  - Drafts, and an offline outbox.
- **Posts.**
  - Edit (`PATCH /posts/{id}`) and change audience (`PATCH /posts/{id}/audience`). The card adopts the server's answer.
  - Copy link, and the system share sheet (`share_plus`).
  - A picker with every server reaction type: optimistic, with a haptic, and rolled back on refusal.
  - Who reacted (`GET /reactions/{type}/{id}/actors`), tabbed by type and hydrated through `/users/summaries`.
- **Media viewer.** The `/media-viewer` route has pinch and double-tap zoom, swipe to dismiss, paging, HLS
  video and alt text. It is used by posts, messages and profile media.
- **Messages.**
  - Photo and video attachments upload inside the bubble, with progress and cancel.
  - Retry picks up where it failed: a failed upload re-uploads, a failed send re-sends the same asset with the same `clientId`.
  - Inbox search filters what is loaded client-side and pages further back on request.
- **Profile.**
  - Tabs: Posts (`/posts/by/{id}`), Media (`/posts/by/{id}/media`) and Tagged (`/posts/tagged/{id}`). Each tab loads the first time it opens.
  - Other people's profiles are kept in a 20-entry LRU for offline viewing, labelled as a saved copy.
- **Account standing.** `/settings/standing` shows restrictions, strikes and decisions (`GET /account-status`)
  and lets you appeal each appealable decision once (`POST/GET /appeals`).
- **Page roles.** `/pages/{id}/roles` lists members with their roles, and lets you grant, change and revoke roles (admin only).

## Offline

- **The outbox** queues posts, comments and reactions made without a connection:
  - Posts and comments carry an `Idempotency-Key`. The server's `IdempotencyInterceptor` is registered on `/**` for every authenticated mutating route, so a replayed comment cannot post twice.
  - Reactions are a state, not an event (`PUT`/`DELETE /reactions/…`). A newer queued reaction on the same target replaces the older one.
- **Connectivity.** `connectivity_plus` (pinned at 7.3.1) feeds `NetworkStatus` together with the API client's reachability.
  - Losing the interface shows the offline banner straight away, including how many items are waiting.
  - Regaining it probes `GET /meta/status` and drains the outbox.

## Running it

```bash
cd apps/mobile
flutter pub get
flutter gen-l10n
flutter run --dart-define=NEXORA_API_URL=http://10.0.2.2:8080   # Android emulator -> host
flutter analyze --fatal-infos
flutter test --concurrency=2
flutter test integration_test -d flutter-tester                 # or on a device/emulator
```

> On the Android emulator, `localhost` is the emulator itself. Use `http://10.0.2.2:8080` to reach a
> backend running on your machine. On the iOS simulator `http://localhost:8080` works. A physical
> device needs your machine's LAN address.

## Tests

- `test/support/harness.dart` runs the real `Services.create` graph against fakes:
  - a scripted HTTP backend (with an offline switch);
  - the in-memory secure store from `fake_storage.dart`;
  - a fake push platform, which records whether it was allowed to prompt;
  - a controllable connectivity source;
  - a silent realtime socket.
- Widget tests cover:
  - the shell and router;
  - post actions;
  - the composer;
  - messaging;
  - onboarding, standing and appeals, page roles, profile tabs and the LRU;
  - offline drain;
  - key screens under Arabic and `TextDirection.rtl`.
- `integration_test/app_test.dart` covers app boot (signed out and signed in) and a Create → mention → Post flow.
- `test/design_tokens_test.dart` fails if `lib/src/theme/tokens.dart` drifts from the generated tokens. See below.
- `test/l10n_test.dart` checks three things:
  - every ARB has every key with matching placeholders;
  - Hindi is really translated;
  - there are no hardcoded `Text('…')` literals under `lib/src/features`.

## Localisation

The locales are English, Hindi and Arabic (`lib/src/l10n/app_*.arb`, class `L10n`). Hindi is complete.

Arabic translates navigation, common actions, states, the feed and the welcome screen. Every other key is
filled with its English text _explicitly_, so gen-l10n has nothing to warn about and
`l10n-untranslated.json` stays `{}`. After adding keys to `app_en.arb`, run:

```bash
dart run tool/l10n_fill_fallback.dart   # fills new ar keys with English, rewrites l10n-ar-fallback.json
```

`l10n-ar-fallback.json` lists the keys still in English for a translator, and the test keeps it in sync.
Layouts use directional insets, alignments and radii throughout.

## Design tokens

`packages/design-tokens` generates `dist/nexora_tokens.dart`. That file is a build output, and it is not
valid Dart (it declares identifiers like `2xs`). So a copy is committed as
`test/fixtures/nexora_tokens.dart.snapshot`, and the drift test checks `tokens.dart` against it value for
value. When `dist/` is present, the test also checks the snapshot against it. After a token change:

```bash
(cd ../../packages/design-tokens && npm run build)
dart run tool/sync_design_tokens.dart
```

Then make `lib/src/theme/tokens.dart` match. The test caught one real drift already: `Radii.full` was 9999
and the tokens say 999.

## Configuration (compile-time `--dart-define`)

| Define                           | Default                 | Meaning                                                                          |
| -------------------------------- | ----------------------- | -------------------------------------------------------------------------------- |
| `NEXORA_API_URL`                 | `http://localhost:8080` | Backend base URL.                                                                |
| `NEXORA_REALTIME_URL`            | derived from the API    | Realtime gateway (`ws(s)://…/ws`).                                               |
| `NEXORA_APP_VERSION`             | `0.1.0`                 | Sent as `X-Nexora-App-Version`.                                                  |
| `NEXORA_FIREBASE_API_KEY`        | empty                   | Push. All five Firebase values are needed, or push stays off.                    |
| `NEXORA_FIREBASE_PROJECT_ID`     | empty                   |                                                                                  |
| `NEXORA_FIREBASE_SENDER_ID`      | empty                   | The project number.                                                              |
| `NEXORA_FIREBASE_ANDROID_APP_ID` | empty                   | `1:…:android:…`                                                                  |
| `NEXORA_FIREBASE_IOS_APP_ID`     | empty                   | `1:…:ios:…`                                                                      |
| `NEXORA_GOOGLE_SERVER_CLIENT_ID` | empty                   | The **web** OAuth client id (Android token audience).                            |
| `NEXORA_GOOGLE_IOS_CLIENT_ID`    | empty                   | The iOS OAuth client id; list it in the API's `NEXORA_GOOGLE_NATIVE_CLIENT_IDS`. |

`X-Nexora-Platform` is derived automatically (`android` / `ios`). A button or toggle appears only when
both halves are true: this build has the values above **and** the server reports the capability in
`GET /api/v1/meta/config` (`googleSignIn`, `appleSignIn`, `phoneSignIn`, `videoUpload`).

### Provider features and their native setup

- **Push.** Android registers its FCM token; iOS registers the raw **APNs** token (provider `APNS`). The
  OS permission prompt is never shown at sign-in. Sign-in only re-registers a device that already
  allowed notifications, and the prompt comes from onboarding's notifications step. Firebase is
  initialised from the defines, so no `google-services.json` / `GoogleService-Info.plist` is committed.
- **Google.** Android: register the package name and signing SHA-1 on an Android OAuth client. iOS: copy
  `ios/Flutter/Secrets.xcconfig.example` to `Secrets.xcconfig` (ignored by git) and set the reversed
  client id.
- **Apple.** iOS only. Enable Sign in with Apple on the App ID and add `com.nexora.nexoraMobile` to the
  API's `NEXORA_APPLE_BUNDLE_IDS`.
- **Video** needs only the server's transcoder.

iOS minimum is 15.0 (Firebase's floor).

### What was verified, and what needs a device

Verified with fakes, with no live server:

- `flutter gen-l10n`;
- `flutter analyze --fatal-infos`;
- `flutter test --concurrency=2`;
- `flutter test integration_test -d flutter-tester`.

Not verified without devices and provider accounts:

- the real share sheet, haptics and gallery picker;
- the OS notification prompt and push delivery;
- `connectivity_plus` on hardware;
- HLS playback.

No iOS or Android build was run for this change.

## Architecture

- `lib/main.dart` builds one `Services` container and hands it to `NexoraApp`, which provides it through
  `NexoraScope`. `Services.create` takes optional fakes (HTTP client, secure store, push platform,
  connectivity, realtime connector) so tests exercise the real wiring.
- Routing (`lib/src/router.dart`) is a function of `SessionController.status`. The shell is a
  `StatefulShellRoute` with four branches plus the intercepted Create destination.
- `lib/src/theme/tokens.dart` mirrors `packages/design-tokens`, enforced by the drift test.

## Not yet built

- Passkey enrolment (listing and removal work; creation is on the web), and in-app camera capture.
- Endpoints that would make these better, which the contract does not have yet:
  - server-side search for conversations by participant or title. `GET /messages/search` landed during this
    change and returns matching messages rather than conversations. Wiring it in as a "messages" section
    under the inbox filter is a follow-up;
  - a cursor and a count on `GET /reactions/{type}/{id}/actors`, which today returns a bare id list, so
    long lists can be paged;
  - a flag on `PostView` saying whether it is still inside its edit window;
  - an upload-progress-friendly resumable media ticket.
