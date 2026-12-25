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
  - Phone-first registration, when the server reports `capabilities.phoneSignIn`: the register screen offers
    "With phone", texts a code (`POST /auth/register/phone/start {phoneE164, locale}`, 202, uniform for a
    taken number), then sends the code with the profile fields, an optional password and a required
    two-letter `country` to `POST /auth/register/phone/verify`, which signs the new account straight in
    (the same token response and session adoption as `/verify-email`). An invite token from `/join/:token`
    rides along as `inviteToken` exactly as on the email path.
  - Password recovery by text, under the same capability: forgot-password offers email or phone
    (`POST /auth/password/forgot/phone {phone, locale}`, 202) and reset-password takes the number, the
    six-digit code and the new password (`POST /auth/password/reset/phone`, 204), then returns to sign-in.
  - These four routes are in the API's `AuthController` but not yet in the `packages/contracts/openapi.json`
    snapshot; regenerating the contract is a follow-up outside this app.
- **Onboarding.** Fresh email/phone/OAuth registration enters the wizard; returning sign-in does not. A
  same-viewer pending marker resumes on the same device. With the durable server endpoint, canonical step
  receipts resume the first undecided native step and only explicit confirmed Done completes onboarding.
  Skip for now dismisses this device without claiming server completion. Older servers retain local-only
  behavior. Every step can be skipped:
  - a profile photo, uploaded through the media pipeline and applied with `PATCH /users/me/profile {avatarMediaId}`;
  - the username, with a live availability check (`GET /users/handles/{h}/availability`, `PATCH /users/me/handle`);
  - bio;
  - interests (`GET /interests`, `PUT /users/me/interests`), also editable later at `/settings/interests`;
  - people and communities to follow;
  - notification preferences, explained before the OS prompt, which only appears after tapping _Turn on_;
  - default audience.
- **Shell.** The bottom bar is Home, Discover, Create, Messages, Profile. Create pushes `/compose` over the
  current tab. Notifications are a bell in Home's app bar with an unread badge. `/activity` is still a
  full route for push deep links. Badge counts live in `Services.badges`.
- **Home.** For You, Following, Friends, Communities and Discover use live, authorized reads, with cursor
  pagination and pull-to-refresh. An offline first load shows the offline state and Retry, not a saved
  copy of personalized posts. Old feed copies cannot reflect changed audience, blocks, deletion or membership.
  The offline outbox is unchanged.
- **Composer.**
  - `@mention` autocomplete from `GET /search/users/suggest`.
  - `#hashtag` suggestions from `GET /search/hashtags`.
  - A GIF picker, shown only when `allowedImageTypes` includes `image/gif`.
  - Photos, video, polls and reply settings.
  - A feeling (keys from `GET /meta/feelings`, labels localised on the client) and a place name.
  - Scheduling (`scheduledFor`) for creator accounts, offered only when the own profile's
    `canSchedulePosts` is not false; a 403 drops the time and keeps the post. The queue is
    at `/posts/scheduled` (`GET /posts/scheduled`, `PATCH /posts/{id}/schedule`, `POST /posts/{id}/publish-now`).
  - The ordinary composer saves a draft. Quote and community composers keep
    their text only while the editor is open: Cancel keeps editing, and Discard closes it.
    They never replace or clear the ordinary draft. The offline outbox is unchanged
    (it also carries the feeling and place).
- **Posts.**
  - Edit text, feeling and place (`PATCH /posts/{id}`, 24 h window) and change audience
    (`PATCH /posts/{id}/audience`). The card adopts the server's answer.
  - Polls vote, change and withdraw (`PUT`/`DELETE /posts/{id}/polls/{pollId}/vote`); `410 POLL_CLOSED`
    re-reads the post and shows the final result.
  - The post author can pin one comment (`PUT /comments/{id}/pin`).
  - Hashtags open `/tags/{tag}`: a header from `GET /hashtags/{tag}` (follow state and post count),
    follow/unfollow (`PUT`/`DELETE /hashtags/{tag}/follow`), and the tag's timeline
    (`GET /hashtags/{tag}/posts`, cursor-paged) as ordinary post cards.
  - A link card from `PostView.linkPreview` (title, description, image, site) on posts without photos.
    Tapping copies the link, like links in the body.
  - Saved posts filter by collection; a post's menu files it under a new or existing collection, and a
    collection can be renamed.
  - Copy link, and the system share sheet (`share_plus`).
  - A picker with every server reaction type: optimistic, with a haptic, and rolled back on refusal.
  - Who reacted (`GET /reactions/{type}/{id}/actors/page`, cursor-paged with a "Load more" row and on
    scroll), tabbed by type (`?type=`) and hydrated through `/users/summaries`. The first page's
    `totalCount` is shown when the server sends one; people the privacy gate withholds are counted, not listed.
  - The author's own post has **Insights** in its menu (`GET /posts/{id}/insights`): impressions, estimated
    unique viewers, reactions, comments, reposts and quotes, with the time they were read. A `404` shows
    a notice.
- **Media viewer.** The `/media-viewer` route has pinch and double-tap zoom, swipe to dismiss, paging, HLS
  video and alt text. It is used by posts, messages and profile media.
- **Captions.** A video's `MediaView.captions` tracks are offered from a CC button on the media viewer's
  player and on reels (Off plus each track by label). The signed `.vtt` is fetched without the session
  token and handed to `video_player` as a `WebVTTCaptionFile`. The story viewer does not offer them: its
  taps belong to next/previous. The author's own video post has **Captions** in its menu: pick a `.vtt`
  (`file_picker`), which is uploaded through the ordinary media ticket as `text/vtt`, then attached with
  `POST /media/{videoId}/captions {captionAssetId, language, label}`; tracks are listed and removed there
  too. Language tags and labels are checked the way `CaptionService` checks them before anything is sent.
- **Messages.**
  - Photo and video attachments upload inside the bubble, with progress and cancel.
  - Retry picks up where it failed: a failed upload re-uploads, a failed send re-sends the same asset with the same `clientId`.
  - Inbox search filters what is loaded client-side and pages further back on request.
  - Incoming pending requests live in a separate, always reachable queue; the native count reads `pending`,
    and accept/decline use the nested request UUID, never the conversation UUID. Acceptance opens the exact
    confirmed conversation. Outgoing first-contact state is not rendered as a recipient decision.
  - Inbox and Activity offline snapshots are viewer-owned and retired at session replacement. Activity caches
    a specific ALL page only with actors hydrated for that page; stale requests cannot display under a new tab. Activity
    uses the signed cursor endpoint when available; an empty or short page with a continuation is not the end.
  - Forward a message to up to five conversations; each refusal is reported per conversation.
  - Voice notes: tap the mic to record hands-free, or hold and release to send. Recorded as AAC in MP4
    (`audio/mp4`), streamed to storage, played from the `ORIGINAL` rendition. Offered only when
    `attachments.allowedAudioTypes` in `/meta/config` includes `audio/mp4`.
- **Edit profile.** Avatar and cover (upload, then `avatarMediaId` / `coverMediaId`; remove with
  `clearAvatar` / `clearCover`), username, interests, the display name (`displayName`, sent only when
  changed; `BLANK` / `TOO_LONG` / `INVALID_CHARACTERS` shown as localised field errors) and the six text
  fields.
- **Profile.**
  - Tabs: Posts (`/posts/by/{id}`), Media (`/posts/by/{id}/media`) and Tagged (`/posts/tagged/{id}`). Each tab loads the first time it opens.
  - Other people's profiles are kept in a 20-entry, viewer-owned LRU for offline viewing, labelled as a saved
    copy. A confirmed block or an authorization denial purges every cached alias (handle and user id); a late
    response from before the invalidation cannot recreate it. Unscoped legacy records are never shown.
  - Followers, following and friends lists scroll through every page on the graph's `before` + `beforeId`
    keyset; friends rows are hydrated through `/users/summaries`.
- **Account standing.** `/settings/standing` shows restrictions, strikes and decisions (`GET /account-status`)
  and lets you appeal each appealable decision once (`POST/GET /appeals`).
- **Data export.** `/settings/data` requests an export (`POST /users/me/export`) and lists requests
  (`GET /users/me/data-requests`). A ready archive's signed link is minted after a password check
  (`POST /users/me/export/{id}/download`) and copied to the clipboard; when `exportPartCount` is above 1
  there is one download per part (`?part=`, 1-based).
- **Page roles.** `/pages/{id}/roles` lists members with their roles, and lets you grant, change and revoke roles (admin only).

## Offline

- **The outbox** queues posts, comments and reactions made without a connection:
  - Posts and comments carry an `Idempotency-Key`. The server's `IdempotencyInterceptor` is registered on `/**` for every authenticated mutating route, so a replayed comment cannot post twice.
  - Reactions are a state, not an event (`PUT`/`DELETE /reactions/…`). A newer queued reaction on the same target replaces the older one.
  - A session replacement or sign-out retires an in-flight drain, so the remaining entries and late message
    receipts cannot cross accounts. Token rotation within the same session preserves its queue.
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
- API and outbox unit tests exercise delayed replies during session replacement, including a stale 401,
  accepted and rejected refreshes, profile validation and a pending queue at sign-out.
- Widget tests cover:
  - the shell and router;
  - post actions, and poll voting (vote, change, withdraw, multiple choice, `410 POLL_CLOSED`);
  - the onboarding interests step and the hashtag screen;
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

## Performance

`integration_test/feed_scroll_perf_test.dart` flings 400 posts through the feed, paged 25 at a time, and records
frame timings. CI runs it on the host in the `mobile` job:

```bash
flutter test integration_test/feed_scroll_perf_test.dart -d flutter-tester
```

The host has no GPU and runs a debug JIT, so it only asserts what a host can measure honestly: every page loads,
at most 3 frames stall for 250 ms or more, and under 25 % of frames miss 16 ms. A heavily loaded machine can trip
the stall allowance; rerun on a quiet one before reading it as a regression. The real budget (p90 build and raster
under 16 ms, under 5 % missed, no stalls) is asserted with `--profile --dart-define=NX_PERF_STRICT=true` on a
mid-range Android phone; the full `flutter drive` command is in the test's header.

## Android 16 KiB native layout check

Run the read-only preflight against an APK already built for testing:

```bash
python3 tool/check_apk_16k.py build/app/outputs/flutter-apk/app-release.apk
```

This checks 64-bit ELF load segments and the ZIP offsets of uncompressed native libraries. Compressed
libraries still need compatible ELF segments. A pass on a debug APK does not validate production signing,
Play-generated App Bundle splits or execution on a 16 KiB device. Use the [Android 16 KiB guide](https://developer.android.com/guide/practices/page-sizes)
to verify generated split APKs and run the app on a 16 KiB Android environment before store rollout.

## APK size budget

`tool/check_apk_size.sh` builds the universal release APK (`flutter build apk --release`, signed with the debug key,
so no signing material is needed) and fails when it is larger than `maxBytes` in `tool/apk_budget.json`.

```bash
tool/check_apk_size.sh                 # build, then check
tool/check_apk_size.sh --no-build      # check build/app/outputs/flutter-apk/app-release.apk as it is
tool/check_apk_size.sh --apk some.apk  # check a specific APK
```

It exits `0` within budget (with a warning past `warnAtPercent`, 90 %), `1` over budget, and `2` for a usage or
build error. CI runs it in the `mobile` job only when the runner has an Android SDK (`ANDROID_HOME` or
`ANDROID_SDK_ROOT`), and writes the measured size to the job summary.

The enforced ceiling is **40 MiB** (41,943,040 bytes). The [Mobile CI job on `b392cb3`](https://github.com/ankitraj6767/nexora/actions/runs/49646897076/job/152908720706)
measured **33,559,016 bytes (32.00 MiB)** for the universal debug-signed release APK, leaving 8,384,024 bytes
of headroom. That is a measurement for that commit; use each run's own measurement for later builds.
The JSON's `estimateBasis` describes how the original ceiling was set. Raise the ceiling only in a reviewed
change that explains what grew and why.

This check does not measure the signed App Bundle, the size of a Play-generated device download, or
installation on a device. Those are separate release checks.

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
| `NEXORA_WEB_URL`                 | `https://nexora.app`    | Web origin for shared links (`/p/{id}`, invites `/join/{token}`).                |
| `NEXORA_APP_VERSION`             | `0.1.0`                 | Sent as `X-Nexora-App-Version`.                                                  |
| `NEXORA_FIREBASE_API_KEY`        | empty                   | Push. All five Firebase values are needed, or push stays off.                    |
| `NEXORA_FIREBASE_PROJECT_ID`     | empty                   |                                                                                  |
| `NEXORA_FIREBASE_SENDER_ID`      | empty                   | The project number.                                                              |
| `NEXORA_FIREBASE_ANDROID_APP_ID` | empty                   | `1:…:android:…`                                                                  |
| `NEXORA_FIREBASE_IOS_APP_ID`     | empty                   | `1:…:ios:…`                                                                      |
| `NEXORA_GOOGLE_SERVER_CLIENT_ID` | empty                   | The **web** OAuth client id (Android token audience).                            |
| `NEXORA_GOOGLE_IOS_CLIENT_ID`    | empty                   | The iOS OAuth client id; list it in the API's `NEXORA_GOOGLE_NATIVE_CLIENT_IDS`. |
| `NEXORA_PASSKEY_RP_ID`           | empty                   | WebAuthn relying-party id this build is associated with. Enables "Add passkey".  |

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
- **Voice notes.** Android declares `RECORD_AUDIO` (and `INTERNET`, which only the debug/profile manifests
  had); iOS uses `NSMicrophoneUsageDescription`. The permission is asked the first time the mic is used.
- **Passkeys.** Enrolment runs `POST /auth/webauthn/registration/options` → the platform sheet (`passkeys`
  plugin) → `POST /auth/webauthn/registration`, and is shown in Settings → Security only when
  `NEXORA_PASSKEY_RP_ID` is set and `/meta/config` reports `capabilities.webauthn` (About lists the same
  flag). It also refuses to start if the server's `rpId` differs from the define.
  **Sign-in** with a passkey is the second factor only, as on the web's `/login/mfa`: after the password
  (or Google/Apple) step answers `MFA_REQUIRED` with `webauthn` among the methods, the login screen offers
  "Use a passkey" → `POST /auth/webauthn/assertion/options {mfaTicket}` → the platform sheet →
  `POST /auth/webauthn/assertion`. The API has no usernameless flow, so there is no passkey button before the
  password. Hidden entirely when `NEXORA_PASSKEY_RP_ID` is unset.
  The platform authenticator will only create a passkey for a domain the app is associated with, so each
  deployment needs, outside this repository's mobile code:
  - **iOS:** the Associated Domains capability on the App ID and a `com.apple.developer.associated-domains`
    entry `webcredentials:<rp-id>` in `ios/Runner/Runner.entitlements`, plus
    `https://<rp-id>/.well-known/apple-app-site-association` listing `<TeamID>.com.nexora.nexoraMobile`
    under `webcredentials.apps`.
  - **Android:** `https://<rp-id>/.well-known/assetlinks.json` granting
    `delegate_permission/common.get_login_creds` to the app's package and signing SHA-256, and the API's
    `NEXORA_WEBAUTHN_ORIGINS` extended with `android:apk-key-hash:<base64url SHA-256 of the signing cert>`
    (Credential Manager reports that as the origin). Google Play services with a signed-in account is
    required on the device.
  - The API's `NEXORA_WEBAUTHN_RP_ID` must equal `NEXORA_PASSKEY_RP_ID`.
    None of this could be verified here: the repo serves no `.well-known` files and the default origins list
    only the web apps.

iOS minimum is 15.0 (Firebase's floor).

### What was verified, and what needs a device

Verified with fakes, with no live server:

- `flutter gen-l10n`;
- `flutter analyze --fatal-infos`;
- `flutter test --concurrency=2`;
- `flutter test integration_test -d flutter-tester`.

Not verified without devices and provider accounts:

- the real share sheet, haptics, gallery picker and document picker (caption files);
- the OS notification prompt and push delivery;
- `connectivity_plus` on hardware;
- HLS playback, and caption cues rendering over it.

No iOS or Android build was run for this change.

## Release builds

`.github/workflows/mobile-release.yml` builds signed store binaries on a `mobile-v<major.minor.patch>` tag or a
manual run (choose `both`, `android` or `ios`). The build name comes from the tag (or `pubspec.yaml` on a manual
run); the build number is the workflow run number. A platform whose secrets are not all set is skipped with a
notice, so the workflow does nothing until a store account is wired. It has not yet run against a real store.

- **Android** → signed App Bundle → Play **internal** track.
- **iOS** → release archive signed through the App Store Connect API key → uploaded to App Store Connect, where it
  appears in TestFlight after Apple's processing.

Repository secrets (Settings → Secrets and variables → Actions). Nothing here is ever committed; the workflow
decodes the files into the runner's temp directory and deletes them at the end of the job.

| Secret                         | What it is                                                                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`      | The **upload** keystore, `base64 -i upload.jks` (Play App Signing holds the app signing key)                                                                     |
| `ANDROID_KEYSTORE_PASSWORD`    | Keystore password                                                                                                                                                |
| `ANDROID_KEY_ALIAS`            | Key alias inside it                                                                                                                                              |
| `ANDROID_KEY_PASSWORD`         | Key password                                                                                                                                                     |
| `PLAY_SERVICE_ACCOUNT_JSON`    | Google Cloud service-account key JSON, invited in Play Console with release permission for this app only                                                         |
| `APP_STORE_CONNECT_KEY_ID`     | App Store Connect API key id                                                                                                                                     |
| `APP_STORE_CONNECT_ISSUER_ID`  | Its issuer id                                                                                                                                                    |
| `APP_STORE_CONNECT_KEY_BASE64` | The `.p8` file, `base64 -i AuthKey_XXXX.p8`. The key needs a role that can manage cloud signing certificates (Admin), because the archive uses automatic signing |

Repository variables:

| Variable                    | Required | Meaning                                                                                                                        |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `MOBILE_API_URL`            | yes      | `NEXORA_API_URL` for the release. Use a non-loopback HTTPS base URL without a trailing slash, credentials, query, or fragment. |
| `IOS_TEAM_ID`               | for iOS  | Apple Developer team id                                                                                                        |
| `MOBILE_REALTIME_URL`       | no       | `NEXORA_REALTIME_URL`; derived from the API when unset                                                                         |
| `MOBILE_WEB_URL`            | no       | `NEXORA_WEB_URL`                                                                                                               |
| `MOBILE_EXTRA_DART_DEFINES` | no       | Whitespace-separated `KEY=VALUE` pairs for the provider defines above (Firebase, Google, passkey)                              |
| `ANDROID_PACKAGE_NAME`      | no       | Default `com.nexora.nexora_mobile` (the `applicationId`)                                                                       |
| `PLAY_RELEASE_STATUS`       | no       | Default `draft`, which Play requires until the app's first review completes; then `completed`                                  |

Android release signing is read from the environment in `android/app/build.gradle.kts`
(`NEXORA_ANDROID_KEYSTORE_PATH`, `NEXORA_ANDROID_KEYSTORE_PASSWORD`, `NEXORA_ANDROID_KEY_ALIAS`,
`NEXORA_ANDROID_KEY_PASSWORD`). With those unset — a laptop, CI's size-budget build — release builds fall back to
the debug keys, which Play rejects. The workflow checks the bundle is not debug-signed before uploading. The
application id (`com.nexora.nexora_mobile`) and the iOS bundle id (`com.nexora.nexoraMobile`) must already exist
in Play Console and App Store Connect. `docs/operations/DEPLOYMENT.md` §7a has the same list next to the rollout
process.

## Architecture

- `lib/main.dart` builds one `Services` container and hands it to `NexoraApp`, which provides it through
  `NexoraScope`. `Services.create` takes optional fakes (HTTP client, secure store, push platform,
  connectivity, realtime connector) so tests exercise the real wiring.
- Routing (`lib/src/router.dart`) is a function of `SessionController.status`. The shell is a
  `StatefulShellRoute` with four branches plus the intercepted Create destination.
- `lib/src/theme/tokens.dart` mirrors `packages/design-tokens`, enforced by the drift test.

## Not yet built

- In-app camera capture. Passkey enrolment is built but off unless a build is associated with the relying
  party and the server reports `capabilities.webauthn` (see Passkeys above).
- Opening a link in the browser: links in posts and link cards copy to the clipboard, because `url_launcher`
  is not a dependency.
- Endpoints that would make these better, which the contract does not have yet:
  - server-side search for conversations by participant or title. `GET /messages/search` landed during this
    change and returns matching messages rather than conversations. Wiring it in as a "messages" section
    under the inbox filter is a follow-up;
  - a flag on `PostView` saying whether it is still inside its edit window;
  - an upload-progress-friendly resumable media ticket.
