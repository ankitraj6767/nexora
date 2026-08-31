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

| Define               | Default                 | Meaning                         |
| -------------------- | ----------------------- | ------------------------------- |
| `NEXORA_API_URL`     | `http://localhost:8080` | Backend base URL.               |
| `NEXORA_APP_VERSION` | `0.1.0`                 | Sent as `X-Nexora-App-Version`. |

`X-Nexora-Platform` is derived automatically (`android` / `ios`).

## Architecture

- `lib/main.dart` builds one `Services` container (API client, secure token store, session
  controller, feature services) and hands it to `NexoraApp`, which provides it through `NexoraScope`.
- Routing is a pure function of `SessionController.status` — splash while validating, sign-in when
  signed out, the tabbed shell when signed in. A lost session drops out of the shell exactly once.
- `lib/src/theme` mirrors `packages/design-tokens` (light/dark palettes, spacing, radii). `Brand`
  holds the one copy of the product name.

## Not yet built (and honestly marked as such in the UI)

- Opening a message thread, media in the composer, stories and short-video capture, and avatar
  images (the API has no avatar rendition endpoint yet, so avatars render initials).
