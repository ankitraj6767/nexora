# Nexora Mobile

The Flutter client for Android and iOS. It talks to the same backend API as the web clients, holds
its session in the platform secure store (the mobile equivalent of the web app's httpOnly cookie),
and mirrors the shared design tokens so it looks like one product.

## What it does

Everything here is wired to the real API. Nothing is a static mock.

- **Auth** — register (`/auth/register`), verify email with auto sign-in (`/auth/verify-email`), and
  a two-step sign-in with an inline second-factor step (`/auth/login`, `/auth/mfa`). Tokens refresh
  transparently on a 401, guarded against the single-use-token race.
- **Home** — three feeds (For you / Following / Friends) with cursor pagination, pull-to-refresh, and
  optimistic reactions that roll back on failure.
- **Discover** — newest public posts.
- **Activity** — notifications, grouped by category with mark-all-read.
- **Messages** — the conversation inbox (opening a thread is a follow-up).
- **Profile** — your own profile, counts, posts, and sign-out.
- **Compose** — a full-screen composer reachable from the centre action.

## Running it

```bash
cd apps/mobile
flutter pub get
flutter run --dart-define=NEXORA_API_URL=http://10.0.2.2:8080   # Android emulator -> host
flutter analyze
flutter test
```

> On the Android emulator, `localhost` is the emulator itself. Use `http://10.0.2.2:8080` to reach a
> backend running on your machine. On the iOS simulator `http://localhost:8080` works. A physical
> device needs your machine's LAN address.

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

- **Push.** Android registers its FCM token; iOS registers the raw **APNs** token (provider `APNS`), which
  the API sends to Apple with its own key. Firebase is initialised from the defines, so no
  `google-services.json` / `GoogleService-Info.plist` is committed. iOS also needs the Push Notifications
  capability on the App ID (`ios/Runner/Runner.entitlements` already declares `aps-environment`).
- **Google.** Android: register the app's package name and signing SHA-1 on an Android OAuth client in
  the same Google Cloud project. iOS: copy `ios/Flutter/Secrets.xcconfig.example` to
  `Secrets.xcconfig` (ignored by git) and set the reversed client id, which becomes the URL scheme.
- **Apple.** iOS only. Enable Sign in with Apple on the App ID and add the bundle id
  (`com.nexora.nexoraMobile`) to the API's `NEXORA_APPLE_BUNDLE_IDS`.
- **Phone sign-in and phone settings** need only the server's SMS provider.
- **Video** (posts, stories up to 60 s, reels up to 3 min) needs only the server's transcoder. Clips are
  streamed from disk to storage and play from the HLS master playlist.

iOS minimum is 15.0 (Firebase's floor).

### What was verified, and what needs a device

Verified here: `flutter analyze`, `flutter test` (request/response shapes for every new call, push
registration and unregistration, deep-link mapping, streamed upload with exact `Content-Length`), and an
iOS simulator build. Not verifiable without real devices and provider accounts: receiving a push, the
Google/Apple account sheets, SMS autofill, and ExoPlayer/AVPlayer HLS playback. No Android SDK was
available for an Android build.

## Architecture

- `lib/main.dart` builds one `Services` container (API client, secure token store, session
  controller, feature services) and hands it to `NexoraApp`, which provides it through `NexoraScope`.
- Routing is a pure function of `SessionController.status` — splash while validating, sign-in when
  signed out, the tabbed shell when signed in. A lost session drops out of the shell exactly once.
- `lib/src/theme` mirrors `packages/design-tokens` (light/dark palettes, spacing, radii). `Brand`
  holds the one copy of the product name.

## Not yet built (and honestly marked as such in the UI)

- Passkey enrolment (listing and removal work; creation is on the web), and in-app camera capture
  (videos and photos come from the gallery).
