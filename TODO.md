# Nexora — Development Status

Priority definitions and the quality gate: `docs/ROADMAP.md`.
Feature-level status: `docs/product/FEATURE_MATRIX.md`.

**Updated continuously.** A checkbox moves only with verified corresponding code and evidence.

## Resumed development (2027-01-02)

Source development resumed after the December 31 coding-cutoff checkpoint. The
[January 2 local-setup documentation commit](https://github.com/ankitraj6767/nexora/commit/2dc4d9a56b9567983841509ad310e782a5bbb1c7)
was verified on main: direct API contract run 733 passed, CI run 987 was pending when checked, and
Deploy run 846 was skipped. These observations apply only to that revision; they do not establish
current full CI, client acceptance or production readiness. The January 6 handoff target and separate
operator prerequisites remain tracked in the [handoff checklist](docs/operations/CLIENT_HANDOFF_2027-01-06.md).

Historical status (2026-12-25) · Focus at that checkpoint: **P0 launch stabilization and master requirements traceability;
provider credentials, exact-SHA CI, device/staging verification and legal review outstanding**

## Historical development freeze pass (2026-12-25)

The full 100-section master specification is tracked in
[`docs/MASTER_REQUIREMENTS_TRACEABILITY.md`](docs/MASTER_REQUIREMENTS_TRACEABILITY.md). The coding
cutoff was set for December 31, 2026; the client handoff target was January 6, 2027. Track all requirements, not
just the first-launch P0 subset. The [P0 acceptance evidence](docs/testing/P0_CROSS_CLIENT_ACCEPTANCE.md)
and [handoff checklist](docs/operations/CLIENT_HANDOFF_2027-01-06.md) distinguish code, executed
tests, explicitly later work, and external deployment prerequisites.

### Integrated during this pass

- [x] Public bilingual account-deletion guide and guest-access regression coverage.
- [x] Mobile account-deletion password recovery guidance and stale people suggestion handling.
- [x] Account-deletion claim/cancellation serialization and active-request uniqueness protection
      (V1083); exact migration/operator preflight is in the P0 acceptance document.
- [x] Mobile session and offline outbox isolation; web transient refresh failure handling.
- [x] Moderation release receipt and explicit enforcement confirmation; creator audience metrics
      distinguish unavailable values, bounded coverage and overlapping relationships.
- [x] Event invitation state for the visible attendee page; confirmed post-edit receipt refresh
      consistency.

These changes are present in main at
[`96bc1c12184cc8d59f4bd6a4b10444574c7775d5`](https://github.com/ankitraj6767/nexora/commit/96bc1c12184cc8d59f4bd6a4b10444574c7775d5).
The direct-push API contract passed and deployment was skipped. Full exact-commit hosted
[CI](https://github.com/ankitraj6767/nexora/actions/runs/51825335963) was still running when
this status was written. Targeted isolated development verification: 1,162 web unit tests,
164 admin tests, 109 Creator Studio tests, 74 Flutter tests with clean analyzer, and 31 backend
tests with all 76 migrations on a disposable PostgreSQL database. These are candidate test
results, not proof of full hosted E2E, provider delivery, real-device or production verification.

### P0 still in progress (do not mark complete without evidence)

- [ ] Complete exact-SHA hosted CI including the post-edit browser witness; investigate and
      fix real failures, do not loosen assertions.
- [ ] Enforce current search visibility and profile field privacy even while indexes lag.
- [ ] Protect native private offline caches and message-request handling across account
      transitions; verify all synthetic and real-device journey boundaries.
- [ ] Enforce terminal moderation appeals, reviewer context and role/receipt checks.
- [ ] Complete direct follow/friend/block/report/appeal browser journeys; verify actual
      realtime browser gateway and isolated PostgreSQL cases that baseline CI skipped.
- [ ] Verify messaging membership visibility, hidden history and notifications read-time
      privacy. Track concrete P1/P2 requirements in the master matrix, not as completed P0 work.
- [ ] Complete the manual deployment, provider, signing, staging restore, measured capacity,
      and legal gates during the separate operator handoff.

## This pass (2026-09-29)

Built in parallel workstreams, then verified together against a live stack. Migrations V1058–V1081 (V1061,
V1072, V1077, V1079, V1080 unused) applied cleanly to the local database.

### Built

- **Stories:** highlights (V1058), archive page, mention and poll stickers with voting and drag positioning,
  reactions and replies (replies are direct messages carrying a story reference), on web and mobile.
- **Graph and profile:** own muted/restricted/close-friends lists (V1059), profile Communities and Reels tabs,
  profile links (up to 5) and birthday with its own privacy setting (V1074), content languages and
  auto-translate preference (V1073) used as a soft boost in Discover.
- **Posts:** archive (V1060), GIF search and import behind `nexora.gif.provider` (SSRF-guarded to the
  provider CDN), GIFs in post and message composers, mobile image reorder, custom audience and draft
  attachments, in-player reel comments.
- **Communities, events, pages:** event discussion threads (V1062) with host notifications (V1075), pinned
  community posts (V1063), moderator removal of published community posts (V1078), page CTA and contact
  (V1064), web page insights, roles and edit.
- **Search:** events, videos and creators tabs, date/media/sort filters, trigram fallback (V1065), and
  `503 SEARCH_UNAVAILABLE` plus a status-page `search` flag and handle-prefix suggest fallback (RB-33).
- **Recommended posts:** a heuristic candidate pipeline (friends-of-follows, hashtags, communities,
  velocity) with safety, block, mute and diversity filtering; Discover falls back to the velocity window on
  failure. Not a model.
- **Caching:** profile projection, handle→id, unread counts and trending in Redis, per
  `docs/operations/CACHE_DESIGN.md`. Relationship, feed page and counter caches remain declared and unused.
- **Domain events:** `ProfileUpdated`, `ReportCreated`, `NotificationCreated`, `PostArchived`/`Unarchived`,
  `PostRemovedByCommunity`, `EventDiscussionPosted`; new consumers for post edits, audience changes,
  deletions, enforcement and account state; block fan-out to stories and group messages.
- **Admin:** case content preview, reviewer and escalation notes (V1066), message context for message
  cases, server-side queue filters with subject country/language (V1067), queue order fix (V1076 — IMMEDIATE
  now claims first; before, text sort put it last), per-user reports, content browse lists (V1081), daily
  volume series and an account-state rollup (V1068–V1069), flag targeting rules, incident log (V1070).
- **Creator studio:** comment moderation, engagement series (V1071), media library, profile, and a
  monetization readiness checklist that states monetization is not available.
- **Auth:** passwordless passkey sign-in with discoverable credentials on web and mobile.
- **Mobile parity:** presence, emoji picker, language and region, onboarding name/languages/communities
  steps, passkey sign-in, a connection banner on every route, offline message queue, cached inbox and
  notifications, editable privacy levels, and external links via `url_launcher` 6.3.2.
- **Web:** loading and error states on every route segment, an app-wide offline banner, onboarding languages
  step, and a branding check (`scripts/check-branding.sh`) wired into CI.
- **Infra and docs:** RB-32 (analytics salt rotation) and RB-33 (search unavailable), CACHE_DESIGN, COST_MODEL,
  LEGAL_REVIEW, seeds for communities/pages/events/stories, an opt-in compose `apps` profile, promtool,
  k6 and studio e2e CI jobs, a signed mobile release workflow and optional post-deploy staging E2E (both skip
  until their secrets exist).

### Defects found while verifying

- Moderation claim order sorted `escalation_flag` as text, so every ordinary case was claimed ahead of
  child-safety and terrorism cases (V1076).
- Mobile onboarding wrote `privacy.posts.default_audience`, which the server refuses, so the audience a new
  user chose was silently dropped. Now `privacy.content.default_post_audience`, with a regression test.
- Mobile privacy switches sent `YES`/`NO`, which the server rejects.
- The regenerated contract typed profile links with optional `url`; the web now uses `ProfileViewWithLinks`.

### Measured this pass

- `scripts/mvnq.sh install` → **BUILD SUCCESS**, **2,647 tests** (platform 540, api 2,100, realtime 7), 0
  failures, **0 compiler warnings**.
- Vitest → web **161**, admin **86**, creator studio **56**, all passing. `pnpm -r typecheck` and `lint` clean;
  `format:check`, `verify-format.sh`, `verify-routes.sh`, `check-branding.sh` pass.
- `apps/mobile` → `flutter analyze --fatal-infos` clean, **397 tests** passing.
- Live stack: migrations to V1081 applied; `verify-schema.sh` passes; `openapi.json` synced (405 paths) and
  `contracts check` matches the running API; all 262 web call sites resolve; `verify-all.sh` **27 suites,
  1,588 assertions, 0 failures** (oauth and delivery need provider mode).
- Not run: the new Playwright specs `apps/web/e2e/passkey-login.spec.ts`,
  `apps/admin/e2e/{case-panels,passkey-privileged}.spec.ts`, `apps/creator-studio/e2e/studio.spec.ts`;
  `ModerationQueueOrderDbTest` (needs a throwaway Postgres URL).

### Still not done — do not describe these as working

- Provider credentials (FCM/APNs, Google/Apple, Twilio/SNS, clamd, a GIF provider key), store accounts for
  `mobile-release.yml`, and staging for load tests S1–S3 and post-deploy E2E.
- Legal review (`docs/security/LEGAL_REVIEW.md`), and with it under-18 accounts in India/EU/UK and EU/UK launch.
- Translation: `translateAutomatically` is stored and shown, but nothing translates.
- Kafka, OpenSearch, module extraction, Kubernetes deployment: each waits for its documented trigger.
- Monetization: Phase 8.

## Previous pass (2026-09-28)

The open backlog was re-verified item by item against the code: 55 checkboxes below are now ticked with a
"Done (2026-09-28)" note naming the evidence, and 11 partial items carry a one-sentence "Remaining" gap. The
stack was booted and driven end to end, which found four defects no unit test had.

### Built

**Backend**

- Posts: poll vote/withdraw (`posts/web/PollController`), reposts and quotes, bookmarks, link previews
  (`LinkPreviewWorker`, V1039/V1044), scheduled posts (`ScheduledPostPublisher`), hashtag timeline
  (`HashtagController`), per-post impressions (`FeedImpressionWorker`, V1044), `PostDeleted` → `FeedPurgeHandler`.
- Comments: edit, pin, sort modes. Profiles: display-name change.
- Graph: invites (`socialgraph/domain/InviteLinkService`, V1041/V1042), friend-request notifications,
  `FriendshipRemoved` on unfriend with source-scoped timeline purge, keyset paging on graph lists (V1038),
  creator follower series (V1048), reaction actor paging (V1049).
- Feed: personalised ranking behind a flag, switched off by `PersonalisationGuardrailWorker` on regression (V1046).
- Messaging: voice notes, forwarding, multi-asset albums. Media: WebVTT captions (V1045, `WebVttParser`, HLS
  `SUBTITLES`).
- Moderation: transparency reports (V1043); staff browse in `ModerationConsoleController` (reports, decisions,
  cases by target, content lookup, staff-opened cases).
- Auth: phone-first registration and phone password recovery (`PhoneRegistrationService`, V1047); breached-password
  k-anonymity check (`BreachedPasswordCheck`).
- Privacy and analytics: GPC (`GlobalPrivacyControlSignal`), per-event `MinorEligibility`, analytics salt versioning
  (V1051), activation / feed CTR / time-spent rollups, admin dashboard series and `metricSources`.
- Export: media originals, multi-part archives (V1047), export-ready email and `DATA_REQUEST_READY`.
- Anti-spam (signup clustering, SimHash signals, link reputation, follow churn, trust levels), notification grouping
  and per-pair caps, runtime-config bounds, branded email templates.

**Web** — SSR/SEO (`sitemap.ts`, `robots.ts`, JSON-LD), `/join/[token]`, `/transparency`, saved, scheduled, polls,
comment pin/sort, data-saver, client analytics (`lib/analytics` via the same-origin `api/analytics` route). 2225
catalogue keys in en and hi.

**Mobile** — passkey enrolment (behind `NEXORA_PASSKEY_RP_ID`), appeal form (`standing_screen.dart`), join and
invites screens, data-saver, analytics (`analytics_service.dart`), l10n at 1521 keys in en/hi/ar (Arabic falls back
to English on 3 placeholder-only keys), frame-budget test (`integration_test/feed_scroll_perf_test.dart`).

**Admin** — moderation browse, transparency reports, feed experiments, dashboard series, announcements, approvals,
data requests.

**Creator Studio** — follower series (V1048) and per-post impressions on the overview, audience and content pages.

**Infra and security** — non-owner database role (V1050, `DatabaseRoleCheck`; verified live: `nexora_api` gets
`permission denied` on `UPDATE`/`DELETE` of `security_audit_event`); off-account audit archive (V1052,
`AuditArchiveSealer`, `AuditSealVerifier`, `terraform/modules/audit_archive`); `SecretBox` keyring and
`SecretReencryptionWorker`; read-replica routing (`platform/persistence/routing`, off unless
`NEXORA_DB_REPLICA_URL` is set); backups (`terraform/modules/backup`, `modules/alarms/backup.tf`,
`scripts/dr/restore-drill.sh`); CI gains Trivy container scanning, kubeconform and web bundle budgets.

### Defects found by booting and running

1. **The API did not start.** Two beans named `InviteService` (communities and socialgraph) collided. The
   socialgraph one is now `InviteLinkService`.
2. **Poll vote and withdraw reported stale `totalVotes`.** The counters are native updates, so the response read a
   pre-update entity. Fixed with flush/clear and a re-read; `PollVoteResponseTest` pins it.
3. **`posts_hashtag.post_count` never incremented at publication.** The JPA-deferred span INSERTs were not flushed
   before the JDBC `INSERT … SELECT` that counts them. Fixed with a flush in `PostService`.
4. **`FlagStore` skipped the first row of both loads**, so `communities.enabled` was missing from `GET /flags`.

Also: migrations V1042–V1044 were renumbered to V1041–V1043 to close a gap, and `.env.example` parity was restored
for 16 audit-archive and analytics-salt variables.

### Measured this pass

- `scripts/mvnq.sh clean install` (backend tests) → <<MEASURED>>
- DB-backed tests → <<MEASURED>>
- `scripts/verify-all.sh` → <<MEASURED>>
- Playwright: `apps/web` → <<MEASURED>>; `apps/admin` → <<MEASURED>>
- `apps/mobile` (`flutter analyze`, `flutter test`) → <<MEASURED>>

### Still not done — do not describe these as working

- **Load tests S1–S3**: need a deployed staging topology. Only a local smoke-harness run exists
  (`docs/operations/load-results/2026-09-27-local-smoke.md`), so no capacity claim can be made.
- **Provider credentials**: FCM/APNs, Google/Apple, Twilio/SNS and a clamd deployment. The code is done and runs
  against local stand-ins.
- **Legal review** items, and with them under-18 accounts in India/EU/UK and a public EU/UK launch.
- **Kafka, OpenSearch, module extraction, Kubernetes deployment**: each waits for its documented trigger. The
  manifests are validated in CI and not deployed.
- **Monetisation**: Phase 8, after product-market fit.
- **Flyway still runs inside every service**, so each task still holds the owner credential. It needs a one-off
  migrate task (`docs/operations/DATABASE_ACCESS.md` §2.5).
- **Read replica**: `PrincipalLoader` must read on the primary before a replica is enabled.
- **`AnalyticsEventStore.dropPartitionsBefore` still issues `DROP TABLE`.** Nothing calls it.
- **`smoke-moderation.sh` isolation defect**: not root-caused (see the entry below).
- **Deliberate, not pending**: IP columns stay `varchar(45)` rather than `inet`; `webauthn4j` stays pinned at 0.30.3
  (Jackson 2); `RegionalPolicyResolver` has no geo-IP source because there is no lawful one.
- Smaller open items are listed below with their exact remaining gap: counters computed live, `UserUnblocked` has
  no consumer, block fan-out beyond feed and notifications, `ADMIN_STAFF_CREATE`/`DISABLE` routes, passkey-only
  admin paths without an automated test, trending never observed non-empty, `conversationProbability`, feed
  composition share and video watch time, sitemap shards, LCP/CLS/INP and APK size in CI, a negative
  authorization job, web unit tests and axe.

## Previous pass: the web app reaches launch scope, and seven defects only a browser could find

Every launch-scope flow in brief §72 now has a working web surface backed by the real API, and the whole stack
was booted and driven end to end — which is how seven defects that no previous pass could see were found. Four
of them would have broken launch outright.

### P0 defects found and fixed

- **Every web user shared one IP address.** The BFF calls the API server-side, so the API's peer was the Next.js
  server: one `signup.ip` bucket of **3 per hour for the whole web app**, one `login.ip` bucket, one `/24`.
  `TrustedClientAddressFilter` (platform) now honours `X-Nexora-Client-Ip` / `X-Nexora-Client-User-Agent` only
  alongside `X-Nexora-Edge-Secret` (constant-time compare, IP literals only, header stripped downstream,
  placeholder or short secret refused in staging/production). All three Next apps send it via `lib/edge-core.ts`,
  and web issues a random `nx_did` device cookie so sign-ins stop looking like new devices. New env:
  `NEXORA_EDGE_BFF_SHARED_SECRET`, `NEXORA_CLIENT_IP_HOPS`. `ForwardedHeaderFilter` is now explicitly ordered —
  as a bare bean it ran after Spring Security. Verified by curl: asserted addresses get separate buckets; a spoof
  without the secret is metered as one client and hits 429 on the fourth signup.
- **The first notification-preference change of every account returned 500.** `NotificationPreferences.with`
  copied with `new EnumMap<>(map)`, which throws on an empty non-EnumMap — i.e. every uncustomised account.
  `NotificationPreferencesTest` pins it.
- **Photo alt text and post attachments were silently reverted.** The media worker holds the asset across a
  multi-second decode and then saved the whole stale row. The composer posts as soon as an upload completes, so
  this was the common case. `MediaAssetEntity` is now `@DynamicUpdate`; `smoke-media.sh` asserts both survive.
- **A revoked session produced `ERR_TOO_MANY_REDIRECTS`.** The layout redirected to `/login`, which saw the stale
  cookie and bounced back. A 401 now goes through `/session/expired` (clears cookies); other errors reach the new
  `app/error.tsx` instead of signing people out during an outage.

### Other defects

- A TOTP replay inside the current window made `MfaService` refuse **recovery codes** too.
- All three API clients reported a bodiless `202` (forgot-password, resend) as "could not reach Nexora".
- The recommender kept suggesting people the viewer had just followed, and a dismissal under "People you may
  know" left the same person under "Creators to follow". The read path now drops followed/friended candidates
  against the live graph, and dismissals apply across every domain of the same entity type.
- `minio/minio` and `minio/mc` no longer pull from Docker Hub, so `dev-up.sh` failed on a fresh machine.
  Compose now uses `pgsty/minio` / `pgsty/mc` (community builds of the same AGPL source; local only).
- `smoke-social.sh` still asserted `STORY` reactions were 501 after they shipped.

### Web surfaces added (all against existing or new API routes, none stubbed)

- Auth: `/forgot-password`, `/reset-password`, `/recover` (both previously linked from emails and 404),
  `/login/mfa` (authenticator code, recovery code, **passkey**; ticket in an httpOnly `nx_mfa` cookie), resend
  verification code, and registration now collects **country** and sends the browser's timezone/locale instead
  of hardcoding `IN` / `Asia/Kolkata` for everybody.
- Settings: **Security** (password, TOTP enrol/disable with shown-once recovery codes, passkeys add/remove,
  email change, step-up prompts that retry the action), **Devices** (sessions, revoke, sign-in history),
  **Notifications**, **Language and region** (new `GET/PATCH /users/me/preferences`; region deliberately
  read-only), **Appearance** (server-rendered `data-theme`, no flash), **Account standing** (strikes,
  restrictions, decisions, appeals).
- Photos: composer upload straight to storage with progress/cancel/retry/reorder/alt text and a session draft;
  post galleries; **avatar and cover images** (new `avatarMediaId`/`coverMediaId`/`clear*` on the profile PATCH,
  attached through `MediaAccess` so another account's asset is a 403; `ProfileView.avatar`/`cover` additive).
- Messaging: photo attachments, rendered attachments, reactions.
- Events: edit (with `relocate` derived from venue changes), invite friends (receipt reports a count only),
  co-host appoint/remove/step-down.
- `app/not-found.tsx`, `app/error.tsx`; enforcement and security notifications link to their screens.

### Measured this pass

- `scripts/mvnq.sh clean install` → **BUILD SUCCESS**, **1340 tests** (platform 421, api 919), **0 warnings**.
- `scripts/verify-all.sh` → **25 suites, 1154 assertions, 0 failures** (including realtime across two processes).
- `apps/web` Playwright → **160/160** (desktop + Pixel 7); `apps/admin` → **11/11**.
- `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `verify.sh`, `verify-routes.sh` → all pass.
  `openapi.json` synced from the running API (`sync-openapi.mjs --check` clean).

### Measured after the provider pass (2026-09-27)

- `scripts/mvnq.sh clean install` → **BUILD SUCCESS**, **1387 tests** (platform 441, api 946).
- `scripts/verify-all.sh` → provider mode **28 suites, 1302 assertions**; log mode **26 suites, 1226
  assertions** (oauth and delivery need the mocks); 0 failures in both.
- `apps/web` Playwright → **188/188** (desktop + mobile viewport); `apps/admin` → **11/11**.
- `apps/mobile` → `flutter analyze` clean, **91 tests**, iOS simulator build launches. No Android SDK here.
- Found and fixed while verifying:
  - **Every `@Scheduled` worker shared one thread.** With virtual threads on, Boot's `SimpleAsyncTaskScheduler`
    runs all fixed-delay tasks on its single scheduler thread, so a ~35 s search reconciliation held up the
    notification delivery worker and the outbox drain. `platform/scheduling/SchedulingConfiguration` supplies a
    4-thread `taskScheduler` (`nexora.scheduling.pool-size`).
  - Session `auth_methods` / JWT `amr` order came from `Set.of`, randomised per JVM start; two-factor sign-ins now
    record first factor then second (`LoginService.factors`).
  - Smoke suites that assumed an empty database or an idle machine: event discovery now follows the cursor, and
    delivery checks poll until rows settle instead of sleeping. Four web e2e tests waited on optimistic UI
    rather than the save behind it, or asserted pre-provider copy; each now waits for the real outcome.

### Still not done — do not describe these as working

- **Video** (posts, stories, reels): done on web — ffmpeg HLS ladder + poster (`VideoProcessingWorker`), signed
  HLS playlists (`HlsService`), hls.js player. Needs ffmpeg in the image that runs it (the distroless API image has
  none); without it `/meta/config` reports `videoUpload=false` and uploads answer 501. No captions track yet.
- **Push, email, SMS, Google/Apple sign-in**: implemented end to end and verified against local stand-ins
  (Mailpit, `scripts/dev/mock-push-provider.py`, `scripts/dev/mock-oauth-provider.py`). Each turns on when its
  credentials are set (see `.env.example`); until then the UI hides or disables it. Not yet exercised against
  the real Google/Apple/Twilio/FCM/APNs endpoints.
- **Web realtime**: done — `/api/realtime` relays the gateway as SSE (token stays server-side); conversations and
  the notifications badge update live, falling back to polling when the gateway is unreachable.
- **`COMMUNITY`-visibility events**: done — the create form offers `COMMUNITY` with a picker over the host's
  memberships (preselected from "Create an event" on the community page), and the community page lists its
  upcoming events.
- **QR code** for TOTP enrolment: done — encoded in the browser (`qrcode-generator`, zero deps), never by a remote
  service; e2e decodes it with an independent decoder and checks it carries the setup key.
- **Mobile**: done — push registration, phone and Google/Apple sign-in, phone and connected-account
  settings, video upload and HLS playback. Needs devices and provider accounts to exercise end to end; see
  `apps/mobile/README.md`.
- **Translations**: language can be chosen, but screens outside the existing en/hi catalogue are English.
- Load tests S1–S3, legal review, and container scanning remain open exactly as listed below.

## Previous pass: a 501 that was correct, a 501 that was not, and a module that published no port

Six gaps closed and one instruction in this file found to be **wrong** — following it would have introduced a
bug rather than a feature, which is a new category for this document and the item worth reading first.

### `main`'s lint was red, and so was its format check

Two CI gates were failing on `main` before this pass, neither previously recorded.

`pnpm -r lint` failed on `apps/web/src/lib/byline.ts:59`
(`@typescript-eslint/prefer-nullish-coalescing`), untouched by this pass and failing since the commit that added
it. And `pnpm format:check` — which CI runs, and which fails on _any_ unformatted file — was failing on three
documents: `docs/api/API_SPEC.md`, `docs/security/PRIVACY_MODEL.md` and
`docs/architecture/MODULE_BOUNDARIES.md`. All three were small (3–6 lines each) and all three are now formatted.

That makes **six** instances of the pattern this file keeps recording — "HEAD did not compile", "the API did not
boot", "`verify.sh` was failing", "the JUnit suite was failing", and now lint and formatting. Every one was found
by running the thing, never by reading.

Worth recording one methodological trap, because it produced a wrong answer mid-pass and nearly got committed:
checking whether a file was already unformatted by copying it to `/tmp` and running Prettier there is **invalid**.
Prettier resolves its configuration from the file's path, so a copy outside the repository is checked against
default options rather than this repo's (`printWidth: 100`, single quotes), and three files came back "clean at
HEAD" that were nothing of the sort. The correct form is
`git show HEAD:path | prettier --stdin-filepath path`, which keeps config resolution honest.

The fix is not the one the rule suggests. `||` was deliberate there: the left side is
`post.authorDisplayName?.trim()`, and an **empty** display name must fall back to the handle, which `??` does not
do. Swapping the operator to satisfy the linter would have silently started rendering blank bylines. So the
values are normalised first — `usable()` collapses absent and blank to `undefined` — after which `??` is the
correct operator rather than merely the permitted one.

Also corrected there: the file claimed the helper "is covered by a test". It is not, and there is nowhere for
such a test to live — `apps/web` has no unit-test runner at all, only Playwright. Claim removed rather than
quietly deleted, and the gap is listed under P1 below.

### `ReactionTarget.SHORT_VIDEO` — this file told the next engineer to write a bug

The previous edition said of `STORY` and `SHORT_VIDEO`: "Each becomes a new `ReactableTarget` implementation when
its module lands." For `STORY` that was right. For `SHORT_VIDEO` it is **wrong**, and the `shortvideo` module has
landed, so the instruction was live.

A short video is a surface over a companion post. `ShortVideoView` carries `postId` and its own javadoc says why
— "the client uses `postId` for comments, reactions, bookmarks, reposts and reporting" — and
`ShortVideoProjector` reads both `reactionCount` and `viewerReaction` off that post. A reaction stored under
`SHORT_VIDEO` would land in `reactions_counter_shard` under a key the projector never reads, so the player would
show the reaction succeed and then render the count as **zero**, and the reactor's own state as unset. Two places
for one video's reactions, disagreeing.

So reacting to a short video already works, through the post. The `501` on
`PUT /reactions/SHORT_VIDEO/{id}` is correct and now documented as permanent rather than pending, and
`ReactionTargetCoverageTest` has a test whose only job is to fail if somebody adds the resolver.

The enum value stays in the schema. Dropping it means a `CHECK` change on `reactions_reaction` to delete a value
no route has ever accepted — migration risk bought for tidiness.

### `STORY` reactions, where the missing piece was a column rather than a module

The same entry was right about stories, and the blocker was narrower than "no owning module": `stories` has
existed for several passes. `ReactableTarget.adjustCounter` is not optional — every resolver must keep a cheap
count on the content row so that projecting a set of frames does not sum shards per frame — and
`stories_story` had no column to put it in.

`V1025` adds `reaction_count` with a non-negative `CHECK`, and the repository's delta uses
`GREATEST(0, …)`: without the clamp an accounting mistake would make the constraint reject the **un-react**, so
the reader could not remove their own reaction until somebody repaired the row. Clamping keeps the control usable
and leaves the drift visible to `ReactionCounterReconciliationWorker`, which reports rather than repairs.

`StoryReactableTarget` reuses `StoryVisibility.decide` rather than re-deriving anything, so a story reaction is
gated by the same algorithm as a story read. The inherited consequence worth stating: **an expired story cannot
be reacted to**, and the refusal is `STORY_EXPIRED` rather than `STORY_NOT_FOUND` — a story is watched briefly
and then gone, so a late tap is the normal way the race arrives, and a client that receives `STORY_EXPIRED` can
say so where one receiving a `404` would retry.

`StoryView` gains `reactionCount` and `viewerReaction`. `reactionCount` is **not** author-gated, unlike
`viewCount` directly beside it, and the asymmetry is the point: a view is passive and reveals the watcher's
attention, whereas reacting is a deliberate act.

Also corrected: `MODULE_BOUNDARIES.md` and `ERD.md` both listed a `stories_reaction` table. **No such table has
ever existed** in any migration — it was aspirational in the documents, which is exactly the ambiguity `V1015`
was written to remove for messages.

### `reactions` published no `api` port, and the arch test caught the fourth offence

Wiring the story projector failed `ModuleBoundaryArchTest$ApiOnly`, correctly. Its message says not to append to
`KNOWN_NON_API_IMPORTS`, which "is a record of debt being paid down and not a list to append to" — and the three
entries already there carried the note "a domain service as a collaborator; `reactions` publishes no api port at
all."

So the port got written instead. `reactions.api.ViewerReactions` publishes the one batched read that `posts`,
`comments`, `messaging` and now `stories` all wanted, and **three debt entries were deleted** rather than a
fourth added. The distinction that made it worth doing: a `domain` import handed each caller the whole write
path, so a content module that asked to render a page received `react` and `unreact` with it, and nothing but
habit stopped one module mutating another's aggregate.

### `safetyPenalty` was a literal zero, so labelling a post did not reduce its reach

Of the four dead ranking terms, this is the one with real data behind it. `CONTENT_LABEL_SENSITIVE` and
`CONTENT_LABEL_AGE_RESTRICTED` changed how a post was **rendered** — a click-through warning — and had no effect
on where it placed. A reviewer could label a post sensitive, watch the case close, and it carried on leading the
feed, which is most of what labelling something sensitive is supposed to mean.

`FeedService.rank` now loads labels for the candidate set in one batched call, and the reason it does not reuse
hydration's load is ordering: hydration runs **after** ranking, so by the time `PostService.project` reads labels
the page order is already decided.

Two deliberate restrictions. The ranker sees only the two labels that leave content **visible**, through a
narrow `FeedRanker.Safety` record — `hidesContent` and `blockedRegions` are dropped before they reach it, because
withholding is the privacy gate's decision and a ranker that also acted on them would be a second, weaker place
deciding what a viewer may see. And the magnitudes are 0.5 and 0.8, not 1.0: `safetyPenalty` ships at weight
**3.0**, larger than the maximum of any positive term, so returning 1.0 for a single label would place the post
below every unlabelled one under all circumstances — removal by another name, which is not what a label means.

**What is still missing is the driver this term was designed for.**
`DecisionEntity.Action.CONTENT_REACH_LIMIT` exists _only_ to be a ranking penalty — `EnforcementService`
deliberately writes no safety label for it and points at this term by name — and it remains unreachable, because
a reach-limit decision leaves no row keyed by content id, only a `moderation_decision` row hanging off a case. It
needs a port on `moderation`, not a change to the ranker. Listed under P1.

### The other three ranking terms stay zero, and now say what is actually missing

They previously said "needs a model", which is too vague to act on and in two cases simply untrue. Each now names
the empty table:

- **`userInterest`** — two independent gaps, both empty tables rather than absent models. `profiles_interest` has
  a seeded topic vocabulary and **no writer** (there is no onboarding service in the backend at all), posts carry
  no topic assignment, and the nearest real signal, `posts_hashtag_follow`, has no writer either. A tag-overlap
  term would compute the overlap of two permanently empty sets — which would have looked like personalisation
  while being identically zero, and no metric would have revealed it.
- **`conversationProbability`** — nothing records reply _outcomes_, so there is neither training data nor a
  heuristic: `feed_seen_marker` holds impressions with deliberately no dwell time, `feed_negative_signal` is
  negative-only, and `analytics_event` has no user id by design.
- **`spamPenalty`** — no scorer exists to read. `TriageScorer.Signals.subjectRiskScore` is fed a literal zero by
  its own only caller for the same reason, `security_signal` has no Java at all, and `TrustLevel` is carried in
  the viewer's token so an author's is not readable.

Leaving three terms at zero after being asked to implement four is the honest outcome, and the ranker's own rule
is the argument: a plausible-looking number from a made-up model is the worst option available.

### Four smaller gaps, all of the declared-and-inert shape

- **A deliberate unfriend published nothing.** `FriendshipRemoved` was emitted only by the block cascade and had
  **no consumer at all**, while `FeedRelationshipPurgeHandler`'s own javadoc claimed "`FriendshipRemoved` is what
  purges those, and it is handled on its own." Now published with `cascaded = false` and consumed, purging
  `Source.FRIEND` rows in both directions. Scoped to `FRIEND`, and the pair that makes that load-bearing: two
  accounts can be friends **and** follow each other, so an unscoped delete would strip posts the surviving follow
  edge is still entitled to deliver.

  It deliberately does **not** skip `cascaded = true`, even though `UserBlocked`'s unscoped purge is a superset.
  Skipping would make this handler's correctness depend on a _different_ outbox row having drained — and
  `UserBlocked` can exhaust its retries into `platform_dead_letter_event` while this one succeeds, leaving the
  timeline of somebody who has just blocked a harasser untouched by way of a branch that read like a saving.

- **The friend-request notification could not be acted on.** The event carries `requestId` and the handler
  dropped it, so the one tray row with accept/decline buttons could only link to a profile. Now carried in the
  payload — and **not** in `targetId`, which is the tempting fix: stage 2 suppresses duplicates on
  `(recipient, category, actor, targetId)`, so keying on the request would make a cancel/resend loop append tray
  rows indefinitely, and cancelling deliberately starts no cooldown.
- **`RelationshipLabel.REQUESTED` was unreachable.** Declared, with no branch producing it, so a profile the
  viewer had already friend-requested reported `NONE` and rendered "Add friend" — which then failed as a
  duplicate. Fixed as both halves at once, because the label alone is not enough: cancelling needs the request's
  id and accepting an incoming one needs that row's id, so `ProfileView` carries both. `apps/web` dropped from
  three calls to one and lost a real `limit=100` ceiling.
- **`REQUESTED` sits below every settled edge**, which is the only interesting decision in it: a pending row
  between two accounts who are already friends is stale rather than a state, and "Requested" on a friend's
  profile would hide the friendship behind a button that does nothing.

### Measured this pass

- `scripts/mvnq.sh clean install` → **BUILD SUCCESS**, **0 `[WARNING]` lines**. Test counts below.
- `pnpm -r --parallel typecheck` → all 9 projects, **exit 0**.
- `pnpm -r --parallel lint` → **exit 0** (was failing on `main`).
- `pnpm build:packages` → contracts regenerated by the real generator; `openapi.d.ts` moved by exactly the
  4 lines the two new `ProfileView` fields imply.

### Not verified here, and therefore not claimed

Docker is unavailable, so no smoke suite, no `verify-schema.sh`, and **no boot**. Specifically unexercised:

- **`V1025` has never run.** `ALTER TABLE stories_story ADD COLUMN`, its `CHECK`, and the
  `GREATEST(0, reaction_count + ?)` update are reviewed and not executed.
- `PUT /api/v1/reactions/STORY/{id}` end to end, and `findPendingBetween`'s JPQL.
- **`openapi.json` was hand-extended rather than synced**, because `sync-openapi.mjs` needs a booted API. The two
  properties were inserted in the exact shape springdoc emits for a `UUID` record component, with the sync
  script's own canonical formatting reproduced — but `pnpm --filter @nexora/contracts check` against a live API
  is what would prove it, and that has not run.
- The new `feed → moderation` read against a real `moderation_safety_label` row.

## Previous pass: an audit flag that audited nothing, and one unwritten column that disabled two controls

Four gaps closed. Three were declared-and-inert in the way this file keeps recording; the fourth was a delete
that removed more than it should.

### `@RequiresPermission(audited = true)` was decorative on roughly forty routes

The annotation's own javadoc admitted it — "do not read a `true` here as evidence that an action is audited" —
which is an unusual thing for a security annotation to have to say about itself. Nine routes wrote a row through
`AdminAuditTrail`. The rest — every contact read, audit search, flag rollout, block, account deactivation, media
delete — wrote nothing. `security_audit_event` was append-only, hash-chained, partitioned, verified daily, and
largely empty.

`AuditEnforcementInterceptor` closes it, and the two guarantees it offers are **not** the same strength. That
distinction is now written on the annotation rather than glossed:

- a handler writing through `AdminAuditTrail` gets the **same-transaction** guarantee — those methods run
  `Propagation.MANDATORY` and throw `AUDIT_WRITE_FAILED`, so an unauditable action does not take effect;
- a handler writing nothing gets a **backstop**: an access row recorded after the response. An interceptor runs
  outside the handler's transaction, so by `afterCompletion` the commit has already happened and there is nothing
  left to roll back. It cannot offer more than this, and claiming otherwise would be the same category of
  overstatement the flag was already making.

What it does buy is that an audited route can no longer succeed leaving nothing behind, and the gap between
"recorded properly" and "recorded by the backstop" is a metric
(`nexora_audit_enforcement_total{outcome}`) rather than a guess. Refused and failed requests are deliberately
**not** recorded: a row per `403` would let an unauthenticated scan of an admin path grow the one table nobody,
including `SUPER_ADMIN`, may delete from.

### One unwritten column had disabled two separate controls

`identity_user.country_code` has existed since `V1002` and **nothing ever wrote it**. Both features that depend on
it were therefore inert, and neither looked it:

- `moderation_safety_label.blocked_regions` was populated by `GEO_RESTRICTION`, carried on `ContentSafety.Label`,
  documented as "ISO country codes the item is withheld in" — and every translation into
  `privacy.api.ContentLabel` dropped it. A reviewer could act on a legal demand, watch the case close, and the
  content stayed visible in the restricted jurisdiction.
- `EvaluationContext.countryCode` targets feature flags by country and its javadoc correctly says the value comes
  "from the account, never from a header". It came from a column that was always null, so a country-targeted
  rollout matched nobody.

Registration now accepts an optional ISO-3166 alpha-2 country. Additive, so every existing client keeps working.
When supplied it **decides the privacy region** rather than accompanying it, and that is the part worth arguing
for: a self-declared region with no cross-check is an opt-out from the strictest defaults, so an account in
Germany could declare `ROW` and receive legitimate-interest analytics defaults instead of GDPR opt-in ones.
`CountryRegions` closes that, in the direction that collects less.

The geo rule lives on `ContentSafety.Label` as `withheldIn` / `withholdsFrom` — one definition, not four, because
a geo rule implemented in `posts`, `stories`, `comments` and `search` separately is one that will eventually
differ in one of them. The viewer's country rides on `NexoraPrincipal`, which is already loaded and cached once
per request; `CachedPrincipal`'s own comment had documented adding a field as rolling-deploy safe, and this is
the field it was anticipating.

**An unknown viewer country withholds.** Stated plainly because it is the design decision: serving content under a
legal restriction to a reader we cannot place is worse than over-restricting one we can't. The codebase already
resolves the same tension the same way — `RegionalPolicyResolver` falls back to the strictest profile, and
`EnforcementService.labelsFor` treats an unreadable label table as "hidden". The cost is real: until a country is
populated, a geo restriction behaves like a removal. The fix for that is to populate the country, not to loosen
the gate. An empty `blockedRegions` short-circuits first, so non-geo labels are unaffected — without it,
fail-closed would have hidden every sensitive or age-restricted item from every anonymous reader.

### Unfollowing someone removed posts they had not shared with you

`FeedRelationshipPurgeHandler` called the unscoped `deleteByViewerAndAuthor`, which removes **every** row by that
author regardless of how it reached the timeline. So unfollowing somebody also stripped their posts that had
arrived through a shared community, or through a page the viewer still follows — memberships the viewer never
touched. The symptom is a community timeline quietly missing one member's posts, with no action that explains it,
until they post again.

`TimelineEntryEntity.Source`'s own javadoc had already specified the correct behaviour — "the purge path removes
rows by source when a relationship ends" — while the purge path did not do it. Now scoped to `Source.FOLLOW`. A
block stays unscoped deliberately, because a block severs every path, and three tests pin the difference so the
two cannot be collapsed.

### Reaction counter reconciliation, which had been refused for a good reason

`ReactionCounterStore` ended with "Reconciliation is deliberately absent", explaining that a draft had been
written in SQL as `abs(hashtext(actor_id::text)) % 16` — a different function from `shardFor`. It would have
produced correct totals while placing counts on shards the write path never touches, so a later decrement from
Java would hit a shard that had never been incremented, clamp at zero under `GREATEST(0, …)`, and the count would
drift **down** for ever. Nothing would have looked wrong until then.

So the worker reads reaction rows and buckets them with the **Java** function in application code, and compares
**per shard as well as per total** — a per-total check alone passes on exactly the wrongly bucketed data that
draft would have produced. It **reports and does not repair**, which is what `TODO.md` asked for: these counters
are written in the same transaction as the reaction row, so disagreement means something broke rather than
something lagged, and hourly silent correction would destroy the only evidence of the cause.

### Also fixed: the age-band default, in the second place it lived

The previous pass corrected `AccountDirectoryService.toAccount`, which mapped a null `age_band` to
`ADULT_18_PLUS` while `PrivacyDecisionServiceImpl` and `ConsentPurpose.availableTo` treat unknown as a minor.
`PrincipalLoaderImpl` had the same permissive default and was missed. That is the argument for the two agreeing:
the disagreement resolved in favour of collecting more data about somebody whose age we do not know. Dead code
today — the column is `NOT NULL` with a `CHECK` — which is exactly why it survived one round of fixing.

### Measured this pass

- `scripts/mvnq.sh install` → **BUILD SUCCESS**, **1285 tests, 0 failures** (`platform` 414, `api` 871), **0
  `[WARNING]` lines**. Baseline before this pass: 1248.
- `scripts/verify.sh` → **12 checks passed**.
- `scripts/verify-routes.sh` → inventory matches; no route changed (the country is a body field).
- `scripts/verify-format.sh` → formatting is idempotent.

### Not verified here, and therefore not claimed

Docker is unavailable in this environment, so no smoke suite, no `verify-schema.sh`, and **no boot**. Specifically
unexercised:

- every new SQL statement: `deleteByViewerAndAuthorAndSource`, the reconciliation worker's three queries, and the
  fallback audit insert through `recordAuditedAccess`;
- the audit backstop end to end — that an audited route with no purpose-built write leaves a row, and that the
  hash chain still verifies with those rows in it;
- the `CachedPrincipal` format change against a live Redis holding entries written by the previous release. The
  short-entry-reads-as-a-miss behaviour is the documented design and is **reasoned about, not observed**;
- geo-blocking against a real `blocked_regions` value.

No migration was added, so the schema is unchanged.

## Previous pass: two notification categories that nothing produced, and a retention promise with no job

Five gaps closed, all of the same shape this file keeps recording — a mechanism that exists, is documented, is
reachable, and does nothing. Plus two genuine defects found while closing them.

### `SECURITY_ALERT` and `ENFORCEMENT_NOTICE` had no producer

Both categories were catalogued, both were exempted from every notification preference and every per-pair budget
so they could not be muted, both had a dedicated tab in the client, and **neither was ever written by anything.**
The security tab was real and permanently empty.

That is the worst shape for a control of this kind, because the absence is indistinguishable from "nothing has
happened to your account" — which is precisely the reassurance it must not give for free. Every step an attacker
with a stolen password takes is silent to the owner unless something tells them.

- **`auth.api.SecurityEvents.AccountSecurityChanged`**, published from six places: password change, password
  reset, new-device sign-in, second factor added (TOTP **and** passkey), second factor removed, recovery codes
  regenerated, primary email changed, other sessions signed out.
- **`moderation.api.ModerationEvents`**, published from `EnforcementService.apply` and `reverse`. Enforcement was
  silent: content vanished, strikes accumulated, features stopped working, and nobody was told. This also wasted
  the appeal mechanism outright — `moderation_enforcement.appealable` has always been written, and nothing
  carried that fact to the person entitled to use it.

Both go through the outbox rather than calling `notifications` directly, so a notification failure cannot fail a
password change or a moderation decision, while the alert is durable the instant the change is.

Payloads carry a `Kind` or an id and **no free text, no addresses, no device details, no reviewer identity**. A
notification row outlives the session it describes and lands in the subject's data export.

### `Notify.system` had no idempotency guard at all, and the guard looked deliberate

Found while wiring the above. `NotificationService.notify` ran its duplicate check under
`if (actorId != null && ...)`, and `NotificationRepository.exists` compares `n.actorId = :actorId` — which in SQL
is never true for a null actor. So the check was skipped for exactly the notifications whose version of it would
not have worked anyway.

Delivery is at-least-once. **Every system notification was therefore duplicated on redelivery** — event reminders
and page-verification decisions, both shipped. Fixed with `existsSystemNotification` (`IS NULL` in the query, not
a parameter, so the distinction cannot be re-collapsed by passing null to the wrong one).

The security alerts key their duplicate guard on the **outbox row id**, not the account. With the account as the
target, the _second_ alert an account ever received would be suppressed as a duplicate of the first — so a
password change followed by a factor removal would show only the password change, losing the half that indicates
a takeover in progress.

### Partitions were created and never dropped, while two documents published retention figures

`PartitionProvisioningWorker` creates months ahead. Nothing had ever removed one. So
`PRIVACY_MODEL.md` §7's "13 months, partition-dropped monthly" named an `AnalyticsPartitionWorker` that did not
exist, and `AnalyticsEventStore.dropPartitionsBefore` was written, indexed for, and called by nobody.

`PartitionRetentionWorker` closes it, with the policy transcribed from §7 rather than invented here.
`security_audit_event` is listed as `NEVER` rather than omitted — its retention is 3–7 years and the document
gates deletion on archive confirmation against a sealed bucket that does not exist, so a number there would be a
timer that erases the only copy of the audit trail. `PartitionRetentionWorkerTest` fails the build if a
partitioned table has no explicit policy, and has a test whose only job is to be deliberately deleted before the
audit log can be put on a timer.

The outbox drop is **guarded on unpublished rows** — a partition holding unpublished events is skipped, because
dropping it destroys queued fan-out with no error anywhere and the symptom weeks later is a post missing from
some followers' timelines.

### The audit chain verifier was a button, not a control

`POST /admin/audit/verify` walks the chain correctly and `smoke-admin.sh` proves it by tampering with a real row.
Nothing invoked it. Tamper-evidence that only reports when somebody thinks to ask produces no evidence in the
case it exists for, because the person who altered the row is not going to press it.

`AuditChainVerificationWorker` runs it daily, unwindowed (a window has to trust its first row, which is the wrong
shape for the run that must not be fooled). Two gauges, and the second is the one that matters: a verdict gauge
alone sits at "intact" for ever if the worker stops running, so there is a **last-success age** gauge that climbs
when nothing runs. One alert then covers both "the chain is broken" and "nothing is checking the chain".

### `Sec-GPC` was published as honoured and was not read

`privacy_consent_record.mechanism` has enumerated `GPC_SIGNAL` since `V1001`. `PRIVACY_MODEL.md` §8.2 published
the commitment. No code inspected the header and no row ever carried the mechanism. A legally recognised opt-out
signal claimed and not implemented is worse than one not claimed.

Three decisions worth keeping, all recorded in the document:

- It appends a **ledger withdrawal**, not a settings write. A settings write would persist after the header
  stopped arriving, silently opting somebody out on a new browser with no record of why. `ConsentRule` treats a
  ledger refusal as decisive, so collection stops either way.
- The gate is the consent **basis being `OPT_OUT`**, not the region being `US_STATE`. `ROW` carries the identical
  basis, so keying on the region name would discard an explicit opt-out for no reason but where the person lives.
  Deriving from the basis also covers a new opt-out region the day it is added.
- **Idempotent**, and that is the whole engineering problem: this runs on every authenticated request, so the
  naive version writes thousands of identical rows a day into an append-only table. It checks the mechanism as
  well as the outcome, so a later `SETTINGS` grant is withdrawn again rather than left standing.

There is **no re-grant**: the absence of the header is not a statement, and reading "no header" as consent would
let a missing client feature grant permission.

### Two P1 controls that were catalogued, granted, and unreachable

`COMMENTS_COMMENT_UPDATE_OWN` and `COMMENTS_COMMENT_PIN_ON_OWN_CONTENT` have been granted to `USER` since the
module was built, with no route behind either. `comments_comment.edited_at` was never set by anything, and
`pinned_at` was read by the thread ordering (`ORDER BY c.pinnedAt DESC NULLS LAST`) against a permanently-null
column.

So a typo in a comment was permanent, and what people do instead is delete and repost, which discards every reply
underneath. `PATCH /comments/{id}` and `PUT /comments/{id}/pin` close both. The edit is **re-screened** through
the post author's hold policy — otherwise the editor is the one hole in the keyword rules: pass the gate, then
edit in what the gate exists to catch. A re-held edit goes to `HELD`, not `HIDDEN`, because `HELD` is the state
the approval queue reads and `HIDDEN` is the post author's own act.

### Unknown age read as adult in one place and minor everywhere else

`AccountDirectoryService.toAccount` mapped a null `age_band` to `ADULT_18_PLUS`; `PrivacyDecisionServiceImpl` and
`ConsentPurpose.availableTo` both treat unknown as a minor. The platform disagreed with itself, and the
disagreement resolved in favour of collecting more data about somebody whose age we do not know.

Currently dead code — the column is `NOT NULL` with a `CHECK` — which is exactly why it was worth fixing: a dead
branch survives until something makes the column nullable, and then it is load-bearing, wrong, and forgotten.

### A layering rule caught a real mistake, and the fix is the interesting part

The first version of the GPC reader was one class in `privacy.domain` that read the header and `RequestContext`
itself. `LayerArchTest.domainIsTransportAgnostic` refused it, correctly: a domain class that reaches for ambient
request state cannot be called from a worker, the outbox drain, or a test — and a consent recorder is exactly the
kind of thing a backfill will want to call.

Split into `privacy.web.GlobalPrivacyControlSignal` (knows HTTP, decides nothing) and
`privacy.domain.GpcWithdrawalRecorder` (decides everything, knows no HTTP).

Registering a module-owned interceptor would have made the ordering relative to `AuthorizationInterceptor` depend
on two unrelated configuration classes' precedence — and the wrong side is **silent**, not broken: it sees the
anonymous principal and does nothing. So ordering is owned by `platform`:
`AuthenticatedRequestSignal` + `PostAuthorizationSignalInterceptor`, registered between authorization and
idempotency, with the reasons for both positions written at the registration site.

### Measured this pass

- `scripts/mvnq.sh clean install` → **BUILD SUCCESS**, **1248 tests, 0 failures** (`platform` 402, `api` 846),
  **0 `[WARNING]` lines**. Baseline before this pass, measured the same way: 1224.
- `scripts/verify.sh` → **12 checks passed**.
- `scripts/verify-routes.sh` → regenerated for the two new comment routes, then re-checked clean.
- `scripts/verify-format.sh` → **formatting is idempotent**.

**A clean build matters here and it is worth recording why.** An incremental `install` passed while a `clean
install` failed two arch tests, because `target/classes` still held the class file of a source file that had been
deleted in the domain/web split. ArchUnit reads bytecode, so it was still asserting against the old class. The
lesson for this file's history of false green claims: `mvn install` alone cannot detect a file that stopped
existing.

### Not verified here, and therefore not claimed

Docker is unavailable in this environment, so nothing needing live PostgreSQL, Redis or MinIO was run: no smoke
suite, no `verify-schema.sh`, and no boot — so `EndpointAuthorizationCoverage` has **not** observed the two new
comment routes, only the compiler has. Specifically unexercised:

- the `existsSystemNotification` JPQL, and every new event's round trip through the outbox drain into a tray row;
- `PartitionRetentionWorker`'s catalogue query and `DROP TABLE` against a real partitioned table;
- `AuditChainVerificationWorker` against a real chain;
- `ConsentLedgerStore.latestMechanismFor`.

No migration was added this pass, so the schema is unchanged.

## Previous pass: `main` was red, and three controls were decorative

Read the first item first. It changes how the rest of this file should be read.

### `main` was failing seven tests, and this file said it was green

The previous edition claimed "**1101 tests, 0 failures**" under "What is running right now". Running the suite
produced **778 tests and 7 failures**, none of them related to any work in this pass. Two arch-test files had
been red for some time: `ApiSurfaceArchTest$Inbound` (2), `LayerArchTest` (4) and `EventPayloadPiiTest` (1).

This is the fourth time this file has recorded the same category of defect — "HEAD did not compile", "the API
did not boot", "`scripts/verify.sh` was failing on `main`", and now "the JUnit suite was failing on `main`". The
pattern is consistent enough to name: **every claim in this file that was not produced by running something has
eventually turned out to be false.** The counts below were produced by running the thing they describe, in this
session, and the section headed "what could not be verified here" is new and exists because of this.

All seven are fixed, at the root rather than by suppression. Two were genuine false positives in the tests
themselves and are now narrower rather than disabled; four were real layering debt and the code moved; one was a
substring coincidence. Details under "Found during implementation".

### Three mechanisms existed, were documented, and did nothing

A category this file has also recorded before — `Idempotency-Key` last pass, the audit hash chain before that.
Three more, and the third is the worst of them:

- **`platform_dead_letter_event` had no writer.** Created in `V1001`, commented "any row here means an event
  exhausted its retries and needs a human", indexed for the unresolved query, and never written to by anything.
  `OutboxEventRepository.countUnpublished()`, `oldestUnpublishedCreatedAt()` and `findExhausted()` — whose
  javadoc names the gauges and the §7.1 alert they feed — had **no callers either**. So an event that failed five
  times went silent: the drain's claim predicate is `attempts < MAX_ATTEMPTS`, so it stopped being reclaimed and
  therefore stopped being logged about, and the depth gauge it would have shown up on did not exist.

  Worth being precise about why that is the worst shape a failure can take: every signal said healthy. The
  user-visible symptom is a notification that never arrives, and it gets attributed to the feature.

- **A permanent ban did not wait for its second approver.** `DecisionService.decide` called
  `enforcement.apply` unconditionally and then reported `awaitingConfirmation: true` in the response.
  `confirm()`, `awaitingConfirmation()` and both their routes already existed. So one senior moderator banned an
  account, it took effect in that request, and the "second approver" was somebody agreeing afterwards with
  something already done. There was no path by which the second person could refuse, because there was nothing
  left to refuse. Enforcement now happens **in `confirm()`**.

- **Removing a comment did not remove it.** `ContentSafety.ContentType` has listed `COMMENT` since moderation
  was built, the enforcement ladder wrote `moderation_safety_label` rows against comment ids, and
  `CommentService.thread` never asked. It filtered on the post's gate and on the comment's own `state` — and
  `state` is `PUBLISHED`/`HELD`/`HIDDEN`, which is the **post author's** control, not moderation's.

  So a reviewer removed a comment for harassment, watched the case close and the strike apply, and the comment
  stayed exactly where it was for every reader. The console reported an outcome it had not achieved. This is the
  one to fix first of the three, because a moderation system that lies to its operators is worse than one that
  is missing the feature.

### Comments and stories could not be reported at all

`ReportableTargetResolver` resolved `POST`, `PROFILE` and `MESSAGE`. `COMMENT` and `STORY` fell into a branch
that logged at debug and returned empty, so every such report answered `404` — the same response as an unknown
id. A reporter pressed the button and got an error that read like the content had already gone.

Those are two of the surfaces where harassment most often actually happens. The story half needed no new code in
`stories` at all: `StoryAccess` already existed and its own javadoc already named `moderation` as an intended
caller. The comment half needed a new `CommentAccess` port, and building it is what surfaced the removal defect
above.

### Two checkboxes were stale in the other direction

Both were marked open and are fully built, tested and scheduled. Corrected in place rather than quietly ticked:

- **Partition provisioning.** `PartitionProvisioningWorker` exists, runs every six hours, covers all four
  monthly-partitioned tables, and `PartitionProvisioningWorkerTest` fails the build if a new
  `PARTITION BY RANGE` table is added without being listed. This was the P0 whose failure mode is a scheduled
  outage with a fuse measured in months.
- **The account-deletion saga.** `AccountDeletionWorker` is complete: grace period, idempotent, resumable, a
  separate stalled-resume schedule so one permanently-failing deletion cannot starve the queue, the tombstone
  seal as the point of no return, deletion-replay registration, and `PARTIALLY_FULFILLED` when anything was
  retained rather than claiming a full erasure.

## Previous pass: the mobile client, and `Idempotency-Key` becoming real

Two things, and the second is the one worth reading first because it is a category of defect this file has
recorded three times already.

**`Idempotency-Key` was scaffolded and unreachable.** `IdempotencyStore`, both implementations, their
contract tests, `IdempotencyScope`, the `Idempotency-Key` header constant, its CORS allow-list entry, and
`IDEMPOTENCY_KEY_REUSED` / `IDEMPOTENCY_UNAVAILABLE` **with copy in both language bundles** all existed.
Nothing called any of it. A client could send the header and be silently ignored — which is worse than not
offering it, because the client would reasonably conclude it was protected. Now wired:
`IdempotencyBuffering` (a filter, because a fingerprint needs the request body before argument resolution
and the response body after the handler) and `IdempotencyInterceptor`, registered **after**
`AuthorizationInterceptor` so a request about to be refused never claims a key and the actor id that scopes
an entry is known by the time it is needed.

Verified against the running API by `scripts/smoke-idempotency.sh` — **19 assertions, 0 failures**. The one
that earns its place is not a status code: two identical sends must leave the author's post count **one**
higher, not two. Every other assertion in that suite passes equally well against a server that ignores the
header entirely, because both answer `201`.

**`apps/mobile` went from 9 screens to ~40**, from 13 wired endpoints to essentially the whole product
surface, and from 4 tests to 74. It also had a real P0: launching without connectivity signed the user out,
irrecoverably. Both are detailed under "`apps/mobile` — the client build".

The two halves are connected. A durable offline outbox cannot be built honestly without server-side
deduplication, because the case an outbox must handle — the request arrived and the response was lost — is
exactly the case a blind retry turns into a second post. That is why the interceptor came first.

Also fixed, and pre-existing: **`scripts/verify.sh` was failing on `main`.** `apps/creator-studio` reads
`NEXORA_CREATOR_COOKIE_SECURE` and `.env.example` never documented it, so the repository-hygiene gate had
been red since that app merged. All 12 checks pass now.

---

The phase marker moved because the gap is no longer "the backend has no client" — every module the brief
lists now has one on at least one platform. What remains is depth rather than presence: the surfaces that
exist on web and not on mobile, the copy that is not yet translated, and the four capabilities the server
genuinely cannot do yet (video, push, page authorship, E2EE), each of which is stated in the UI rather than
hidden.

**`messaging` and `communities` now both have clients.** `apps/web` went from 18 routes to 30:

- five for messaging — inbox, conversation, conversation details and group administration, message requests,
  and a new-conversation picker;
- seven for communities — discovery and search, create, invitations, the community page, the roster,
  moderation, and owner settings.

Both are covered by Playwright in two viewports. So "phase 5 — communities" is no longer an API-only claim.
What remains true is the narrower part of the original note: **a community still cannot be posted into.**
Announcements are its only content surface, and that gap is unchanged and itemised below.

Two corrections to earlier editions of this file, because it was wrong in ways that mattered:

- **The API did not boot.** A bean cycle in `ObservabilityConfiguration` made every deployable fail to
  start. Fixed and detailed below. The previous edition claimed the app "boots against real PostgreSQL 16
  and Redis 7", which had stopped being true — the same failure mode as the "HEAD did not compile" entry
  further down, one step later in the lifecycle.
- **Terraform, Kubernetes manifests and application Dockerfiles all exist**, as do
  `packages/validation`, `packages/shared-types` and `packages/analytics-events`. This file listed all six
  as "not started at all". Corrected in place below.

---

## What is running right now

<!-- Keep this section honest. A checked box means the code exists; this section means it has been run. -->

A checked box below means the code exists and compiles. This section records what has additionally
been **executed and observed to work**, because those are different claims.

### Measured this pass (2026-09-18)

Everything in this sub-section was run in the session that wrote it. Nothing else in this file has been
re-verified, so where the two disagree, believe this.

- `scripts/mvnq.sh install` → **BUILD SUCCESS**, **1224 tests, 0 failures** (`backend/platform` 394,
  `backend/api` 830), and **0 `[WARNING]` lines** across all five modules.

  The starting point for comparison, measured the same way: 778 api tests with **7 failures**. The previous
  edition of this file claimed 1101 tests and 0 failures, which was not true of the tree as it stood.

- `scripts/verify.sh` → **12 checks passed**, including "24 migrations, all versions distinct" and "migration
  versions are contiguous", which is what confirms `V1023` and `V1024` landed cleanly.
- `scripts/verify-routes.sh` → **route inventory in API_SPEC.md matches the source**. It did not before: the two
  new admin routes had to be added, so the block was regenerated with `--fix` and then re-checked. Re-checked a
  second time afterwards, because that file is co-owned by Prettier and a disagreement between the two gates
  makes CI unfixable without touching one of them.
- `scripts/verify-format.sh` → **formatting is idempotent**; 9 files settle after one pass.

### What could not be verified here, and therefore is not claimed

This section is new, and it exists because of the red-`main` finding above: the honest thing to do with an
unrunnable gate is to name it, not to inherit the previous edition's claim about it.

**Docker is not available in this environment.** Everything that needs live PostgreSQL, Redis or MinIO was
therefore not run this pass:

- `scripts/verify-schema.sh` — so neither `V1023` nor `V1024` has been applied to a real database. Both are
  unexercised SQL. In `V1023`, three things deserve a careful eye on first run: `NULLS NOT DISTINCT`
  (PostgreSQL 15+), the pre-index `DELETE` that collapses hypothetical duplicates, and the new `CHECK`
  constraint. In `V1024`: the `identity_contact_change_completed_has_previous` `CHECK`, and the three partial
  indexes.

  The same applies to the contact-change flow's dependence on `identity_email_verified_unique` firing on a
  duplicate verified address. `completePrimaryEmailChange` catches `DataIntegrityViolationException` from an
  explicit `flush()` and turns it into `CONTACT_NOT_ACCEPTED`; that the index fires there, and that the
  exception is the one Spring translates it to, has been reasoned about and **not observed**.

- `scripts/verify-all.sh` and all 23 smoke suites, including `smoke-moderation.sh`, which is the suite that
  would exercise the changed decision/confirmation path end to end.
- Boot, and therefore `EndpointAuthorizationCoverage`. The two new admin routes carry
  `@RequiresPermission` declarations and the application refuses to start without them, but that refusal has
  **not been observed** this pass — only the compile has.
- `pnpm` is not on this shell either, so `pnpm format` was not run. The idempotency gate above passes, and it
  reports 9 files that `pnpm format` would settle.

No claim in the numbered sections below about a smoke-suite assertion count was re-measured this pass.

- `backend/platform` and `backend/api` compile with zero warnings. Verified this session: `mvn install`
  and `mvn test` across all five modules report **zero `[WARNING]` lines**.
- The API boots against real PostgreSQL 16 and Redis 7, and this has now been observed rather than
  assumed: `Started NexoraApiApplication in 26.258 seconds`, Flyway validating **20** migrations
  (`Current version of schema "public": 1020`), `GET /api/v1/meta/status` returning
  `{"readOnly":false,"degraded":[],"databaseWritable":true}`. Hibernate validates every entity against
  the resulting schema, so an entity that disagrees with a migration prevents boot.

  It did **not** boot before the `ObservabilityConfiguration` fix recorded under "Found during
  implementation". Worth stating plainly: for the period covered by the previous edition of this file,
  the claim in this bullet was false.

- `EndpointAuthorizationCoverage` verified **293 endpoints (45 anonymous)** at this session's boot.
- The full JUnit suite is green: **1101 tests, 0 failures** (`backend/platform` 353, `backend/api` 748),
  `BUILD SUCCESS`, 0 compiler warnings.
- `scripts/verify-all.sh` has been run end to end: **23 suites, 1771 assertions, 0 failures**, against live
  PostgreSQL, Redis and MinIO. `smoke-realtime.sh` (55) was run immediately after with the gateway started —
  `verify-all.sh` skips it when the gateway is absent and treats that skip as a failure, which is why the run
  reports a non-zero exit without the gateway.

  Four of those suites are new: `smoke-stories.sh` **68**, `smoke-pages.sh` **81**, `smoke-events.sh` **146**,
  `smoke-discovery.sh` **91**. They pass **inside** the full run, not merely standalone, which is the claim
  worth making: these suites share one database and one principal cache, and `smoke-pages.sh` is now the third
  in the file that grants a role and clears that cache.

  The full run found two things the standalone runs could not: `smoke-privacy.sh` pins the privacy catalogue
  size (31 → 32 with the new event-invite setting), and `smoke-notifications.sh` was asserting read-state
  against a notification its own block section had already purged. Both fixed; notify is now 84 assertions.

- `ModuleBoundaryArchTest` exists and passes all 9 checks. Before it was written the module graph had **four
  cycles** and §3's dependency table disagreed with the source in **32 places**; both are now zero. See
  "Found during implementation" for what caused the cycles and what debt is still itemised.
- `scripts/smoke-export.sh` passes **54 assertions, 0 failures**, re-run specifically because the
  account-lifecycle SPIs moved packages — the worker still produced 48 datasets with 28 stated omissions, and
  `AccountExportCoverage` still discovers 16 participants disclosing 379 columns across 48 tables, which is the
  measurement that proves the move did not change bean discovery.
- `scripts/verify-schema.sh` passes: `✓ schema invariants hold`.
- `scripts/verify-routes.sh` passes. It did not before this session — the committed block said 230 routes
  and the source had 232 — so the inventory was regenerated. Confirmed afterwards that `pnpm format` and
  `verify-routes.sh` agree on the regenerated block, since both own that file and a disagreement between
  them would make CI unfixable without touching one of the two.
- `scripts/smoke-messaging.sh` passes **101 assertions, 0 failures** against the running API, re-run
  after the platform change above.
- `scripts/seed-dev.sh` runs green and idempotent: 9 accounts reused, 0 created, **0 problems**.
- `apps/web`: `pnpm typecheck`, `pnpm lint` and `pnpm format` all exit 0, and `pnpm build:web` succeeds
  with **30 routes** (up from 18).
- The web Playwright suite is **84 tests, all passing** (chromium plus a Pixel 7 viewport) — the 44 that
  existed, plus 12 for messaging and 28 for communities. The originals were re-run unchanged after each
  navigation change, because a shared layout edit is exactly the kind that breaks unrelated tests: adding the
  Messages entry produced two strict-mode locator failures in the new suites alone.

  The 10 community-posting tests earned their place immediately: one of them found the held-post defect
  recorded under "Found during implementation" that 200 passing HTTP assertions had not, because the browser
  goes through the real composer and the composer sends no audience.

- `scripts/smoke-communities.sh` passes **200 assertions, 0 failures** — 154 previously, plus 46 for
  community posts. The most valuable of the new ones is that a post with audience `PUBLIC` inside a
  `PRIVATE` community answers **404 to a non-member and to an anonymous caller**, which is exactly the leak
  an `Audience.COMMUNITY` value would have opened. Also pinned: the queue is `403` for a non-moderator of a
  `PUBLIC` community and `404` for a non-member of a `PRIVATE` one, because a 404 on the public one would
  deny a community that demonstrably exists.
- `scripts/smoke-feed.sh` passes **81 assertions, 0 failures** after fixing a stale precondition — see the
  entry further down; it had been failing on the block-purge interaction and the recorded count predated it.
- `EndpointAuthorizationCoverage` verifies **236 endpoints (38 anonymous)** at startup and throws if any
  handler lacks a declaration. This is enforced by the process refusing to boot, not by a test. The count is
  cross-checked against the route inventory that `scripts/verify-routes.sh` generates from the controllers.
- `scripts/verify-schema.sh` passes: 21/21 migrations applied, 0 foreign keys crossing a module
  prefix, every table carrying a known module prefix, `security_audit_event` provably refusing
  `UPDATE` and `DELETE`.
- The JUnit suite runs green: **740 tests, 0 failures** (`backend/platform` 351, `backend/api` 389), with
  zero compiler warnings from the test sources, and `mvn install` reporting zero `[WARNING]` and zero
  `[ERROR]` lines across all five modules.

  324 of those are new, and they cover the six `platform` primitives that had been listed as P0 gaps —
  `cache`, `i18n`, `text.BoundedRegex`, `http.SafeHttpClient`, `idempotency` and `observability`. Three of
  them found something rather than merely confirming the code:

  - the cache-namespace catalogue test caught an inconsistency in its own design (it asserted
    `RELATIONSHIP` held the global minimum TTL, which `UNREAD_COUNT` at 30 s does not permit; the real
    invariant is that the namespace a privacy decision is read from is never staler than the namespaces
    whose disclosure it gates);
  - `BoundedRegexTest` failed against a **wrong premise** and produced the measurement table above —
    Java 21 has defused the textbook ReDoS family, and the shape that still matters is a backreference;
  - `ErrorCopyCoverageTest` found two error codes with no copy at all. It covers the pure decision logic that the end-to-end
    suites can only see through a composite answer — each feed-ranking term in isolation, the password
    folding rules, the enforcement ladder's deltas, the triage weights, the RFC 6238 test vectors, the
    realtime channel grammar and the role → permission catalogue. It found three real defects, listed
    below. Wired into CI as a step in the `static` job, which also fails if surefire reports fewer than
    300 tests, because `mvn test` exits 0 when it runs nothing at all.

  The newest 99 of those cover `communities`: the three visibility predicates and the invariants between them
  (secret implies undiscoverable, world-readable implies not secret), the role ladder including the diagonal —
  no role outranks itself, which is what stops two moderators evicting each other — the private-implies-
  approval rule in both directions, the member-counter clamp, and the ban expiry boundary. Each of those is a
  property the shell suite can only observe through one composite status code, and two of them are
  unreachable from the API at all: the counter clamp exists for the case where the counter is already wrong,
  which an end-to-end test cannot produce without corrupting the database first.

- `scripts/seed-dev.sh` runs green and is idempotent: a repeat run reuses all nine accounts, creates
  none, reports zero problems and exits 0. One step is deliberately not idempotent and says so — a group
  conversation has no natural key, so "River walk" is created again each run rather than being
  deduplicated by title, which would make a genuine duplicate impossible to seed on purpose.

  It drives the **HTTP API**, not `INSERT`s: eight accounts with verified emails, a follow graph, a
  reciprocal friendship, posts across three audiences, reactions, comments, a direct conversation, a
  pending message request, a group, and one moderation report. The single exception is the first staff
  role, which has to be an `INSERT` because granting one needs `admin:role:grant` → `ADMIN` → a passkey.
  That ordering is the product's, not a shortcut.

- `scripts/smoke-webauthn.sh` passes 79 assertions covering the passkey surface: the derived capability
  flag, ceremony bookkeeping (32-byte challenges, supersede-on-restart, single-use), every refusal, and
  the reason the module exists — a role requiring a hardware factor is genuinely refused without one,
  while the routes that grant a factor stay reachable and the routes that do not are still `403`. The
  positive cryptographic round trip is in the Playwright suite, because a shell script cannot produce a
  signature from a private key held inside an authenticator.
- `scripts/smoke-admin.sh` passes 88 assertions covering the `admin` module: deny-by-default across every
  route before any role is granted, administrative search finding accounts in states no product surface
  will return, the session projection carrying no token material, cross-account session revocation killing
  a token immediately rather than at its natural expiry, a session id from another account returning `404`
  rather than `403`, the audit trail readable by `SENIOR_MODERATOR` and refused to `MODERATOR`, and the
  permission matrix reporting all twelve roles with `grantable` and `requiresWebauthn` per role.

  The part worth reading is the chain verification. It asserts the chain is intact, then **tampers with a
  real row** with the append-only trigger briefly disabled — the only way to test what the chain exists to
  detect — and asserts the break is reported, names that row, and carries an actionable reason. It also
  asserts that altering `justification`, which is **not** a hashed field, is _not_ reported, so the exact
  coverage of the hash is pinned rather than assumed. Everything it alters is restored and the trigger is
  re-enabled, both asserted.

- `scripts/smoke-auth.sh` passes 48 assertions covering register → verify → sign in → refresh
  rotation → replay detection → TOTP enrolment → MFA challenge → password change → reset request.
- `scripts/smoke-privacy.sh` passes 49 assertions covering the visibility evaluator against two real
  accounts: default public read, tightening to `FRIENDS`, field-level gating, the bidirectional block,
  and the block cascade destroying follow edges without restoring them on unblock.
- `scripts/smoke-posts.sh` passes 61 assertions covering every audience value, the account-level
  ceiling narrowing a post at write time, timeline projection omitting invisible posts, mention
  resolution and consent, reply settings, and blocking retroactively hiding a public post.
- `scripts/smoke-social.sh` passes 78 assertions covering reactions (idempotent PUT, type changes moving
  rather than adding to the count, sharded counters agreeing with the post's own) and comments (the three
  independent gates, held-for-review being created-and-labelled rather than dropped, hide, delete, and
  comments inheriting the post's visibility).
- `scripts/smoke-friends.sh` passes 128 assertions covering friend requests (send, duplicate, cancel,
  decline, reciprocal-send auto-accept, and the decline cooldown returning the same code as a settings
  refusal) plus the round trip that matters: a `FRIENDS` post and a `CLOSE_FRIENDS` post going from
  invisible, through a friendship, back to invisible after an unfriend.
- `scripts/smoke-feed.sh` passes 81 assertions covering the whole feed pipeline: a post is appended to the
  transactional outbox, drained by `OutboxDrainWorker`, fanned out by `FeedFanoutHandler`, and read back
  ranked — plus that narrowing a post's audience after fan-out removes it from a follower's feed, proving the
  timeline is a candidate set and not an authorization decision.

  This count read 79 and the suite was failing one assertion when it was next run. Worth recording what
  happened, because the shape of it will recur. `FeedRelationshipPurgeHandler` was added later, and it
  deletes the blocker's timeline rows on `UserBlocked`. The suite blocks A, unblocks, re-follows, and then
  hid one of A's _earlier_ posts — a post that no longer had a timeline row, so the **precondition** failed
  ("the post is in B's feed to begin with") rather than the behaviour under test. The fix was to write a
  fresh post to hide, not to loosen the check and not to make a follow backfill, which this same suite
  asserts a few lines earlier that it must not do. Two assertions were added while there: that re-following
  does not resurrect the purged rows, and that those posts stay individually readable. Unblocking is not
  undo, and nothing had been pinning that.

- `scripts/smoke-notifications.sh` passes 82 assertions covering notifications produced by six real event
  types through the outbox: follow, friend request, friend accepted, reaction, comment, reply and mention;
  plus reaction grouping collapsing many actors onto one row, the per-pair anti-harassment budget dropping
  past the cap, and one user being unable to read or mark another's notifications.
- `scripts/smoke-media.sh` passes 69 assertions covering the whole media pipeline against real MinIO: the
  ticket, the **pin** (the same signed URL is refused for a shorter body and for a different content type,
  which is the security property `adr/0004` rests on and is invisible to any test that only sends correct
  bytes), completion comparing storage against what was authorised, the worker reaching `READY`, a signed
  rendition URL actually serving JPEG bytes, metadata stripped by re-encoding (proved with a `tEXt` chunk
  that must be absent afterwards), gallery order surviving a round trip, and a stale asset id being dropped
  rather than failing the post.
- `scripts/smoke-search.sh` passes 74 assertions covering people, post and hashtag search: that the index
  is a candidate set and the gate does the work (the **same** index row is invisible to a stranger and
  visible to a friend), that `PROFILE_SEARCHABILITY` takes effect with **no re-index**, that a block removes
  both directions, that a `PRIVATE` post is never indexed, that the query log cannot hold query text, and
  that the reconciliation loop indexes a new account with no event to hang off.
- `scripts/smoke-moderation.sh` passes 102 assertions covering the whole T&S path: intake refusing a report
  on invisible content with the same 404 as a missing one, ten reports becoming one case, a withdrawal
  leaving the case open, containment hiding content before review and carrying no strike, `SKIP_LOCKED`
  giving two reviewers different cases, a vague policy rule refused, a stale lock token refused, a
  `MODERATOR` unable to ban, a removal actually 404ing the post through the ordinary read path, the audit
  row written without the private rationale in it, and an appeal the original decider cannot decide —
  overturned by somebody else, expunging the strike and restoring the content.
- `scripts/smoke-messaging.sh` passes 101 assertions covering conversations and messages: direct-conversation
  creation being idempotent from either side (the defect it guards against splits a history in half and looks
  like a UI glitch), a non-member getting `404` rather than `403` on every conversation surface, a stranger's
  first message being **stored and not delivered** into a silent request queue, acceptance releasing the
  backlog with one notification and declining being silent _and_ permanent, an unsend actually clearing the
  body when read back through the ordinary history endpoint, "delete for me" hiding a message for one
  participant while the other still sees their own copy, read receipts being reciprocal in both directions
  while the reader's own unread badge still clears, history bounded below by `joined_at` so re-adding a
  removed group member grants nothing retrospective, group administration including an admin being unable to
  remove another admin, reactions on messages returning `200` where they returned `501`, blocking cutting
  messaging in both directions, and a message report producing a case with a fixed evidence window.
- `scripts/smoke-realtime.sh` passes 55 assertions against the running gateway on `:8081`. What it asserts
  first is the surface promise: eight API routes, including `/api/v1/users/me`, `/api/v1/posts` and
  `/swagger-ui/index.html`, must `404` on the gateway **and** the API must still serve
  `/api/v1/meta/status`, so the 404s mean "not here" rather than "the process is broken". That assertion
  is first because it is the one that already failed once — `MetaController` used to live in
  `com.nexora.platform`, which `PlatformConfiguration` scans unfiltered in every deployable, so three API
  routes answered on the gateway.

  Then the handshake refusals, subscription authorisation (a conversation the caller is not a member of
  closes as `CONVERSATION_NOT_FOUND`, never `FORBIDDEN`), a `community:` channel closing `4403` because
  there is no module to ask for membership rather than being accepted and silently empty, an unparseable
  channel closing `4400`, typing and receipts, the frame-size and per-connection caps — and the one the
  gateway exists for: a message sent over **HTTP to the API** arriving as a frame on a socket held by the
  **gateway process**, which is what makes it one delivery path reusing `messaging` rather than a parallel
  implementation of it.

- `scripts/smoke-export.sh` passes 54 assertions covering the data-export path end to end: a post is written,
  an export requested, `DataExportWorker` produces a real ZIP into MinIO, and a signed URL serves it back.
  The assertion the suite exists for is not a status code — it is that the post body written **before** the
  request is found inside the downloaded archive, because everything else would pass against a worker that
  produced a beautifully structured set of empty files.

  It also asserts what the manifest is for: every dataset the manifest names is present, its recorded SHA-256
  matches the bytes actually shipped, and the digest the API returned is the digest of the manifest in the
  ZIP. Plus the refusals (wrong password `401`, another account `404` rather than `403`, anonymous `401`),
  that the URL expiry and the archive expiry are different values, and the safety property in both
  directions: the account that _made_ a block finds it in its own archive, and the account that _was_
  blocked has no `blocker_id` column anywhere in its archive at all.

  Slowest suite in `verify-all.sh` by a wide margin: two accounts, two worker round trips at a one-minute
  fixed delay, so minutes rather than seconds. There is no way to shorten that which does not amount to
  asserting against something other than the archive.

- `scripts/verify-all.sh` now compiles the backend before running anything. Every suite talks HTTP to an
  already-running API, so none of them can fail on a compile error — the process under test is built from an
  older tree and answers perfectly well while `main` does not build. That is not hypothetical: it is exactly
  how the broken `HEAD` described below went unnoticed.
- `scripts/smoke-communities.sh` passes **200 assertions, 0 failures** (154 before community posts), against an
  already-polluted database — so it is re-runnable, which for this suite is the whole difficulty: it creates
  four accounts, four communities, two friendships and a ban, and none of that can collide with a previous
  run's leftovers.

  What it exists to pin down is the three-way visibility rule, because getting it uniform in either direction
  breaks something. A `PRIVATE` community answers `404` to a non-member **by id and by slug, with the same
  error code as a slug that was never registered** — a `403` there would confirm the community, which for a
  private support group is the entire harm. A `RESTRICTED` community does the opposite: it publishes its
  name, description and rules, and refuses its roster and announcements with `403`, because hiding it behind
  a `404` would make its own join button undiscoverable.

  It also asserts the things that look like they work when they do not: a ban removes the membership row in
  the same transaction (a ban that leaves somebody inside is a label the moderator believes is a control), a
  moderator cannot act on a peer or the owner, removing a rule does **not** renumber the others because past
  decisions cite them by position, a declined invitation blocks a re-invite from _anybody_ in that community,
  the owner cannot leave, and the member count follows the roster through join, leave, ban and unban.

  Three real defects came out of running it, listed under "Found during implementation" below. Two were
  product defects, and one of those — the invitation gate — was a feature that was complete, correct, tested
  and unreachable.

- `scripts/verify-all.sh` now runs **eighteen** suites (`communities` added, before `media` and before
  `moderation`). The seventeen that existed before were last measured at **1093 assertions across sixteen**
  plus 54 for `smoke-export.sh`; `smoke-communities.sh` adds 200 and `smoke-feed.sh` moved 79 → 81.

  Treat any total as arithmetic rather than a measurement: `smoke-communities.sh` has clean standalone runs
  and has **not** yet run inside a full `verify-all.sh` pass. The suite ahead of it in the file,
  `smoke-export.sh`, is in the same position for the same reason.

  Its run history, stated exactly, because a new suite's stability is worth more than its headline: four
  runs against a live API. The first failed one assertion on a real defect in the suite itself (it read
  `postId` from a response whose field is `id`). The second reported one failure that was **never
  attributed** — the shell tooling in use was returning stale output and the suite did not then name its own
  failures. The third and fourth were 54/54, consecutively, with no change between them and the second other
  than the summary now printing a `failures` array. So a recurrence will identify itself, and until then the
  honest reading is "two clean runs and one unexplained failure", not "green".

  Treat "seventeen suites, 1147 assertions" as arithmetic rather than a measurement until the export suite
  has run inside a full `verify-all.sh` pass. It has not.

- `scripts/verify-all.sh` runs sixteen suites and all sixteen pass: **1093 assertions, 0 failures**. The
  `moderation` isolation defect described below did not reproduce in the runs performed here, which is
  weak evidence and not a fix: it was never root-caused, so the ordering constraint stays and the entry
  stays open.

  One caveat learned the hard way while measuring this: **two `verify-all.sh` runs must not overlap.**
  Several suites derive fixture handles from `date +%s`, so concurrent runs collide on registration and
  fail with `HANDLE_TAKEN` — which looks exactly like a product defect in whichever suite loses. If the
  suites are ever run in parallel deliberately, the handles need a per-run nonce rather than a timestamp.

- The Playwright suite is 44 tests (chromium plus a Pixel 7 viewport), including three that drive a
  Chrome **virtual authenticator** over CDP through a complete WebAuthn ceremony: enrol, sign in with the
  passkey, and assert that `amr` contains `webauthn`. Real key material, real ES256 signatures, nothing
  stubbed.

- The staff console suite (`apps/admin/e2e/console.spec.ts`) is 11 tests and all 11 pass. It signs in
  through the real two-step staff form with a TOTP code computed in the test — there is deliberately no
  endpoint that hands out a valid one — and asserts the per-panel authorization refusals, each naming the
  permission it needs. Its own name for the thing that makes it slow: the server refuses a TOTP code it
  has already accepted in the same 30-second step, so a test that enrols a factor and then signs in has
  to wait out the window it just spent. ~30s per test, 4.5 minutes for the file.

- The `communities` module boots and is exercised end to end, and **no client renders any of it**. Thirty-five
  routes, a smoke suite, and nothing in `apps/web` or `apps/admin` that calls them. That is a deliberate
  stopping point rather than an oversight — the module is complete on its own terms and the UI is a separate
  piece of work — but it means "communities are built" is a statement about the API only.

- `scripts/smoke-profile-summaries.sh` passes **34 assertions, 0 failures** against a live API, covering
  the batch profile-hydration endpoint added for every surface that receives bare user ids. What it exists
  to pin down is the omission rule: an id the viewer may not see is **absent from the response**, not
  returned as a tombstone, so the array is routinely shorter than the request. It asserts that for a
  `FRIENDS`-only profile and for a block in **both** directions, and asserts the mirror image too — the
  same id becomes present once a friendship exists — because otherwise "omitted" is indistinguishable from
  "this endpoint never returns that account".

  Plus the boring half that still matters: anonymous refused with an absent-sibling `404` as the control
  that makes the `401` mean something, self always resolvable even behind a tightened setting, duplicate
  ids collapsing rather than being billed twice, and 101 ids refused rather than silently truncated — a
  caller that sent 400 and got 100 would render three quarters of its list as unavailable and read that as
  a privacy refusal.

  It found the friend-request acceptance defect described below, on its way to testing something else.

- **`apps/web` now has 17 routes, up from 6.** Added this session: `/u/[handle]` (profile, relationship
  actions, author timeline), `/u/[handle]/{followers,following,friends}`, `/p/[postId]` (post detail with
  the comment thread), `/requests` (friend and follow requests), `/search`, and
  `/settings/{,profile,privacy,blocked,account}`.

  `/u/[handle]` and `/p/[postId]` are the two that matter most, because they were **already linked** —
  from the nav's Profile entry, from every author name and comment affordance in `PostCard`, from every
  resolved mention in `PostBody`, and from the notification tray's "View" link. All of those 404'd.

  Verified: `pnpm typecheck` clean, `pnpm format:check` clean, `pnpm build:web` succeeds, and every new
  route resolves (307 to `/login` unauthenticated, with a nonexistent path returning 404 as the control).
  **Not** yet covered by Playwright — the existing 44 tests still pass unchanged because nothing they
  touch was modified, but the new screens have no E2E coverage of their own yet.

**Both of those are now built.** This paragraph used to read "Not started at all: the Flutter app
(`apps/mobile` is an empty directory) and `apps/creator-studio` (likewise empty)", which stopped being true
two merges before it was last edited — `apps/creator-studio` has nine routes and `apps/mobile` is a real
Flutter client. See "`apps/mobile` — the client build" below for what it covers and what it does not.

`apps/admin` covers the console's overview, moderation queues and cases, account search and detail, the
staff roster, the role → permission matrix and the audit trail. It has no content-management, feature-flag,
security-signal or announcement surface, though `featureflags` and `analytics` are real backend modules.

`infrastructure/` **does** contain Terraform (network, data, compute and storage modules with staging and
production environments), Kubernetes manifests (base plus staging/production overlays) and
`Dockerfile.api`/`.realtime`/`.workers` alongside the compose file. `packages/design-tokens`,
`packages/contracts`, `packages/validation`, `packages/shared-types` and `packages/analytics-events` all
exist. A previous edition of this file listed every one of those as absent; none of it is new work, it was
simply never recorded. Note that "exists" here means the files are present and typecheck — it is **not** a
claim that the Terraform has been applied or the manifests deployed.

**Built on the API, with no client surface at all:** nothing, for the first time. `communities` now has a web
client too — see below. The remaining unreachable surfaces are individual endpoints rather than whole modules,
and each is itemised in its module's section.

`messaging` is no longer in that category. `apps/web` now has `/messages`, `/messages/[conversationId]`,
`/messages/[conversationId]/details`, `/messages/requests` and `/messages/new`, a Messages nav entry, and a
Message button on every profile. It is live through `/api/realtime`, a server-side relay that holds the gateway socket and streams SSE, so the
token never reaches browser script (`adr/0012`); polling remains only as the fallback. Message media is also acknowledged but not rendered, for the same reason avatars are not: there is no
rendition URL for it on this path.

**No Java module at all, though the schema is in `V1009`/`V1010` and error codes are reserved:**
`stories`, `shortvideo`, `pages`, `events`, `creators`, `analytics`, `recommendations`.

## Found during implementation

### The seven failing tests on `main`, and what each one turned out to be

Recorded individually because the split matters: three were the _tests_ being wrong and four were the _code_
being wrong, and a reflex to suppress all seven — or to "fix" all seven in the code — would have been wrong
either way.

**Two were rules that contradicted themselves.**

`ApiSurfaceArchTest.requestPayloadsCannotGrantPrivilege` forbids a `role` field on any `*Request` payload,
justifying it with "a role is granted through a separate permissioned, audited endpoint". Those endpoints are
`AdminStaffController.GrantRequest`, `PageController.AssignRoleRequest` and
`CommunityModerationController.RoleRequest` — so taken literally the rule forbade the very field the sanctioned
path has to carry, and could only be satisfied by having no way to grant a role or by renaming the field to hide
what it does. The test's own advice covers the opposite case ("name it for what it filters"), and renaming an
assignment to `roleFilter` would be a lie told to a linter.

So there is now an `ALLOWED_PRIVILEGE_FIELDS` map of `Type.field` → reason, plus a second test that keeps the
exemption narrow rather than turning it into a hole: every exempted field must be a **typed enum**, so the binder
can only produce a declared constant and the value cannot be carried into another entity's text column by a
permissive mapper. A `String role` is the actual T-05 shape, and downgrading any of the three to one — a
one-word change that looks like a simplification — now fails. The same test also fails when an entry names a
field that no longer exists, so the list cannot rot into a suppression nobody is checking.

`ApiSurfaceArchTest.requestPayloadsAreRecords` was matching `IdempotencyBuffering$BufferedBodyRequest`, which is
an `HttpServletRequestWrapper` and not a payload at all — it exists because an idempotency fingerprint needs the
body before argument resolution, so it must re-serve a consumed `InputStream`. It is required by its supertype
to be a class. Excluded by **what it is** (a walk up the supertype chain looking for `jakarta.servlet.`) rather
than by name, so a genuinely mutable payload cannot hide behind the exemption by being called something similar.
The walk is by name rather than `isAssignableTo` because the servlet API is only transitively on the test
classpath and an unresolved type would answer `false` — which would make the exclusion inert without failing
anything.

**One was a substring coincidence.** `EventPayloadPiiTest` flagged `FriendRequestCreated.addresseeId` because
`addressee` contains `address`. It is the UUID of the person a friend request was sent to — the identifier the
rule asks for. Added to `ALLOWED` with the reason, which is the mechanism the test's own failure message
prescribes.

**Four were real layering debt, and the code moved.**

- `auth.domain.ClientContext` imported `HttpServletRequest` for one static factory. `ClientContext` is a pure
  record that the whole `auth` domain takes as a parameter, and a domain class that can read a request is one
  that cannot be called from the outbox drain, a scheduled worker or a plain unit test — all three of which call
  into this domain. The factory moved to `auth.web.ClientContexts`; the two callers are both controllers, where
  a servlet request is legitimately in scope. Nothing about what is collected changed.
- `privacy.infrastructure.ConsentLedgerStore` read `RequestContext.requestId()` ambiently. Now a parameter,
  supplied by the one caller in `privacy.domain`. This fixed a real defect on the way past: the store recorded
  `null` silently whenever it was called from anywhere other than a request thread, which is a hole in a consent
  ledger that nothing would have surfaced.
- `reactions.infrastructure.ReactionCounterRepository` was a concrete class, and `*Repository` must be an
  interface implemented by Spring Data — because a hand-written one is where a second copy of a query appears
  without the visibility predicates the real one carries. The rule is right and the class is right; the **name**
  was wrong. It is a `JdbcTemplate` counter store with no visibility predicate to lose, so it is now
  `ReactionCounterStore`, joining the convention `NotificationGroupStore`, `AnalyticsMetricStore`, `FlagStore`
  and `ConsentLedgerStore` already follow.
- Three controllers named their own response types out of an `infrastructure` package. Four nested records moved
  into their module's `api` — `featureflags.api.StaleFlag`, `analytics.api.MetricPoint`,
  `analytics.api.CohortRow`, `notifications.api.NotificationGroup` — and the calls now go through `domain`.

  Two of those are worth more than tidiness. `FeatureFlagController` held a `FlagStore` for two reads, which
  meant the `web` layer could reach every query on it **including the writes**, with no layer in between deciding
  what a client may see. And `AnalyticsController` held an `AnalyticsMetricStore` with eleven public methods
  including `writeMetric` and `distinctActors`; the new `analytics.domain.MetricQueryService` exposes the two
  reads a dashboard needs and is where the `MINIMUM_BUCKET_SIZE` refusal now lives — which in analytics is a
  **privacy** decision, not a formatting one, and is exactly the "layer that decides what it may return" the
  rule is about.

  `NotificationController` is the subtle one: it imported nothing from `infrastructure` and depended on it
  anyway, through the return type of a domain method it did not choose.

### The cycle-check gotcha, recorded so the next person does not lose a build to it

`ModuleBoundaryArchTest.ACKNOWLEDGED_MUTUAL_PAIRS` is matched via `pairKey`, which **sorts the two halves
alphabetically**. An entry written in the other order matches nothing and the cycle is reported as
unacknowledged, with no hint that the entry exists. `"moderation|comments"` was silently inert;
`"comments|moderation"` is correct. The two existing entries happened to already be in alphabetical order, so
nothing had ever exercised this.

Both new cycles — `comments ↔ moderation` and `stories ↔ moderation` — are the `posts ↔ moderation` shape
exactly, and are documented in `MODULE_BOUNDARIES.md` §4. The `comments → moderation` direction is **not**
optional: without it, comment removal does not work.

### Still open, and not attempted this pass

Stated so the absence is a decision rather than an oversight:

- **`admin` has no announcement, staff-create, staff-disable or approval-grant routes.**
  `ADMIN_ANNOUNCEMENT_WRITE`, `ADMIN_STAFF_CREATE`, `ADMIN_STAFF_DISABLE` and `ADMIN_APPROVAL_GRANT` remain
  catalogued in `Permission` and granted in `RolePermissions` while being reachable by **zero** routes — the same
  "catalogued and unreachable" shape this file keeps recording. Left open deliberately: creating a staff account
  is today "register normally, then grant a role", which works, and `ADMIN_APPROVAL_GRANT` is the `SUPER_ADMIN`
  break-glass approver against `security_approval` — a **different** mechanism from the moderation confirmation
  fixed above, which uses `moderation:decision:create:severe`. Conflating the two would be worse than leaving
  both.
- **Change phone.** Done: `POST /auth/contact/phone`, `/phone/confirm`, `/phone/remove`, with the seven-day
  cooling period and an `identity_contact_change` row on a replacement. See "Phone numbers" under Auth.

### Earlier findings

Work that did not exist in the original plan, discovered by building and running the system. Each of
these is a correctness or honesty problem, not a nice-to-have.

- [x] **The architecture rules were documented, described as enforced, and enforced by nothing.**
      `MODULE_BOUNDARIES.md` named `ModuleBoundaryArchTest#noCyclesBetweenModules`,
      `LayerArchTest#webMustNotAccessInfrastructure` and `ApiSurfaceArchTest` as the mechanisms that made its
      rules real — "so the constraint is enforced rather than merely documented. If somebody adds the import,
      the build fails." Other documents named `EndpointAuthorizationCoverage`'s siblings the same way:
      `EventPayloadPiiTest` ("fails the build on PII-shaped field names"), `GuardDeclarationMatchesDocsTest`,
      and `QueryCountAssertion` (for which `application.yml` still enables `generate_statistics: true` in the
      test profile). **None of those six classes existed.** ArchUnit was a declared test dependency of
      `nexora-platform` — the one Maven module that contains no product modules — and was absent from
      `nexora-api`, where every module lives, so the tests could not have compiled even if somebody had
      started one.

      Worth being precise about my own part in this: an earlier session recorded "ArchUnit passes" after the
      `posts → communities` change. Nothing passed. There was nothing to run.

      `ModuleBoundaryArchTest` now exists, in `backend/api/src/test/java/com/nexora/architecture/`, with
      ArchUnit added to that module's test scope. Its first run measured the gap:

      | Check | First run | Now |
      | --- | --- | --- |
      | Cycles between modules | **4** | 0 |
      | Dependencies the source has and §3 did not declare | **18** | 0 |
      | Dependencies §3 declared and the source does not have | **14** | 0 |
      | Imports reaching past another module's `api` | **21** | 21, frozen as itemised debt |
      | `platform` importing a module | 0 | 0 |
      | Cross-module JPA associations | 0 | 0 |

      **The cause of all four cycles was one decision.** `AccountErasure` and `AccountExport` lived in
      `users.api` and are implemented by seventeen modules each — so seventeen modules imported `users` in
      order to be *called by* it, inverting the arrow against the control flow. Moving those two plus
      `AccountTombstone` into `com.nexora.platform.account` (`platform` imports nothing, so an interface there
      creates no edge at all) removed 14 inverted edges and every cycle. That is the general rule now written
      into §4: **a port implemented by many modules belongs in `platform`; a port implemented by one may stay
      in the consumer's `api`.** The three that stay — `users.api.AccountSecurity`, `admin.api.AdminSessionAccess`,
      `admin.api.AdminAuditTrail` — each have exactly one implementer.

      Two documented claims turned out to be false and are corrected in §4:

      - "`admin` sits at the top and is depended on by nothing … it can be deleted without breaking anything
        else." Backwards. `admin` depends only on `identity`; `auth` and `security` both implement its ports.
      - "`posts → moderation` and `moderation → posts` … broken by having `moderation` consume events and
        store its own evidence snapshot." Half true. The evidence path does that, but
        `ReportableTargetResolver` imports `posts.api.PostAccess` and calls `resolveForActor` directly. It is a
        real cycle, now acknowledged explicitly in the test with its reasoning rather than denied.

      **Open, and deliberately not fixed in the same pass** — each is a real defect, itemised in
      `KNOWN_NON_API_IMPORTS` so the list can only shrink:

      - `reactions` publishes **no `api` package at all**, so `posts`, `comments` and `messaging` all reach
        into `reactions.domain.ReactionService`. That is the root cause of three of the 21, and the fix is a
        port rather than a rename.
      - `security.domain.AuditWriter` takes `moderation.domain.DecisionEntity`, `CaseEntity` and `AppealEntity`
        as parameters. This is the harmful group: a JPA entity crossing a module boundary carries lazy
        associations, so the caller can navigate to rows it never authorized itself to read.
      - Nested enums used as cross-module parameter types (`LoginEventEntity$Outcome` from four `auth`
        services, `PostEntity$ReplySettings` from `comments`). Mechanical: the enum moves to the owner's `api`.
      - `identity.domain.PrincipalLoaderImpl$SessionLookup` is a port declared inside a domain class, and
        `auth` implements it. Right interface, wrong address.
      - Breaking `posts ↔ moderation` properly means resolving a report target from `moderation`'s own evidence
        snapshot instead of calling `PostAccess`.
      - The other five named-but-missing checks still do not exist: `LayerArchTest`, `ApiSurfaceArchTest`,
        `EventPayloadPiiTest`, `GuardDeclarationMatchesDocsTest`, `QueryCountAssertion`. Every document that
        cites them is currently making a claim the build does not support.

- [x] **A held community post could never be approved, so the approval queue was a dead end.** The worst
      defect in the community-posting work, found by a browser test rather than by any of the 200 HTTP
      assertions that were already passing.

      `communityApprovalQueue` projected its page through the same `project` path as any other read, so the
      **audience** and **ceiling** stages of the visibility gate ran against the moderator. A community post
      that names no audience takes the author's `DEFAULT_POST_AUDIENCE`, which is follower-shaped and for most
      accounts is `FOLLOWERS` — a value that does not admit a moderator who does not follow them. The row was
      therefore filtered out of the only surface that can publish or reject it. The post was simultaneously
      absent from the community timeline (correct, it is held), absent from the queue (wrong), and
      `PENDING_APPROVAL` for ever. Nothing errored: the queue rendered "No posts waiting" and the author's
      composer had just said "Sent for review".

      Why the shell suite missed it and the browser test caught it: `smoke-communities.sh` sends
      `"audience":"PUBLIC"` explicitly, because writing a smoke assertion makes you name every field. The web
      composer sends no audience, because a real client leaves it to the user's settings. So the suite
      exercised the one audience value under which the bug is invisible. That is worth remembering as a
      class: **a hand-written HTTP fixture tends to specify its way past defaults, and defaults are where this
      kind of bug lives.**

      Two changes, and both are needed:

      1. `CommunityGate` gained a fourth state, `MODERATES`, which suppresses the audience and ceiling stages.
         Granted only for a container's *review queue* — never for its ordinary timeline, where a moderator
         must see exactly what members see. Blocks, account state, deletion and safety labels all still
         apply, which is why the review path jumps to the label stage rather than returning `allow()`: a
         platform-level removal outranks a community's moderator.
      2. A community post that names no audience now defaults to `PUBLIC` rather than to the author's default.
         "PUBLIC" in a container means "everyone who can see this community", and the container does the
         gating — so in a `PRIVATE` community that is its members and nobody else. The author's standing
         *ceiling* still applies, unchanged: a ceiling is a rule they set about themselves and joining a
         community must not widen it. A default is a guess about intent, and in a community the guess was
         wrong — it produced a post the community could not read, which is a silent no-op rather than a
         privacy win. The client comment that justified the old behaviour had confused the two.

      Change 2 alone would not have been enough, which is why change 1 is not redundant: with an explicit
      `PUBLIC` audience the ceiling stage can still withhold the post on its own, leaving the same dead end
      for every author who has set one. `CommunityPostTest.ReviewStage` pins both stages separately for
      exactly that reason, plus the three things that must still withhold.

- [x] **The API could not start at all, and no test in the repository could have caught it.**
      `ObservabilityConfiguration.requestIdSpanHandler(ObservationRegistry registry)` took a parameter it
      never read. Taking it was fatal: `ObservationAutoConfiguration` builds `observationRegistry` by
      collecting every `ObservationHandler` bean into it, and `RequestIdSpanHandler` is one — so the
      registry depends on the bean, the parameter made the bean depend on the registry, and Spring refused
      the cycle. Every deployable failed with `APPLICATION FAILED TO START`.

      Fixed by deleting the unused parameter. `spring.main.allow-circular-references=true` would also have
      started the application and would have been wrong twice: it disables the check globally, hiding the
      next real cycle, and it leaves the handler's initialisation order dependent on a half-built registry.
      A handler is registered *by* a registry and never needs a reference *to* one.

      The reason this is worth an entry rather than a one-line fix is the verification gap it exposes,
      which is the same one recorded under "HEAD did not compile" and has now bitten twice at a different
      stage. Eighteen shell suites and two Playwright suites all talk HTTP to an **already-running** API,
      so none of them can fail on a boot error — they are skipped, and the run reports nothing. CI does
      boot the app, so CI would have caught this; nothing in the local path did. `verify-all.sh` compiles
      first, which is necessary and not sufficient: compiling is not starting.

- [x] **A poll accepted two options a voter cannot tell apart.** `PollService.normaliseLabels` stripped
      whitespace and then compared case-sensitively, so `["Yes", "yes ", "No"]` was accepted as three
      distinct options. On a ballot "Yes" and "yes" are the same choice, so votes split arbitrarily between
      two rows and the result is uninterpretable — exactly the outcome the method's own comment says it
      exists to prevent, and which it prevented only for byte-identical strings.

      Fixed by comparing a case-folded key while storing the author's original wording, which needs two
      collections rather than one: folding the stored label would fix the comparison by corrupting the
      ballot. `Locale.ROOT` on the fold, because bare `toLowerCase()` maps `I` to a dotless `ı` under a
      Turkish default locale — the same ballot would then be judged differently depending on the server's
      locale.

- [x] **A test that could never pass, hiding the defect above.** `PollAndShareTest.duplicatesAreRefused`
      asserted `hasMessageContaining("different")`. `NexoraException.validation(field, code, message)` puts
      the presentable text in a `FieldError` and leaves `getMessage()` as the generic
      `VALIDATION_FAILED` copy — by design, because that is what the envelope exposes as `error.message`.
      So the assertion was unsatisfiable whatever the product did, and the failure it reported
      ("Expecting code to raise a throwable") pointed at the product rather than at itself.

      Rewritten to assert `code()` is `VALIDATION_FAILED` and the single `details()` entry is
      `poll.options` / `DUPLICATE_OPTION`. The stable field code, not the English sentence: asserting the
      copy makes the test fail on a rewording or a translation, which is not a behaviour change.

- [x] **Gating the Message button on `ProfileView.canMessage` would have made message requests
      unreachable.** Found while wiring the flag for the first time, and it is the third instance of the
      shape already recorded twice in this file — the community-invite gate and the staff-MFA gate.

      `canMessage` is `WHO_CAN_MESSAGE.satisfiedBy(relationship)` and its javadoc justifies hiding the
      control because "sending would be refused". That premise is wrong. `MessageService` **stores** a
      non-admitted message rather than refusing it: it lands in a `PENDING` request with no notification
      and no badge, and the send returns 201. `WHO_CAN_MESSAGE` defaults to `FRIENDS_OF_FRIENDS`, so for
      every unconnected pair on the platform the flag is false — and hiding the button there removes the
      only route by which a stranger can make first contact, making the entire request queue unreachable
      from the product.

      It is also an information leak in the direction the server works hardest to prevent. Whether a
      message will be delivered or filtered is precisely what the sender must not learn — `delivered` is
      dropped in the action layer for that reason — and a button that vanishes when the recipient has
      filtered you states the same fact more legibly than a status line would.

      Resolved by not consuming the flag: the button is offered on any profile the viewer can see, and the
      send decides. The other cases `canMessage` covers are already handled — a blocked pair 404s the whole
      profile in either direction, and `isSelf` renders "Edit profile" instead.

      **Left open on the server side:** `ProfileService.canMessage`'s javadoc still asserts a premise that
      `MessageService` contradicts. Nothing consumes it now, so nothing is broken, but the next client to
      read that comment will make the same mistake. Either the comment should be corrected to say what the
      flag actually means (whether a message reaches the inbox rather than a queue — which is not
      something a client may render), or the flag should be removed.

- [x] **A confirmation that destroyed itself.** `RequestRowActions` set an "Accepted" label on the row
      after accepting. It was never visible for more than a few milliseconds, and the first fix attempt —
      removing `router.refresh()` — changed nothing, because `router.refresh()` was not what re-rendered.

      The cause is a Server Action calling `revalidatePath` for the route it was invoked from: Next
      re-renders that route as part of the action's own response. The accepted request is no longer in
      `GET /message-requests`, so the component unmounts and takes its confirmation with it. No amount of
      client state can survive that.

      Fixed by making accept navigate to the conversation, which is where the user was going anyway —
      accepting a message request means "I want to hear from this person", and the next thing anybody does
      is reply. Declining still removes the row silently, which is correct for a triage queue and is safe
      only because declining asks first: it is permanent and the requester is never told.

      Found by the Playwright suite, not by reasoning. The API suite cannot see it — the accept succeeded
      every time.

- [x] **Adding a nav entry broke every click target on mobile, and the error blamed the wrong thing.** The
      mobile bottom navigation was `justify-around` with `flex-1` per item, which silently depended on there
      being few enough destinations to fit. Adding Communities made eight, and at a 412px phone width eight
      labels do not fit — so the nav grew past the viewport and took the whole page with it.

      The symptom was not a layout complaint. Playwright reported *"element is not stable"* on a "Create
      community" button that is plainly visible and enabled in the failure screenshot, because the page was
      horizontally overflowing and the layout kept shifting as it scrolled to reach the button. Two tests failed
      that way and both looked like flaky waits; the screenshot is what identified it, showing the bottom nav
      rendered as `omeSearchMessagesCommunitiesNotificationsRequestsProfileSettings` running off both edges.

      **Second occurrence of the same mistake in the same file.** The header nav previously ran out of width and
      put the Requests link on top of the sign-out button, making it unclickable while looking fine — recorded
      further down. The fix there was to hide the header nav below `lg`, which cannot be the fix here, because
      this *is* the small-screen navigation.

      Fixed by containing the overflow rather than avoiding it: `overflow-x-auto` on the nav with `shrink-0` and
      a tap-sized minimum per item, so the row scrolls and the **page** never exceeds the viewport regardless of
      how many destinations are added. That is the property that actually matters — a scrollable nav is a mild
      compromise, a horizontally scrolling page breaks the position of every element on it.

      A curated subset of five would be the nicer answer and is deliberately not done: every destination on that
      list is currently reachable *only* from it on a phone, so dropping three would make them unreachable.
      Doing it properly needs a "More" surface, which is its own piece of work.

- [x] **The inbox derived its next cursor from a filtered list.** `/messages` removes incoming pending
      requests from the array before rendering, and the first version took `before` from the last
      _rendered_ row. Whenever a page ended with an incoming request those differ, and the next page would
      silently skip every conversation between the last visible row and that request — with no short page
      to hint at it. The cursor and the page-full test now both read the server's unfiltered array. Caught
      by `noUncheckedIndexedAccess` forcing the two collections to be named separately, which made the
      substitution obvious; it would otherwise have shipped.

- [x] **A friends-only account could send friend requests that nobody could accept.**
      `FriendRequestService.accept` gated on `privacy.canViewProfile(actor, requesterId)`, and
      `RelationshipWriteService.approveFollowRequest` did the same for the follower. `canViewProfile`
      applies the target's discretionary `PROFILE_VISIBILITY` — so if the requester had set it to
      `FRIENDS`, the addressee failed the gate (they are not a friend yet; accepting is the step that
      would make them one) and got `404 USER_NOT_FOUND`. The friendship could never form. The request sat
      in the requester's "sent" list indefinitely and the addressee saw "This account isn't available"
      when they tapped Accept.

      Third instance of the same shape, after the community-invite gate and the staff-MFA defect: a check
      that always denies is indistinguishable from a check that works, and every negative test passed.
      This one was worse than the invite gate, because the *incoming request row was still delivered* —
      the product actively invited an action it then refused.

      What makes the fix unambiguous is that both call sites' own javadoc states the narrower intent:
      "a block applied in the meantime has to win". The block check was wanted; `canViewProfile` merely
      bundles it together with the discretionary visibility level, and the level is the part that breaks
      the flow.

      Fixed by adding `PrivacyDecisionService.canCompleteMutualAction`, backed by
      `VisibilityEvaluator.evaluateReachability` — `evaluateProfile` minus its final step, so the ordering
      (block → unresolved → self → account state) is shared rather than re-derived. It deliberately does
      not read `PROFILE_VISIBILITY`, because sending the request *was* the disclosure: somebody who asks to
      be your friend has already chosen to reveal themselves to you, and re-testing whether a stranger
      would have been allowed to see them contradicts the choice they just made. Blocks and suspensions are
      still enforced, which is what the checks existed for.

      `canViewProfile` is deliberately left in place at the three call sites where the *initiator* is
      checking the *target* — `send`, `friendsOf`, and following — because there the discretionary setting
      is exactly right: you should not be able to friend-request an account you cannot see.

      Found by `scripts/smoke-profile-summaries.sh`, whose last leg forms a friendship specifically to
      prove that the privacy gate rather than the endpoint decides what batch hydration returns. It failed
      on the accept, not on the thing it was written to test. Regression-checked afterwards:
      `smoke-privacy.sh` 49/49 and `smoke-friends.sh` 128/128, both unchanged.

- [x] **Nothing in the API could turn a user id into a name.** `ProfileController` exposed only
      `/{handle}` and `/me`, and `ProfileDirectory` is an internal port for the search index. But almost
      every list payload carries bare ids on purpose — `socialgraph` returns ids so it need not depend on
      `profiles`, and `notifications` stores an `actorId` rather than a denormalised name that would go
      stale. Both are the right dependency direction, and together they left every list surface holding
      ids it could not render.

      This is why the notification tray shipped rendering **every** actor as the literal word "Someone",
      and why the friends list, the block list and both friend-request trays had no way to draw a person.
      It was recorded as a client-side gap; it was actually a missing endpoint.

      Fixed by `GET /api/v1/users/summaries?ids=…` → `ProfileSummary`, with
      `PrivacyDecisionService.canViewProfileBatch` doing the gating in a fixed number of queries (three
      round trips per page, mirroring `canViewContentBatch` so the two can be read side by side — a
      divergence between them is how a profile becomes visible on a surface where its posts are not).

      The security property is that **ids the viewer may not see are omitted rather than tombstoned**, so
      the response is routinely shorter than the request and callers must key by `userId` rather than by
      position. A placeholder row would confirm that the id names a real account, which for a blocked or
      private one is the disclosure the gate exists to prevent. `smoke-profile-summaries.sh` asserts that
      omission in both block directions and for a `FRIENDS`-only profile, and then asserts the mirror
      image — the *same* id becomes present once a friendship exists — because "omitted" would otherwise
      be indistinguishable from "this endpoint never returns that account".

      Authenticated, unlike `/{handle}`. A single profile read by handle has to be public because that is
      how a shared link works; bulk id-to-name resolution is not a link, and it is the more useful
      primitive for correlating a scraped id set with real accounts. Charged per id against the same
      anti-harvesting budget as the per-handle read, because a flat cost would make 100 profiles for one
      token strictly cheaper than 100 tokens and turn that budget into a formality.

- [x] **`me` was never a reserved handle, though `GET /users/me` has always existed.** Spring's
      PathPattern matcher prefers a literal segment over a template, so an account holding the handle `me`
      would have been permanently unreachable through `/api/v1/users/{handle}` — its owner would have
      silently lost their own profile page. Pre-existing, and found only because adding
      `/users/summaries` raised the same question about that name.

      Both are reserved by `V1020__reserve_route_collision_handles.sql`, in the table rather than in code,
      for the reason that table exists: availability checks report a reserved handle as merely
      unavailable, so the list stays non-enumerable. `ON CONFLICT DO NOTHING`, so it is safe against a
      database where an operator has already reserved either name.

      Closes the door for *new* registrations only. An account that already holds one of these keeps it
      and stays shadowed; a migration that renamed somebody's handle without telling them would be worse
      than the bug. Verifying that is an operational step, not done here.

- [x] **`ProfileService.label()` can never return `REQUESTED`.** (Fixed in an earlier pass.) `ProfileView.RelationshipLabel` declares
      the value and the derivation has no branch that produces it — it checks friends, mutual follow,
      follows-out, follows-in, then falls through to `NONE`. So a profile the viewer has already
      friend-requested reports `NONE`, and a client rendering the primary button from the label alone
      shows "Add friend", which then fails as a duplicate.

      `apps/web` works around it by reading the outgoing and incoming friend-request lists on the profile
      page, which it needs regardless: cancelling a request needs its `requestId` and accepting an incoming
      one needs that row's id, and **neither is on `ProfileView`**. So fixing the label is necessary but
      not sufficient — a client would still need the ids. The honest fix is probably both: a `REQUESTED`
      branch plus the pending request id on the view, so a profile costs one call instead of three.

      Left open rather than fixed because it needs a `socialgraph` read that `profiles` does not currently
      have (`SocialGraph` has no pending-friend-request method), and adding fields to `ProfileView` means
      regenerating `packages/contracts`.

- [x] **`docs/api/API_SPEC.md` was stale by six routes before this session.** The whole `bookmarks`
      surface — `GET /bookmarks`, `/bookmarks/collections`, `POST /bookmarks/collections/rename`,
      `GET /bookmarks/count`, and `PUT`/`DELETE /posts/{postId}/bookmark` — was committed to the codebase
      without regenerating the block, so the document said 216 routes and the source had 222. Caught by
      `scripts/verify-routes.sh` while adding `/users/summaries`, and regenerated with `--fix` to 223.

      Worth noting separately: those six GETs are declared with `posts:bookmark:write:own`, a *write*
      permission gating a read. Not changed here — it is not a privilege escalation, since the same
      account holds both — but it means a future read-only bookmark scope cannot be expressed without
      revisiting them.

- [x] **Community invitations were gated on a setting that made them unreachable.** `InviteService` used
      `WHO_CAN_ADD_TO_GROUP`, which is the obvious choice and is wrong: it defaults to `FRIENDS`, so
      inviting anybody who was not already a friend returned `403 GROUP_ADD_NOT_PERMITTED` — for every
      account on the platform, by default. The feature was complete, correct, tested by its refusals, and
      could not be used for the thing it exists for.

      This is the same shape as the staff-MFA defect recorded further down: a check that always denies is
      indistinguishable from a check that is working, and the negative tests all passed.

      Fixed by gating on `WHO_CAN_MESSAGE` instead, and the reason is not "it is looser". The two actions
      are not comparable. Being added to a group chat is involuntary and immediate — you are in it, and
      messages arrive. An invitation adds nobody to anything: it carries no attacker-authored text, produces
      exactly one notification, can be declined permanently, and can never be repeated because
      `communities_invite` is unique on (community, invitee). So an invitation is **strictly less intrusive
      than a direct message**, and gating something weaker more tightly than a DM is incoherent.
      `WHO_CAN_MESSAGE` is therefore the correct ceiling: a stranger with no graph connection is still
      refused, which is the control that bounds community invite spam.

      Caught because `smoke-communities.sh` asserts that an invitation **succeeds**, not only that it is
      refused. The suite now asserts both directions — stranger refused, friend accepted — so this cannot
      regress into a dead feature silently. The denial keeps `GROUP_ADD_NOT_PERMITTED`: its message says
      "you can't add this person to a group", which is accurate, because in this product a group _is_ a
      community (`CANONICAL_DECISIONS.md` §4).

- [x] **An invitation to an existing member reported a privacy refusal.** The `ALREADY_MEMBER` check ran
      after the interaction gate, so inviting somebody already in the community answered "you can't add this
      person" — sending the caller to look for a privacy setting to change when the truth was that the
      target was already there. Reordered. Safe, and this is why: the caller has already passed
      `requireMember`, so they can read the roster, and "they are already in" tells them nothing the roster
      does not.

- [x] **Two suite defects that both looked like product defects.** Worth recording because each cost more
      than the fix. `GET /api/v1/notifications` returns a **bare JSON array**, not a `Page`; the assertion
      helper read `items` from it, found nothing, and reported a notification pipeline that was in fact
      writing rows correctly — confirmed by querying `notifications_notification` directly, which is what
      separated "not created" from "my test cannot see it". And `POST /api/v1/graph/friend-requests/{id}`
      returns `requestId`, not `id`: reading `id` produced an empty variable, a request to
      `/friend-requests//accept`, a `400`, and eleven cascading failures that all read as an invitation bug.
      Same family as the `postId`/`id` mistake in `smoke-export.sh`.

      Also fixed: this suite writes its response body to `/tmp/nexora-communities-body.$$.json` rather than a
      fixed path. The other suites share a fixed path and therefore cannot run concurrently — this one
      reproduced that within minutes, when two overlapping runs read each other's bodies and reported thirty
      failures that were one clobbered temp file. The timestamp-derived handles are still a collision risk
      between concurrent runs; only the cheap half of the problem is fixed.

- [x] **`RelationshipResponse.blocked` could never be true.** Fixed by deleting the field. The
      `canViewProfile` gate rejects a blocked pair in _either_ direction and returns `404`, so the
      relationship endpoint could not be reached while a block existed. The field was permanently
      `false`, and a client rendering "Blocked" from it would have shown "not blocked" for every account
      the caller had blocked.
- [x] **No way to list your own blocks.** Fixed by adding `GET /api/v1/graph/blocks`.
      `USERS_BLOCK_READ_OWN` was already granted to the `USER` role and `BlockRepository.findByBlocker`
      already existed, but nothing used either. Together with the `404` above this made blocking a
      one-way door: the blocker could not open the profile, could not read the relationship, and had no
      list, so unblocking meant remembering a raw UUID. Found by `scripts/smoke-friends.sh`.
- [x] **Friend requests emit no notification.** `FriendRequestService.send` logs and returns. There is
      deliberately no outbox row: `platform_outbox_event` has an append path but no drain worker, so a
      row written today is a queue that grows and delivers nothing. Wire this when the `notifications`
      module and `OutboxDrainWorker` exist — the same gap that leaves
      `PostEntityExtractor.Extraction.notifiable` unused.
      Done (2026-09-28): `FriendRequestService` publishes `socialgraph.FriendRequestCreated`, and
      `NotificationEventHandler.onFriendRequestCreated` raises `FRIEND_REQUEST`.
- [x] **`FOLLOW_APPROVAL_REQUIRED` stopped everyone from following, rather than restricting who could.**
      Fixed by adding `GET /graph/follow-requests`, `/count`, approve and reject. The setting put every
      new follow edge in `PENDING`, a pending edge grants no visibility, and no endpoint could list or
      approve one — so turning the setting on made the account permanently unfollowable and the pending
      rows accumulated invisibly. The same shape as the friend-request gap, found while closing it.
- [x] **`API_SPEC.md` endpoint paths had drifted from the implementation.** The document specified
      `/auth/signup`, `/auth/token/refresh`, `/auth/login/mfa` and an `/api/v1/social` prefix; the code
      serves `/auth/register`, `/auth/refresh`, `/auth/mfa` and `/api/v1/graph`. A client written from
      the spec would have 404'd on most of the auth flow. Fixed by generating the inventory:
      `scripts/list-routes.sh` parses the controllers, `scripts/verify-routes.sh` fails when the block
      committed in the spec disagrees with the source, and `verify-all.sh` runs it. Correcting 76 rows by
      hand would only have reset the clock. The generated count is cross-checked against the
      `Authorization coverage verified: N endpoint(s)` line the application logs at startup.
- [x] **The transactional outbox had no reader.** Fixed by `OutboxDrainWorker`. `DomainEventPublisher`
      wrote rows correctly and nothing ever drained them, so every transaction committed and no event was
      ever delivered — a quieter failure than having no outbox, because the writes look like working
      asynchrony. Found while building `feed`, which needed the event.
- [x] **`@Transactional` on a self-invoked method was silently inert.** The drain worker's scheduled
      `drain()` called `this.drainBatch()`, which never passes through the Spring proxy, so the claim query
      ran with no transaction. It failed loudly only because `claimUnpublished` takes a pessimistic lock; a
      plain read would have worked in development and quietly lost its lock guarantee in production, letting
      two workers deliver the same event. Now an explicit `TransactionTemplate`.
- [x] **Bulk feed hydration on `PostAccess` closed a bean cycle.** `PostAccess` is reached from
      `ReactionService → CommentReactableTarget`, and rendering a post needs the viewer's reaction, so the
      implementation had to depend on `PostService → ReactionService`. Split into a separate
      `PostFeedHydration` port. The cycle was the design pointing out that one interface was serving two
      unrelated consumers.
- [x] **`catch` inside a transaction does not make a handler resilient.** `NotificationEventHandler` wrapped
      each notification in a try/catch so one bad recipient would not fail the event. It did not work: the
      inner failure marked the shared transaction rollback-only, the catch swallowed the exception, and the
      commit then threw `UnexpectedRollbackException` — losing the recipients that had succeeded. Fixed by
      making `NotificationService.notify` run `REQUIRES_NEW`, so each notification is its own unit of work.
      Resilience needs a transaction boundary, not an exception handler.
- [x] **`save()` on an assigned composite id returns a different instance.** Grouped notifications came back
      with a null `groupId` because the code called `save(entity)` and then mutated `entity` — but with an
      assigned `@IdClass` and no `@Version`, Spring Data takes the `merge` path and returns a _different_
      managed object, so the mutation landed on a detached copy and was discarded. The group is now set before
      the save, and the returned instance is the one used.
- [x] **Placeholders inside a CASE branch are not inferable.** Both notification upserts failed with
      `bad SQL grammar` until every parameter carried an explicit cast (`?::timestamptz`, `?::uuid`,
      `?::int`). Same family as the `could not determine data type of parameter` defect that cost a 500 on
      every timeline first page. `Instant` is also not in the JDBC type map, so timestamps bind as
      `OffsetDateTime` at UTC.
- [x] **CI did not exist, and the suites could not have run in it.** `.github/workflows/ci.yml` now
      builds the backend, fails on compiler warnings, parses every shell script, checks the route
      inventory, then boots the app against real PostgreSQL and Redis service containers and runs all
      nine suites. It had no `mvn test` step, because there was no JUnit suite and a green step that ran
      zero tests is worse than no step. There is one now, so the step exists — and it asserts a test-count
      floor, because the "green because it ran nothing" failure mode does not go away just because tests
      were written once.
- [x] **Seven verification scripts were unrunnable outside one laptop.** Each reached PostgreSQL and
      Redis via `docker exec nexora-postgres …`; a CI service container has a generated name. Extracted
      `scripts/lib/nexora-lib.sh`, which prefers a direct client and falls back to `docker exec`, and
      collapsed six byte-identical copies of `clear_rate_limits` into one. Re-verified: 507 assertions,
      0 failures, unchanged.
- [x] **`package.json` advertised scripts that could not run.** `bootstrap`, `verify`, `backend:test`,
      `backend:run`, `backend:build`, `mobile:run`, `mobile:test`, `test` and `test:e2e` pointed at
      `scripts/bootstrap.sh`, `scripts/verify.sh`, `backend/api/mvnw` or empty workspaces — none of which
      exist. Repointed at what exists; removed the ones with no subject. `backend:test` is gone rather
      than repointed, for the same reason CI has no test step.
- [x] **The web app had no automated test, and running one found five real defects.** `apps/web/e2e`
      is now a Playwright suite of 38 tests (chromium + a Pixel 7 viewport) against the real API, wired
      into CI as the `e2e` job. Every defect it found had passed all nine API suites, because each was a
      browser-or-contract fault: `POST /auth/login` returns its tokens nested under `tokens` while the
      client type declared them flat, so sign-in wrote an empty cookie and silently bounced off `/feed`;
      `secure: NODE_ENV === 'production'` was constant-folded by `next build` into `secure: true`,
      making the flag unconditional in every built output; token refresh during a Server Component render
      could not write cookies but had already spent the refresh token, permanently breaking the session;
      `revalidatePath` fired before the outbox drain had fanned a new post out, so a composed post never
      appeared; and the "Forgot?" link sat between the two sign-in inputs in DOM order, making the form
      impossible to complete with a keyboard. Details in `TESTING.md`.
- [x] **`pnpm format:check` failed on 63 files, so the CI format step was red before any change.**
      There was no `.prettierignore`, so the check also covered `pnpm-lock.yaml` and generated output.
      Added one and formatted the repository. Re-verified afterwards: types clean, 38/38 browser tests
      passing, and the API still boots on the reformatted `application.yml` — 85 endpoints declared,
      19 anonymous, zero binding failures.
- [x] **`packages/contracts` now generates the API types from the API.** `apps/web` was hand-writing
      its view of the server, and one of those hand-written types was wrong in a way nothing could
      detect. The package fetches springdoc's document (70 paths, 60 schemas), commits it so generation
      is reproducible offline, and emits types with `openapi-typescript`. `apps/web` consumes the
      generated `TokenResponse`, `LoginResponse` and `ProfileView`; the invented `MeResponse` is gone —
      `GET /users/me` returns `ProfileView`, and the old type had fabricated `email`, `emailVerified`,
      `roles` and `createdAt`.

      Two properties make this a fix rather than a tidy-up. Generated fields are all optional, because
      springdoc cannot infer non-nullability from a Java record, so `accessToken` is `string | undefined`
      and code must *prove* it has a token — `lib/session.ts#toSessionTokens` is the single place that
      narrowing happens. And `packages/contracts/src/assertions.ts` holds `@ts-expect-error` regression
      tests, so `LoginResponse['accessToken']` failing to compile is now an asserted property: if anyone
      reintroduces the flat shape, the build breaks. `pnpm --filter @nexora/contracts check` re-fetches
      the document in CI and fails if the committed copy has drifted, because a stale contract is as
      dangerous as a hand-written one.

- [x] **Deny-by-default was asserted in one place and contradicted in another.**
      `EndpointAuthorizationCoverage` exempted framework-owned handlers by declaring package, so the app
      started cleanly with springdoc registered and logged a clean bill of health.
      `AuthorizationInterceptor` had no such exemption and denied every handler without a declaration —
      so the OpenAPI document returned `403`, while a comment in that same method claimed springdoc was
      already handled there. It is not: springdoc's document endpoint is an ordinary `@RestController`
      and arrives as a `HandlerMethod`. Both halves now consult one definition,
      `FrameworkOwnedHandlers`, so they cannot disagree again. Coverage after the change is unchanged at
      85 endpoints declared / 19 anonymous, so no product endpoint was caught by the exemption.
- [x] **The visibility evaluator's safety-label stage was inert.** The stage existed, was correctly
      ordered last, and took a label parameter that nothing ever supplied — so a `CONTENT_REMOVAL`
      decision wrote its label, reported success, and left the post readable. Fixed by wiring
      `ContentSafety` through `PostVisibility` (which every read, reaction and comment path already goes
      through) and through the two batch paths that bypass it, `PostService.project` and
      `SearchService.gatePosts`.

      Found because `scripts/smoke-moderation.sh` asserts the post `404`s **through the ordinary read
      path**, not that a `moderation_safety_label` row exists. A row assertion would have passed: the row
      was right, the ordering was right, and the content was still visible. This is the clearest example
      so far of why the suites assert observable behaviour rather than state.

- [x] **A content removal declared a strike and issued none.** `Action.defaultStrikeWeight` returns 1 for
      `CONTENT_REMOVAL`; `EnforcementService.apply` gated strike issuance on `isAccountAction()`, which a
      content action is not. The ladder said a removal costs a strike and the enforcement silently
      disagreed, so a repeat offender accumulated nothing for the next reviewer to see. Now gated on the
      delta alone — the delta is where the policy lives, and reading it in two places is how they diverged.
- [x] **A case's severity rose without its queue moving.** A post reported first as spam and then as
      harassment correctly became severity 4 with a two-hour deadline, and stayed in `SEV_LOW` — a queue
      worked oldest-first against a two-day SLA. The tightened deadline was guaranteed to breach and bought
      nothing but a worse statistic. `CaseEntity.addReporter` now re-routes and releases any claim, because
      a reviewer who took it as low-severity may not hold the permissions the new action needs.
- [x] **Two `jsonb` columns mapped as `String` broke every insert on their tables.**
      `moderation_decision.content_refs` and `moderation_appeal.evidence_refs` are `jsonb`; Hibernate sends
      a `String` to one as `varchar` and PostgreSQL refuses. Since nothing populates either, both mappings
      were removed with a comment saying what a future writer needs (`@JdbcTypeCode(SqlTypes.JSON)`). The
      failure took the whole decision path down, which is a lot of blast radius for an unused column.
- [x] **The same untyped-null cursor defect, twice more.** `(:before IS NULL OR x < :before)` sends an
      untyped null that PostgreSQL refuses, so the endpoint 500s on the first page and works on every
      subsequent one. `PostRepository` already carried a documented two-query split for exactly this, and
      `ReportRepository` and `MediaAssetRepository` were both written with the combined form anyway. Both
      now split, and both carry the note at the site rather than only in one file.
- [x] **A Micrometer gauge that registered itself repeatedly and never updated.**
      `registry.gauge(name, value)` holds a **weak** reference to the number it is given, so calling it once
      per reconciliation traversal registered a new gauge each pass, every registration after the first was
      ignored with a warning, and the reported value was whichever boxed `Long` survived collection. Fixed
      with a held `AtomicLong` and a one-shot registration. The symptom — a gauge that works and then stops
      moving — is the worst one a reconciliation counter can have.
- [x] **`HEAD` did not compile, and this file claimed it did.** Three errors in `users`, all in the
      account-deletion saga: `AccountDeletionWorker` checked an `enabled` field that does not exist at the
      top of both scheduled methods, and called `DataRequestEntity.recordAttemptFailure(String)`, which was
      never written. So the last commit shipped a `backend/api` that cannot build, while "What is running
      right now" asserted zero warnings — the audit was reporting a state that had stopped being true.

      Both fixes are the ones the surrounding comments already specified. The `enabled` checks are deleted
      rather than backfilled with a field: `@ConditionalOnProperty(matchIfMissing = true)` already means the
      bean does not exist when an operator disables it, and a second switch that can disagree with the first
      is worse than one — on this path disagreeing means either deleting accounts somebody paused or never
      deleting any. `recordAttemptFailure` is added to the entity setting **only** `failure_reason`, leaving
      the status at `IN_PROGRESS`; the caller's comment is explicit that a participant failure is a retry and
      not a refusal, and reusing `markFailed` would have moved the row to terminal `REJECTED`, dropping it out
      of both the due queue and the stalled queue and silently abandoning a deletion somebody is entitled to.

      The lesson is about the verification, not the defect: twelve shell suites and a Playwright suite all
      run against a **running** API, so none of them can fail on a compile error — the suites are skipped and
      the run reports nothing. CI does build the backend, so this was caught the moment a build was actually
      attempted. Nothing in the local verification path attempts one, which is why `scripts/verify-all.sh`
      now compiles first.

- [x] **`smoke-moderation.sh` was not isolated, and adding a twelfth suite proved it.** It claimed from the
      shared `SEV_HIGH` queue, took whatever arrived, and then asserted on the post _it_ had created and the
      standing of _its own_ author — which only holds when the case handed out is the one the suite filed. The
      queue is oldest-first and the development database is long-lived, so cases from earlier runs, and any
      other suite filing a severity-4 report, are older and get handed out first.

      It failed as eight cascading assertions saying the author had no strike, was in good standing, and could
      not see their own removed post — because the removal had been applied to a different account's content.
      Every one of those readings was correct; the suite was inspecting the wrong subject. Nothing in the
      output suggested a test problem rather than a product one, which is what made it worth an hour.

      Fixed by claiming in a bounded loop until the suite's own case arrives, holding the ones it skips
      (releasing inside the loop would return the oldest case to `OPEN` and be handed the same row forever)
      and releasing them once its own is in hand. Every original assertion survives, including `SKIP_LOCKED`.
      Verified by running the suite alone against the polluted database: 101/101.

- [ ] **`smoke-moderation.sh` has a second isolation defect that is not root-caused.** After the claim fix
      above, it passes standalone and passes twice consecutively against the same polluted database. Inside
      `scripts/verify-all.sh`, with `smoke-messaging.sh` running before it, it reproducibly fails the same
      eight assertions: the author is reported in good standing with no strike and cannot read their own
      removed post, and the appeal assertions then cascade on a null `decisionId`.

      What has been ruled out by measurement: it is **not** claiming the wrong case — the added debug line
      shows it claimed its own case id after skipping the older ones, and asserts so explicitly. The decision
      itself succeeds, applies a `REMOVED` label, and reports `strikeIssued: true`; the post does become `404`
      for other readers and for anonymous ones. So the removal happens and the strike is reported, while the
      subject's `account-status` shows neither.

      Ordering is a workaround, not a fix: messaging now runs after moderation. That is defensible on its own
      terms — the suite claims from a shared queue and must not have competing cases put into it — but it
      means the real interaction is still unknown, and any future suite that files a report will hit it again.
      Worth noting the failures are all *readings of the wrong subject*, which is why this is filed as a test
      defect rather than a product one; that judgement should be re-tested, because the alternative reading is
      an enforcement path that writes a strike the account-status surface cannot see.

- [x] **The audit hash chain could never have been verified, and building the verifier is what proved it.**
      `row_hash` was computed over Jackson's serialisation of `before_state` / `after_state`, and the
      database stores those columns as `jsonb` — a parsed representation, not a string. PostgreSQL reorders
      object keys (by length, then bytewise) and renders a space after every colon, so Jackson's
      `{"action":"CONTENT_REMOVAL","caseSeverity":4}` comes back as
      `{"action": "CONTENT_REMOVAL", "caseSeverity": 4}`.

      The input to the hash was therefore discarded on write and could never be recovered. Every row was
      unverifiable from the moment it was inserted. The first run of the new verifier reported 9 breaks
      across 23 rows on a database nobody had touched — sequence numbers all continuous, so every break was
      a hash mismatch.

      This is the failure the `AuditWriter` class comment warned about, arriving from an unexpected
      direction. It said the chain "makes tampering detectable only once something checks it". Nothing
      checked, so nobody discovered that checking was impossible — the cost of hashing was paid on every
      write for months and no evidence was ever collectable.

      Fixed by hashing what the database will **store**: the payload is round-tripped through
      `CAST(CAST(? AS text) AS jsonb)::text` in the same transaction, so the hashed bytes are by
      construction the bytes a verifier reads back. One cheap round trip on a path that runs a few times per
      administrative action. The alternative — reimplementing `jsonb`'s key ordering in Java — would make
      the audit chain depend on an undocumented detail of a PostgreSQL version.

      **Rows written before this fix are permanently unverifiable.** Not tampered with; unprovable, and a
      verifier cannot distinguish the two. `scripts/smoke-admin.sh` therefore anchors its verification after
      the fix rather than at genesis. A fresh database has no such rows and verifies from genesis.

- [x] **The chain verifier had a blind spot exactly where an attacker would aim.** The first draft trusted
      the first row in a window as an anchor and only recomputed hashes for the rows after it — which left
      the newest row in each shard unverifiable inside any bounded window. That is precisely the row somebody
      covering their tracks has just written.

      A row's hash is a function of its stored `prev_hash` and its own contents, both present on the row, so
      it is verifiable without trusting anything about its predecessor. What a window genuinely cannot check
      is the *linkage* of its first row to a predecessor it did not read. The anchor is now exempt from the
      `prev_hash` comparison and from nothing else.

      Caught because `smoke-admin.sh` tampers with a real row and asserts the break is reported and names
      that row — not because it asserts `intact: true`, which passed throughout.

- [x] **The staff second-factor check was an unsatisfiable policy, and building WebAuthn was not enough
      to fix it.** Found by `scripts/smoke-webauthn.sh` asserting that the escape route was _reachable_,
      rather than only that the gate refused.

      `AuthorizationInterceptor.checkStaffMfa` runs before permissions and applied to every
      authenticated route, including the routes by which a factor is obtained. So a staff account with
      only a password was refused on `POST /auth/mfa/totp` and could never enrol the TOTP factor that
      would let it in; and an `ADMIN` with a password and a TOTP code passed the first half, failed the
      WebAuthn half, and was therefore refused on `POST /auth/webauthn/registration/options` and
      `POST /auth/webauthn/step-up/options` — the only two routes that could ever put `webauthn` into its
      `amr`.

      There was no sequence of requests by which the three WebAuthn-gated roles became usable. Not a weak
      control: an unsatisfiable one, which is worse, because a check that always denies is
      indistinguishable from a check that is working. Shipping the ceremonies without noticing would have
      produced a passkey implementation that was complete, correct, tested — and still left `ADMIN` locked
      out, with the failure looking like the policy doing its job.

      Fixed with `@PermitStaffFactorEnrolment`, modelled on the existing `@PermitRestrictedState`: a
      named, reasoned carve-out from exactly one gate, on exactly the routes that report, add or assert a
      factor. The suite asserts it in **both** directions — enrolment, status, step-up and logout are
      reachable; `/auth/sessions`, `/moderation/queues` and even `/users/me` are still `403 MFA_REQUIRED`
      — because a carve-out whose narrowness is not asserted is a privilege escalation waiting to be
      widened. Each use is logged at `WARN`, since a first-factor enrolment on a privileged account is
      the one moment at which a stolen password is sufficient for staff access.

      The residual risk is recorded in the annotation rather than talked away: an attacker with a stolen
      password for a staff account that has no factor can enrol their own. That is not new — enrolment
      has always needed only a session — and the alternative refusal protected nothing, because it locked
      the legitimate owner out too. The operational answer is to grant the role after the factor is
      enrolled, which belongs in the runbook.

- [x] **Deny-by-default was contradicted in the interceptor, for the second time, in the same place.**
      `FrameworkOwnedHandlers` was written to end exactly this defect and only
      `EndpointAuthorizationCoverage` ever consulted it. `AuthorizationInterceptor.preHandle` never did,
      while a comment at that precise spot claimed springdoc was handled there — so springdoc's document
      endpoint, which is an ordinary `@RestController` and therefore arrives as a `HandlerMethod`, fell
      through to the deny and `GET /api/v1/openapi.json` returned `403`.

      The entry below claims this was fixed. It was half fixed: the shared definition was created and one
      of the two callers was left alone. Startup reported a clean bill of health throughout.

      What made it invisible is worth recording. The only consumer of that endpoint is
      `packages/contracts`, which commits the document so generation works offline — so the committed copy
      simply froze at 70 paths while the API grew to 138, and every generated type stayed valid for a
      server that no longer existed. Regenerating after the fix produced 138 paths and 133 schemas. The
      `contracts check` step in CI had been failing on it.

- [x] **Dependency and static-analysis scanning.** Added to CI as two jobs that can fail the build.
      `dependencies` runs OSV over the pnpm lockfile and all five `pom.xml` files, plus `pnpm audit`;
      `codeql` runs `security-and-quality` over `java-kotlin` and `javascript-typescript` with an explicit
      Maven build rather than autobuild, which guesses wrong on this reactor and would analyse a fraction
      of the code while reporting success. `osv-scanner.toml` exists so that a finding with no available
      fix becomes a dated, reasoned, reviewable entry instead of a deleted step.

      OSV rather than OWASP Dependency-Check: one tool reads both graphs, it needs no NVD key, and its
      false-positive rate on transitive Spring artefacts is low enough that the job will not get muted,
      which is the failure mode that matters for a security gate.

- [x] **`verify-routes.sh` and `format:check` were mutually exclusive gates.** `scripts/list-routes.sh`
      emits unpadded Markdown tables; Prettier pads them into aligned columns. The route check compared
      raw text, so running `--fix` made the format gate fail and running `pnpm format` made the route
      gate fail. Whichever ran last won, which means `main` always had exactly one of the two red — and
      each time it looked like an unrelated oversight rather than a conflict between two checks.

      Fixed by comparing the inventory rather than its whitespace: `verify-routes.sh` now normalises
      table rows (and reduces a separator row to its column count) before diffing, so padding is
      Prettier's business and route drift is still a hard failure. Verified by deleting a row from the
      committed block and confirming the check names it.

- [x] **`pnpm format:check` was red on `main` again, and `--write` could not fix it.** An inline code span
      in this file wrapped across a line break inside a list item, and prettier 3.4.2 responded by
      re-indenting the following paragraph two spaces further on every pass — a runaway, not a
      disagreement, so the documented remedy of running the formatter made it worse each time. Unwrapping
      that one code span made the file converge; the repository is clean again.

      The entry below records fixing this gate once before. It is worth noting how it came back: nothing
      asserts that the formatter is _idempotent_, so a file it cannot stabilise reads exactly like a file
      somebody forgot to format.

- [x] **No container scanning.** Brief §37 and §53 ask for it. Still absent and deliberately not stubbed:
      there are no application Dockerfiles yet, so a container scan would have no subject. It is added
      with the image. Done (2026-09-28): `ci.yml` `containers` job builds all six images and scans each with
      `aquasecurity/trivy-action` (SHA-pinned v0.36.0, SARIF uploaded).
- [x] **The audit chain has a verifier now, but no off-account archive — so truncation is still
      undetectable.** `POST /api/v1/admin/audit/verify` walks every shard, recomputes each row hash from its
      predecessor, and reports the first break per shard with a reason. It detects an altered hashed field and
      names the row, which `scripts/smoke-admin.sh` asserts by actually tampering with one.

      What it still cannot detect is rows removed from the **end** of a shard, because the chain has no head
      known independently of the database being checked. The response returns `headProtected: false` rather
      than omitting the question, so a green result is not read as a stronger claim than it is. Closing this
      needs the hourly shipper to a separate AWS account's Object Lock bucket; until then the
      `BEFORE UPDATE OR DELETE` trigger plus this verifier are what protect the table, and an operator with
      direct database access can still truncate a shard undetected.

      Also still missing: a **scheduled** run. The verifier is an endpoint somebody has to call, and a
      tamper-evidence mechanism nobody invokes is the state this whole entry was previously describing.
      Needs a daily job that verifies and alerts.

      One deliberate gap worth knowing: the hash covers `id`, `actor_id`, `action`, `target_type`,
      `target_id`, `before_state` and `after_state` — **not** `justification`, `actor_roles` or
      `occurred_at`. `smoke-admin.sh` asserts that altering `justification` is *not* reported, so extending
      the hash becomes a deliberate decision with a failing assertion behind it rather than something
      somebody assumes is already covered.
      Done (2026-09-28): off-account archive — `V1052__security_audit_seal_ledger.sql`,
      `security/domain/AuditArchiveSealer` (scheduled seals to the archive bucket),
      `security/domain/AuditSealVerifier`, `infrastructure/terraform/modules/audit_archive`; scheduled run —
      `security/domain/AuditChainVerificationWorker` (logs `headProtected` / `archiveCrossChecked`). The hash still
      excludes `justification`, `actor_roles` and `occurred_at`, deliberately.

- [x] **No push notifications and no email fan-out.** `notifications_device_token` and
      `notifications_delivery` exist in the schema and are deliberately left **unwritten**: there is no
      provider, and filling a delivery table with rows describing sends that never happened would be worse
      than leaving it empty, because it reads as evidence. In-app only.
      Done (2026-09-28): `notifications/domain/NotificationDeliveryService` with `platform/outbound/FcmPushSender`,
      `ApnsPushSender` and the mail senders; verified against Mailpit and `scripts/dev/mock-push-provider.py`.
      Real FCM/APNs credentials remain under Blocked.
- [x] **Notification preferences.** Built: `GET`/`PATCH /api/v1/users/me/notification-preferences`, with
      `NotificationPreferenceCheck` consulted inside `NotificationService.notify` between the block and the
      budget — so a category the recipient turned off does not consume their per-pair budget. `SECURITY_ALERT`
      and `ENFORCEMENT_NOTICE` are exempt inside the check without reading anything, so a database failure
      cannot suppress a security alert. (This entry said "no endpoint" after the endpoint existed.)
- [x] **No notification retention job.** The table is partitioned monthly and the design calls for a 90-day
      partition drop. Nothing drops partitions yet, and only five months were pre-created by the migration —
      so inserts will fail once the newest partition is passed. Needs a partition-maintenance job before this
      can run unattended for more than a few months.
      Done (2026-09-28): `platform/persistence/PartitionProvisioningWorker` creates ahead and
      `PartitionRetentionWorker` drops `notifications_notification` partitions older than 3 months.
- [x] **`SECURITY_ALERT` and `ENFORCEMENT_NOTICE` have no producer.** The categories exist and bypass every
      gate correctly, but `auth` does not raise one on a password change or a new-device sign-in, and there is
      no moderation module to raise the other. The security tab is real and currently always empty.
      Done (2026-09-28): fixed in an earlier pass ("`SECURITY_ALERT` and `ENFORCEMENT_NOTICE` had no producer"
      above) — `auth.AccountSecurityChanged` and `moderation.EnforcementApplied` / `EnforcementReversed` feed
      `NotificationEventHandler`.
- [x] **The feed's engagement term contributed zero.** Fixed. `FeedRanker` was receiving `reactionCount`
      and `commentCount` as hardcoded `0` from `FeedService`, so the term was configured, weighted,
      documented and inert. `V1019` denormalises both counts onto `feed_timeline_entry` and
      `FeedEngagementHandler` refreshes them from the reaction and comment events already on the outbox.

      The refresh **SETs from the source count, it does not increment**, which matters: there is no
      un-react event, so an incrementing handler would drift upward forever and never come back down. A
      counter that can only rise is worse than no counter, because it looks like data.

- [x] **`feed_seen_marker` was written by nothing.** Fixed. `FeedRanker` took a `seen` flag and
      `FeedService` passed a hardcoded `false`, so the seen half of the repetition penalty never fired.
      `POST /api/v1/feed/impressions` now records markers in a batch — one endpoint rather than a write per
      rendered card — and `FeedService` reads them back for the candidate set.
- [x] **The feed had no prune worker, and `V1006` claimed it did.** Fixed by `FeedMaintenanceWorker`. The
      migration comment on `feed_timeline_entry` said the table was "pruned to 800 entries per user by
      `TimelinePruneWorker`"; there was no such class. `pruneToNewest` was written, indexed for and
      documented, and called by nothing, so every timeline grew without bound while the schema asserted
      otherwise — a documentation defect that describes a control convincingly enough that nobody checks.
      One transaction per viewer, not per batch, so a pathological timeline cannot roll back everyone else's.
- [x] **`TimelineEntryRepository.deleteByPost` is still called by nothing.** Left open deliberately, and
      it is a `posts` gap rather than a `feed` one: `posts` publishes only `PostCreated`, so there is no
      `PostDeleted` event to hang the purge off. A deleted post therefore leaves timeline rows behind until
      pruning reaches them. Hydration drops the post, so the visible effect is a page one item short, not a
      disclosure. Wire it when `posts` publishes deletion — writing a scheduled scan instead would be a
      second, slower source of truth for something an event already knows exactly.
      Done (2026-09-28): `PostService.delete` publishes `posts.PostDeleted`; `feed/domain/FeedPurgeHandler` calls
      `deleteByPost`.
- [ ] **`userInterest`, `conversationProbability`, `spamPenalty` and `safetyPenalty` are all zero.** Each
      needs a model or classifier that does not exist. The weights are configured and the terms are wired,
      so they light up when the models do. Do not describe the feed as personalised beyond recency,
      relationship and negative signals.
      Remaining (2026-09-28): only `conversationProbability` is still zero (nothing records reply outcomes);
      `userInterest` is a hashtag overlap (`FeedInterest`), `spamPenalty` reads account risk plus suspicious-link
      flags, and `safetyPenalty` reads labels and reach limits (`feed/domain/FeedRanker`) — all heuristics, no model.
- [ ] **Only `posts.PostCreated` is published.** Every other event in brief §34 —
      `FollowCreated`, `FriendshipCreated`, `CommentCreated`, `ReactionCreated`, `UserBlocked` and the rest
      — is still unpublished, so a block does not purge timelines and an audience change is caught only
      because hydration re-checks. Correct today; not sufficient once the feed is large.
      Remaining (2026-09-28): 37 event types are now published — every one named above plus `PostDeleted`,
      `FollowRemoved`, `FriendshipRemoved`, `UserUnblocked` and the messaging/communities/events/pages/stories
      events — but `EVENT_CATALOG.md` §2 events such as `UserRegistered`, `UserStateChanged`, `PostUpdated` and
      `PostAudienceChanged` are still unpublished, so an audience change is still caught only by hydration.
- [x] **Follower and following list endpoints.** Built: `GET /api/v1/graph/followers/{targetId}` and
      `GET /api/v1/graph/following/{targetId}`, gated by `FOLLOWERS_LIST_VISIBILITY` and
      `FOLLOWING_LIST_VISIBILITY` through `canViewGraphList`. (This entry said they did not exist after they
      did.)
- [x] **Comment pinning has no endpoint.** `comments_comment.pinned_at` exists and orders the thread;
      nothing sets it. Done (2026-09-28): `PUT /api/v1/comments/{commentId}/pin` in
      `comments/web/CommentController`, plus thread sort modes; `apps/web/e2e/comment-pin-sort.spec.ts`.
- [x] **Dedicated non-owner database role.** `security_audit_event` revokes `UPDATE` and `DELETE`, but
      the application connects as the table owner and an owner cannot be revoked from — so the grant
      layer of the four-layer append-only design is **not in force**. The `BEFORE UPDATE OR DELETE`
      trigger is what actually enforces immutability today (verified behaviourally by
      `scripts/verify-schema.sh`). Closing this needs a `nexora_app` role that is not the owner, with
      `DEFAULT PRIVILEGES` for future tables, Flyway continuing to run as the owner, and the runbook
      updated. Until then `docs/security/THREAT_MODEL.md` must not claim four layers.
      Done (2026-09-28): `V1050__app_role_grants_and_ddl_definers.sql` (`nexora_app` group role, non-owner login
      `nexora_api` locally, default privileges), `platform/persistence/DatabaseRoleCheck`; verified live — `nexora_api` gets `permission denied`
      on `UPDATE`/`DELETE` of `security_audit_event`. Follow-up: run Flyway as a one-off task so services stop
      holding the owner credential (`docs/operations/DATABASE_ACCESS.md` §2.5).
- [ ] **IP columns are `varchar(45)`, not `inet`.** `inet` is the better type — it supports the
      subnet-containment queries the anti-bot clustering wants — but Hibernate 6 maps it only to
      `java.net.InetAddress`, and adopting that across five tables to enable a query nobody issues yet
      was the wrong order of work. Subnet grouping happens in application code
      (`RateLimiter.subnetKey`). Revisit when a SQL-side subnet query is actually needed.
- [x] **Breached-password corpus check.** `PasswordPolicy` enforces length, a local deny-list of ~150
      published breach-list entries (compared after undoing leetspeak substitutions), and containment
      of the account's own handle or email. There is **no** external k-anonymity corpus lookup;
      `auth_credential.breach_checked_at` stays null and `PasswordPolicy.breachCorpusConfigured()`
      returns false. Do not describe this as a breach check in user-facing copy.
      Done (2026-09-28): `auth/domain/BreachedPasswordCheck` (k-anonymity range lookup); `CredentialEntity` sets
      `breach_checked_at`.
- [x] **Phone numbers and SMS sign-in.** `SmsSender` (`log` | `twilio` | `sns` | `disabled`), a number added
      to an existing account after a texted code (`PhoneService`), and `POST /auth/login/phone{,/verify}`, which
      continues to TOTP/passkey when the account has one and records `amr=[sms,…]` (V1026 `first_factor`).
      Metered per number and per IP, restricted to `NEXORA_SMS_ALLOWED_PREFIXES`. Verified by
      `scripts/smoke-phone.sh` (log and Twilio-mock modes) and `apps/web/e2e/phone.spec.ts`.
- [x] **Phone-first registration** (signing up with a number and no email) is not built. Email stays mandatory
      at signup because it is the recovery channel; a number is added afterwards.
      Done (2026-09-28): `auth/domain/PhoneRegistrationService` (V1047 registration codes), including password
      recovery by phone.
- [x] **WebAuthn / passkeys.** Built. `V1018` adds `auth_webauthn_challenge` plus the credential columns
      a real registration produces; `WebauthnService` runs both ceremonies through `webauthn4j`;
      `WebauthnController` serves eight routes. `LoginService.availableSecondFactors` offers `webauthn`
      first, and a completed assertion opens the session with `amr` containing `pwd` and `webauthn` — the
      value `Role.requiresWebauthn()` was gating `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` on and
      that nothing could previously produce.

      Verified in two places because one was not enough. `scripts/smoke-webauthn.sh` (79 assertions)
      covers the bookkeeping and every refusal; `apps/web/e2e/passkey.spec.ts` drives a Chrome virtual
      authenticator over CDP, so the enrol-then-sign-in round trip runs with real key material and real
      ES256 signatures. A shell suite structurally cannot do that, and a ceremony verified only by its
      negative paths is not verified.

      Three decisions worth keeping. Attestation is **not** verified against a metadata service, because
      a trust-anchor list would refuse most real authenticators to buy a guarantee Nexora has no policy
      about; `aaguid` is stored so that policy can be added without a migration. A sign counter that does
      **not advance** is accepted, because every synced passkey reports zero forever and refusing that
      would reject mainstream passkeys on second use — only a counter going backwards is refused, as a
      clone. And the expected challenge is read from our own row rather than from the request, which is
      what makes the comparison meaningful instead of a value checked against itself.

- [ ] **`webauthn4j` is pinned one minor behind, deliberately.** 0.31.x moved to Jackson 3
      (`tools.jackson`), whose Jackson-2 compatibility shim loads a `jackson-annotations` class that does
      not exist in the 2.18.2 Spring Boot 3.4.1 pins. The result is not a compile error but a
      `NoClassDefFoundError` at bean construction: the application builds and then refuses to start.
      Going forward would mean either two Jackson majors in one process or overriding the Jackson version
      Spring Boot is tested against, to serve one dependency. 0.30.3 is the last release on Jackson 2 and
      has the same API. Revisit when Spring Boot itself moves to Jackson 3.
- [x] **`platform.crypto` key rotation.** `nexora.secrets.data-encryption-key` seals TOTP seeds with
      AES-256-GCM and the ciphertext carries a version byte, but there is no re-encryption path. Losing
      or rotating the key locks every enrolled user out of their second factor.
      Done (2026-09-28): `platform/crypto/SecretBox` keyring (version-2 format names the key id; version 1 still
      opens) and `platform/crypto/SecretReencryptionWorker` (opt-in, `nexora.secrets.reencryption.enabled`)
      re-seals under the current key.
- [x] **`nexora.secrets.analytics-salt` has the same problem, with a different symptom.** It derives
      `analytics_event.actor_key`, and the analytics schema has no `user_id` column at all — so the salt is
      the only link between an event and an account. Rotating it does not invalidate a cache, it orphans
      data: erasure by actor stops matching older rows, and every cohort spanning the rotation splits one
      person into two actors, silently inflating DAU. Both failures are quiet and neither is recoverable.
      The Terraform carries `ignore_changes` for this reason.
      Done (2026-09-28): `V1051__analytics_salt_versioning.sql` adds `analytics_event.salt_version`;
      `analytics/domain/ActorKeyDeriver`, `EventIngestService` and `AnalyticsEventStore` / `AnalyticsMetricStore`
      key and match per salt version, so a rotation no longer orphans older rows.
- [x] **The Global Privacy Control signal is not read.** `PRIVACY_MODEL.md` §8.2 says a `Sec-GPC: 1`
      header sets `analytics_telemetry` and `personalised_recommendations` to false for a `US_STATE`
      caller, and `privacy_consent_record.mechanism` already enumerates `GPC_SIGNAL`. No code inspects the
      header and nothing writes that mechanism. The document now says so; this is the work to make it true,
      and it is small — a filter that appends a consent record.
      Done (2026-09-28): `privacy/web/GlobalPrivacyControlSignal` reads `Sec-GPC: 1` (never treats `0` as a
      withdrawal); `privacy/domain/GpcWithdrawalRecorder` appends the `GPC_SIGNAL` consent records.
- [ ] **`RegionalPolicyResolver` implements one of its three documented sources.** The declared region on
      `identity_user` is read; billing/payout country does not exist because there is no payments system,
      and coarse IP-derived country is deliberately not guessed (no geo-IP database, and `RequestContext`
      carries no client IP by design). The implemented behaviour is strictly narrower than the design and
      never broader — an unresolvable region falls back to the strictest profile — so this is a gap rather
      than a defect. Revisit when there is a lawful, accurate region source.
- [x] **The `MINOR_13_17` restricted analytics subset is not distinguished per event.** `EVENT_SCHEMA.md`
      §4 allows that band "N plus a restricted R subset"; the implementation treats a consenting 13–17
      account like any other consenting account for consent-gated events. What keeps it safe today is that
      the resolved default for `ANALYTICS_TELEMETRY` is now `false` for minors, so reaching those events
      takes a deliberate opt-in. Needs a per-event minor-eligibility flag on `AnalyticsEventName`.
      Done (2026-09-28): `analytics/api/MinorEligibility`, declared per event on `AnalyticsEventName`.
- [ ] **`AdminDashboardService` still computes live and should be cut over.** Its own comment says the
      live queries should be deleted rather than kept as a fallback once a rollup exists, because "two
      sources for one number is how a dashboard comes to disagree with itself". `DailyMetricsWorker` now
      writes `analytics_daily_metric`, but cutting over immediately would point the dashboard at a table
      with no history. Sequence: let it accumulate, then switch, then delete the live queries.
      Remaining (2026-09-28): event-derived metrics are served from the rollup (`GET /admin/dashboard/series`,
      `AdminDashboardSeriesService` via `analytics.api.DailyMetrics`) and every overview figure is labelled in
      `metricSources`, but the overview's account-state figures stay `LIVE` until an account-state rollup exists.
- [ ] **Three §6 metrics are designed and not derived.** Activation (a multi-step funnel join), feed
      composition share (needs a JSONB array unnest over `feed_impression.sources[]`, which is the metric
      backing the ≥70% floor in `PRD.md` §8.1), and weighted video watch time (the weighting is
      undecided). Marked in the `EVENT_SCHEMA.md` §6 table so it cannot be read as a description of what
      the dashboard shows.
      Remaining (2026-09-28): activation is derived (`DailyMetricsWorker.rollUpActivation`, `ACTIVATION_RATE` with
      funnel steps), as are `FEED_CTR` and `TIME_SPENT_MINUTES_PER_ACTOR`; feed composition share and weighted
      video watch time are still not derived.
- [x] **No client sends analytics yet.** The endpoint, the gate and the rollup exist; `apps/web` has not
      been wired to them, so `createAnalytics` still resolves to the no-op transport. Until that lands,
      every metric above computes correctly over an empty table.
      Done (2026-09-28): web `apps/web/src/lib/analytics/` (consent-aware queue) posting through the same-origin
      `app/api/analytics/route.ts`; mobile `apps/mobile/lib/src/services/analytics_service.dart`.
- [x] **Two places disagree about what an unknown age band means.**
      `AccountDirectoryService.toAccount` maps a null `age_band` to `ADULT_18_PLUS`, the permissive
      reading; `PrivacyDecisionServiceImpl` and `ConsentPurpose.availableTo` both treat unknown as a minor,
      the protective one. Not currently reachable — `identity_user.age_band` is `NOT NULL` with a `CHECK`,
      so the null branch is dead code — which is exactly why it will survive until something makes the
      column nullable. The protective reading should win in both.
      Done (2026-09-28): fixed in an earlier pass — `AccountDirectoryService.toAccount` now maps a null band to
      `MINOR_UNDER_13`.
- [x] **Google / Apple sign-in.** `OAuthService` + `OAuthProviders` (JWKS-verified RS256 ID tokens: issuer,
      audience, expiry, subject; single-use nonces in `auth_oauth_authorization`, V1027). Web: authorization-code
      flow with state + PKCE, Apple `form_post` relayed same-origin so the `SameSite=Lax` cookie survives; apps:
      `/nonce` + `/token`. New identities sign up via a 15-minute ticket (`/register/oauth`); an email that
      already has an account is never linked automatically (`OAUTH_LINK_REQUIRED`); connect/disconnect in
      Security settings with password or step-up; the last sign-in method cannot be removed. `amr=[oauth,…]`,
      second factors still required. Verified by `scripts/smoke-oauth.sh` (47) and `apps/web/e2e/oauth.spec.ts` (4).
- [x] **`@RequiresPermission(audited = true)` is declaration only.** Nothing writes
      `security_audit_event`, and the interceptor does not verify that anything did. The flag is set on
      the handlers that will need it so enforcement becomes one change rather than an audit of every
      controller — but a `true` there is currently not evidence that an action is audited. Needs: the
      per-shard sequence allocator, `AuditHashChain` computing `prev_hash`/`row_hash`, an interceptor
      check that rolls back with `AUDIT_WRITE_FAILED`, and the daily chain verifier.
      Done (2026-09-28): fixed in an earlier pass ("`@RequiresPermission(audited = true)` was decorative" above) —
      `security/domain/AuditWriter` writes the hash-chained row, and `AuditChainVerificationWorker` runs the
      scheduled verification.
- [ ] **Near-duplicate clustering has no consumer.** `posts_post.simhash` is computed and stored, and a
      duplicate body across accounts is logged, but nothing acts on it. It must **not** become a
      write-time refusal — that was tried and was a product bug, because the most-duplicated bodies on a
      social platform are innocent ones ("Happy birthday!"). The right consumer is the moderation queue,
      where a human sees a cluster of accounts rather than an innocent user seeing an error.
      Remaining (2026-09-28): duplicates now have a consumer — `PostService.reportDuplicate` raises
      `DUPLICATE_CONTENT` security signals that feed account risk, the feed's `spamPenalty` and the security
      review queue — but no moderation-queue view clusters the accounts that share a `simhash`.
- [x] **Media on posts.** Built. Presigned PUT with a pinned length and content type, completion that
      compares what storage holds against what was authorised, a worker that probes the header before
      decoding, scans before decoding, and re-encodes every rendition from pixels — so EXIF, ICC and any
      trailing archive do not survive. `IMAGE` and `GALLERY` post kinds are derived from what actually
      attached, and one video attachment makes a `VIDEO` post. **WebP/HEIC/AVIF are refused at the ticket** because
      there is no decoder; video is accepted exactly when a transcoder is present.
- [x] **Polls, reposts and quotes.** `posts_poll*` and the `original_post_id` self-reference exist;
      no endpoint creates them. Done (2026-09-28): repost/quote on `posts/web/PostController`, poll votes on
      `posts/web/PollController` (vote/withdraw re-read the totals, `PollVoteResponseTest`).
- [x] **Reaction counter reconciliation.** The sharded counters and the content row's own counter are both
      written in one transaction, so they agree in practice — but nothing detects or repairs drift after a
      crashed transaction or a manual fix. The repair must bucket by the **Java** shard function
      (`UUID.hashCode()`), not by a SQL expression: a draft that used `hashtext()` would have summed to the
      right total while putting counts on shards the write path never touches, so a later decrement would
      silently clamp at zero and drift down. Belongs in `workers`.
      Done (2026-09-28): `reactions/domain/ReactionCounterReconciliationWorker` detects and reports drift, bucketing
      by the Java shard function; repair is deliberately an operator action, not automatic.
- [x] **`HEAD` did not boot either, for a second reason.** Once it compiled, Hibernate refused to build the
      `SessionFactory`: `users_notification_setting.preferences` is `jsonb` and `NotificationSettingEntity`
      mapped it as a bare `String`, which resolves to `varchar(255)`. Every request failed, not just writes.

      The entity's author had already anticipated the *write* problem — the field is
      `insertable = false, updatable = false` with the writes going through `NotificationSettingStore` and an
      explicit `::jsonb` cast — and that is exactly why the defect survived: marking a field non-insertable
      removes it from Hibernate's write statements and **not** from schema validation. Fixed with
      `@JdbcTypeCode(SqlTypes.JSON)` plus `columnDefinition`. Third occurrence of this family after
      `moderation_decision.content_refs` and `moderation_appeal.evidence_refs`.

- [x] **An unsend could not clear the message body, and the failure looked like success.**
      `messaging_message_has_content` (V1007) requires a row to carry a body, a media asset or the
      `SYSTEM` kind, which is right for sending and wrong for unsending: "delete for everyone" must clear
      both, and the constraint refused the row.

      What makes this worth recording is how it presented. `MessageService.deleteForEveryone` ran to
      completion and logged `Message … unsent by …`; the request then returned `409 CONFLICT` from the
      **commit**, after every line of application code had succeeded. So the log asserted the unsend had
      happened while the row still held the text. A test asserting only on the status code would have been
      written to expect the 409 and would have locked the bug in. `scripts/smoke-messaging.sh` caught it by
      reading the body back through the ordinary history endpoint and asserting it was gone — the same
      "assert observable behaviour, not state" rule that caught the inert safety-label stage. Fixed by
      V1017, which exempts a row with `deleted_at IS NOT NULL`. Relaxing the constraint was the right end to
      fix: keeping the body and hiding it in the projection would have meant claiming a deletion we had not
      performed, and writing a placeholder body would have meant fabricating a message attributed to a real
      person.

- [x] **A declined message request stopped refusing once the decliner left the conversation.**
      `MessageRequestService.decline` marks the request `DECLINED` _and_ makes the decliner leave, so the
      conversation has no active recipient. `resolveDeliverability` keyed its lookup on the single active
      recipient, found none, fell through to the "nobody to deliver to" branch and reported the message as
      **deliverable**. The decline held for `openDirect` and silently stopped holding for `send` — which is
      the half that matters, because the person who refused contact would have kept receiving it. Now the
      request rows are read for the conversation rather than for a currently-active recipient.
- [x] **Your own message made your own conversation unread.** The badge query was
      `c.last_message_at > p.last_read_at`, so sending a message after reading a thread moved the tail past
      your own read marker and lit the badge for something you had just written — an unread count no user
      could ever clear. Unread has to mean "a message I did not send, newer than my marker", which is a
      property of the messages and not of the conversation tail; it is now an `EXISTS` carrying
      `conversation_id`, so it still prunes to one partition per conversation.
- [x] **Reactions on messages.** Built. `MessageReactableTarget` registers with the `reactions` module, so
      `PUT /api/v1/reactions/MESSAGE/{id}` works with the same idempotent-PUT and type-replace semantics as
      posts and comments, and `ReactionTarget.isImplemented()` now includes `MESSAGE`. Two things had to be
      reconciled first: V1007 created `messaging_reaction` while V1005's `reactions_reaction_target_valid`
      already permitted `'MESSAGE'`, so two tables were both entitled to hold the same row and neither had
      any code. V1015 resolves it in favour of `reactions_reaction` (the reactions module states why one
      table serves every target type), adds the `reaction_count` column the port's `adjustCounter` needs, and
      drops the duplicate.
- [x] **Reactions on stories and short videos.** `ReactionTarget` carries all five types and
      `POST`, `COMMENT` and `MESSAGE` have a resolver, so the other two correctly return `501`. Each becomes a
      new `ReactableTarget` implementation when its module lands, with no change to `reactions`.
      Done (2026-09-28): `stories/domain/StoryReactableTarget`; a short video is reacted to through its companion
      post, and `SHORT_VIDEO` stays a permanent, tested `501` (see "`ReactionTarget.SHORT_VIDEO`" above).
- [x] **Comment editing.** `comments_comment.edited_at` exists and nothing sets it; there is no edit
      endpoint. Deliberate for now — an edit window on comments needs the same "readers must see it was
      edited" treatment as posts, and it is not the highest-value next thing.
      Done (2026-09-28): `PATCH /api/v1/comments/{commentId}` (`CommentService.edit` sets `edited_at`, exposed on
      `CommentView`).
- [x] **Comment pinning.** `pinned_at` exists and is read by the thread ordering; no endpoint sets it.
      Done (2026-09-28): `PUT /api/v1/comments/{commentId}/pin`.
- [ ] **Counters are computed live, not denormalised.** `socialgraph_counter` exists and is the
      designed path, but the event consumers that maintain it are not built, so `SocialGraphService.counts`
      runs three `COUNT(*)` queries per profile read. Correct-but-slower rather than fast-but-wrong; the
      swap is a change inside one method. It becomes a real problem on an account with a large following.
- [x] **`CUSTOM` audience membership is not wired.** `PrivacyDecisionService.canViewContent` passes
      `customMember = false`, because the per-item allow-list lives in `posts_custom_audience_member` and
      the posts module does not exist. That denies rather than allows, so it is safe — but a custom
      audience currently reaches nobody, and the posts module must supply membership through the batch
      form when it lands.
      Done (2026-09-28): `posts/domain/PostVisibility` passes `customMember` from
      `CustomAudienceMemberRepository.isMember`.
- [x] **Safety labels and age gating.** Wired. The stage was inert for one revision — see "Found during
      implementation" — and now runs for single-post reads through `PostVisibility` and for list surfaces
      through the batch paths in `PostService.project` and `SearchService.gatePosts`. An author can still
      read their own removed post, deliberately: you cannot appeal a decision about content you are no
      longer permitted to see.
- [x] **Geo-blocking is declared and not enforced.** `moderation_safety_label.blocked_regions` exists,
      `ContentSafety.Label.blockedRegions` is always empty, and the evaluator has no region input. A
      `GEO_RESTRICTION` decision therefore applies a label that hides nothing. Needs the viewer's region
      threaded into the evaluator, which is a signature change on the one class that must not be got wrong.
      Done (2026-09-28): `moderation/api/ContentSafety.Label.withheldIn(viewerCountry)` (unknown country
      withholds), applied by `PostVisibility`, `StoryVisibility` and `CommentSafety`.
- [x] **Friend requests.** `socialgraph_friend_request` and `socialgraph_friendship` are in the schema and
      `FriendshipEntity` handles the canonical ordering, but there is no request/accept/decline flow — so
      the `FRIENDS` audience and every `FRIENDS`-level setting are currently unreachable in practice. This
      is the largest functional gap in the graph module.
      Done (2026-09-28): `socialgraph/domain/FriendRequestService` + `socialgraph/web/FriendRequestController`
      (send, accept, decline, cancel, unfriend); `scripts/smoke-friends.sh`.
- [x] **Audit hash chain and off-account archive.** `prev_hash` and `row_hash` are `NOT NULL` columns
      that nothing populates, and there is no hourly shipper to a separate AWS account's Object Lock
      bucket. Until both exist, an operator with direct database access can drop the trigger and rewrite
      history undetected. `docs/security/THREAT_MODEL.md` T-23 has been corrected to say so.
      Done (2026-09-28): `security/domain/AuditWriter` populates `prev_hash`/`row_hash`; `AuditArchiveSealer` ships
      hourly write-once seals (V1052, `terraform/modules/audit_archive`), checked by `AuditSealVerifier`.

### Found by the four new end-to-end suites

`smoke-stories.sh`, `smoke-pages.sh`, `smoke-events.sh` and `smoke-discovery.sh` were written after the five
new modules were already building, unit-tested and booting cleanly. They found five defects, and the pattern
in four of the five is the same: **the bug was in the seam between two modules**, which is exactly where a
unit test cannot look and where a clean boot proves nothing.

- [x] **Every `PRIVATE` event was invisible to its own invitees.** `EventVisibility.PRIVATE` maps to
      `Audience.CUSTOM`, and `EventGate` called the four-argument `canViewContent`, which hardcodes
      `customMember = false`. So the invite row was written, `EventGate`'s own invite pre-check passed, and the
      audience stage refused anyway — a 404 to the person who had just been invited. The batch path in
      `visible()` had it too, which is why an invited private event was also missing from `/events/mine` and
      `/events/invitations` while the single-event read was equally broken. Fixed by passing
      `customMember = true` once the invite check has found the row, and by asking individually rather than
      from the batch for invite-audience events, since the batch carries no membership and a `CUSTOM` entry in
      it is always a denial.
- [x] **`POST /events` reported `goingCount: 0` for an event its host was attending.** The host's attendee row
      and the counter increment are both written in the create transaction, but `adjustCounts` is a native
      update declared `clearAutomatically`, so the entity handed to the projector was detached and still held
      the pre-increment value. The database was correct and the response was not. `rsvp` already re-read for
      this reason; `create` now does the same.
- [x] **A reschedule never produced the reminders the new date deserved.** `update` moved the existing reminder
      rows to the new start time but did not re-derive the lead set, and `scheduleReminders` skips any lead
      already in the past. An event created for tonight has no day-before reminder; moving it a week out moved
      its three rows and left it still without one. Now re-derived per notifiable attendee, driven off the
      attendee rows rather than the reminder rows so somebody who had no reminders at all is not skipped.
- [x] **Event invitations were gated on the group-chat setting.** `EventService.invite` consulted
      `WHO_CAN_ADD_TO_GROUP`, which defaults to `FRIENDS` — so a host could not invite a colleague they follow,
      and the feature was unusable for the case it exists for. Its javadoc said `WHO_CAN_MESSAGE`, which would
      have been reachable but couples invitations to messaging: narrow your DMs and your invitations stop, with
      no way to say "invite me to things, just don't message me". Two different impositions need two controls,
      so this is now `privacy.events.who_can_invite` — default `FRIENDS_OF_FRIENDS`, `FRIENDS` for a minor —
      with its own `EVENT_INVITE_NOT_PERMITTED` code, en/hi copy, a row in `PRIVACY_MODEL.md` §2 and a label in
      the web settings form. No migration: settings are a jsonb document and an unset key falls back to the
      enum default.
- [x] **`POST /shortvideos` returned `201` for a video with nothing to play.** `media.attach` returns the
      assets it accepted and silently drops the rest, which is the right tolerance for an ordinary post — the
      text is the post and a dropped image is a degraded card — and wrong here, where the video _is_ the post.
      An id that did not exist, or belonged to somebody else, produced a published short video whose player had
      no source: an empty black card in the immersive feed, indistinguishable to its author from a successful
      upload. Now refused with `mediaAssetId/NOT_CLAIMABLE`, checked on the projection because that is the same
      view the client receives, and inside the existing transaction so the post and the video roll back
      together.

Two things the suites could **not** verify, recorded rather than glossed:

- [x] **Short videos are published from real videos.** `VideoTranscoder` (ffprobe/ffmpeg, forced demuxer,
      `-protocol_whitelist file`, re-encode strips metadata) and `VideoProcessingWorker` (own executor, lease in
      `processing_started_at`, V1028) produce POSTER + HLS_360…1080 (never above the source). A reel must be a
      VIDEO asset (`WRONG_KIND`) and the probed duration wins. Verified by `smoke-media.sh` (video section),
      `smoke-discovery.sh` (real clip) and `apps/web/e2e/video.spec.ts` (post, reel, story).
- [x] **Video captions.** Players have no `<track>`; uploads carry no caption file and none is generated.
      Done (2026-09-28): author-uploaded WebVTT (`V1045__media_video_captions.sql`, `media/web/CaptionController`,
      `media/domain/WebVttParser`), served as the master playlist's `SUBTITLES` group by `HlsService` /
      `HlsController` and as `<track>` on native HLS (`VideoPlayer.tsx`). Nothing auto-generates captions.
- [ ] **Trending has never been observed non-empty.** A tag needs 25 distinct authors inside a six-hour window,
      and `TrendingWorker` runs on a 15-minute schedule with no HTTP trigger, so producing a real trend needs
      ~25 accounts and a wait. `smoke-discovery.sh` asserts the envelope and the three-state freshness
      semantics (`computedAt` absent = never computed, present = computed, present with empty terms = nothing
      qualified) instead of the content. A seeded, opt-in test is the missing work.

### Found by the JUnit suite

Three defects, each in code that eighteen end-to-end suites and two browser suites had exercised without
complaint. That is not a gap in those suites — it is what they are for. All three are wrong _answers_ from
a pure function whose inputs no external caller can vary independently, so the only place they are visible
is a test that calls the function directly.

- [x] **`UUID.fromString` accepts a short UUID, so one realtime channel had many spellings.**
      `RealtimeChannel` parsed its subject id with `UUID.fromString`, which does not require 32 hex digits —
      it zero-extends a short group, so `…-ef012345678` parses to a _different_ UUID that then formats back
      to the canonical spelling. Two subscribers naming the same channel with a truncated id and a full one
      would be placed in different channels; worse, a truncated id could collide with a real one. Fixed with
      a private `parseId` that requires length 36 and a canonical round trip. Neither the gateway's own
      smoke suite nor the browser suites could see this: both only ever send ids the server printed.
- [x] **The password deny-list could be walked past with punctuation.** `PasswordPolicy.fold` normalises a
      candidate before checking the deny list — lowercase, then leet substitutions, then strip trailing
      punctuation. In that order `!` → `i` fired first, so `password!!!` folded to `passwordiii`, missed
      the list, and was accepted. The javadoc claimed the opposite. Fixed by stripping trailing
      `[^a-z0-9]+` **before** the substitutions as well as after.

      Two related things the test pinned rather than assumed: `password` and `qwerty` are refused for
      **length** (8, against a minimum of 10) before the deny list is ever consulted, so a test using them
      proves nothing about the list; and `ErrorCode.PASSWORD_BREACHED` is raised with no `details`, unlike
      the length and content refusals, which carry theirs in `details[0].code`.

- [x] **One feed-ranking term was unbounded, so `application.yml`'s weights did not describe the ranking.**
      Every other term in `FeedRanker` is normalised to 0..1 and then multiplied by its configured weight,
      which is what makes the weight block readable as a budget. `engagementQuality` divided the summed
      reaction and comment counts by twelve with no ceiling, and reached ~1.82 on a popular post — more
      than the relationship term's maximum of 1.2. So the highest-weighted signal in the configuration was
      not the most influential one at runtime, and tuning the file produced a different ranking than an
      operator reading it would predict. Fixed by clamping the term to 1.0.

      Clamping rather than retuning the weights, and rather than changing the divisor, because the property
      worth keeping is the invariant, not any particular number. The test asserts that invariant directly —
      each term contributes at most its own weight — using one-hot weight sets to isolate terms, since a
      composite of ten weighted signals cannot be reasoned about from outside and a term that returns a
      constant is invisible in the total.

---

# P0

## Backend platform (`backend/platform`)

- [x] Maven multi-module skeleton: `platform`, `api`, `realtime`, `workers`
- [x] `platform.id.Uuid7` — monotonic within a millisecond, RFC 9562 bit layout
- [x] `platform.error` — `ErrorCode` enum, exception hierarchy, `ProblemMapper` producing the canonical envelope
- [x] `platform.web` — strict Jackson (reject unknown properties), request/response conventions
- [x] `platform.logging` — JSON encoder, MDC propagation, `Redactor` field deny-list
- [x] `platform.observability` — Micrometer common tags, OTel bridge (`micrometer-tracing-bridge-otel` +
      `opentelemetry-exporter-otlp`), correlation id on spans, SLO histogram buckets on
      `http.server.requests`, and a **cardinality guard**.

      The guard is the part worth reading, because it prevents the most common way an observability
      change causes an outage. Prometheus keeps one series per distinct label combination, so tagging a
      metric with `requestId` or `userId` is unbounded growth that ends with the metrics backend out of
      memory — and it looks entirely reasonable in review. So there are two mechanical controls rather
      than a convention: a named deny-list of ~24 identifier-shaped tag keys that are **stripped** (not
      rejected — losing one tag leaves a usable metric, dropping the meter loses the measurement), and a
      10,000-series-per-name cap as a backstop for the identifier nobody has invented yet.

      `RequestIdSpanHandler` puts the correlation id on spans via `addHighCardinalityKeyValue`, which
      Micrometer routes to the tracing backend only. The low/high distinction is one word apart in the
      API and does very different things; the test asserts `getLowCardinalityKeyValues()` is empty
      specifically so swapping them fails rather than silently landing on every metric.

      Also added `RequestContext.route()`, which had a setter and no getter.

- [x] `platform.time.Clock` injection (no test may sleep)
- [x] `platform.config` — `SecretString`, Secrets Manager / SSM property sources, production fail-fast checks
- [x] `platform.branding` — the only place the product name and brand values are read
- [x] `platform.security` — filter chain, `JwtVerifier`, `PrincipalLoader`, `@RequiresPermission`, `@RequiresGuard`, `Guard` SPI
- [x] **Deny-by-default: application fails to start if any controller method lacks an authorization declaration**
- [x] `platform.pagination` — `SignedCursor` bound to `{principalId, endpointId, filterHash}`, 1-hour TTL, two-key rotation
- [x] `platform.ratelimit` — Redis Lua token bucket, `CompositeKeyLimiter`, `ReadBudgetLimiter`, documented fail-open/closed per call site
- [x] `platform.event` — outbox append (`DomainEventPublisher`, throws if called outside a transaction)
- [x] `OutboxDrainWorker` with `FOR UPDATE SKIP LOCKED`, `@IdempotentConsumer` — this box was stale; the
      worker exists in `platform.event` and `scripts/smoke-feed.sh` exercises it end to end
- [x] `platform.storage` — `ObjectStoragePort`, `S3ObjectStorage`, `LocalFilesystemObjectStorage`
- [x] `platform.cache` — `CachePort`, typed namespaced keys, TTL required at every call site

      The TTL is on the **namespace declaration**, not on a `put` parameter. Brief §33 asks for "a TTL at
      every call site"; the literal reading is a `Duration` argument, which is weaker than it looks
      because an argument can be handed `Duration.ZERO` or a year by somebody debugging. `CachePort`
      takes no `Duration` anywhere, so a cache write without a TTL is unrepresentable. It also makes
      §33's *other* requirement checkable: all nine namespaces state their key shape, source of truth,
      invalidation trigger and failure behaviour in one enum a reviewer can read end to end.

      **Reads fail open, evictions fail loud.** This asymmetry is the load-bearing decision. A read that
      cannot reach Redis costs a database query, so `getOrLoad` calls the loader and the request succeeds
      (brief §50: posting keeps working when Redis is down). An eviction that cannot reach Redis is a
      different class of event — the reason something is being evicted is usually that it just became
      wrong, so a dropped eviction is a **disclosure with a timer on it**. `evict` therefore throws and
      callers are expected to fail the transaction. `RELATIONSHIP`'s 60-second TTL exists to bound the
      one case this cannot cover: the process dying between commit and eviction.

      Absence caching is opt-in per namespace, because a negative entry on `HANDLE_TO_ID` is exactly the
      bug where a just-registered handle cannot be found. TTLs are jittered ±12.5% deterministically, so
      a fan-out that warms ten thousand profiles does not miss on all ten thousand one TTL later.

      `RedisCache` stores JSON, never JDK serialisation — over a shared Redis the latter is a remote code
      execution primitive, and switching to Spring's default `RedisTemplate` would look like a
      performance tweak. `evictNamespace` uses `SCAN`, never `KEYS`, which would block Redis for every
      other user including the rate limiter that fails closed on login.

      `InMemoryCache` exists so the contract can be tested without sleeping (injected `Clock`) and so the
      degraded path is honest. It serialises rather than sharing references, because a cache handing the
      same mutable list to two callers diverges only in production.

- [x] `platform.text` — `LinearScanner` (linear scan, no regex on user input, code-point offsets)
      and `SimHash` (64-bit, 3-word shingles, for near-duplicate signals only)
- [x] `platform.text.BoundedRegex` — bounded by a deterministic **step budget**, not a timeout and not a
      thread. The input is wrapped in a `CharSequence` that counts every `charAt` and throws once
      `max(10_000, length × 200)` reads are spent; a backtracking engine re-reads on every retry, so
      runaway matching burns the budget immediately while a linear match uses about one read per
      character.

      A step count rather than a wall-clock deadline because a deadline makes the verdict depend on
      machine load — a pattern that is safe under light load becomes a refusal under heavy load, exactly
      when refusals hurt most — and because a step count can be asserted in a unit test. No thread,
      because `Future.cancel` cannot interrupt `Matcher.find` (it does not check the interrupt flag), so
      the "cancelled" task keeps a core busy: that design leaks a thread per attack request, which is a
      worse denial of service than the one it fixes.

      An exhausted budget **throws** and must never be read as "no match". Half of these patterns are
      deny-lists, so "could not finish deciding" and "this input is fine" are opposite answers; returning
      `false` would let an attacker bypass every deny-list by sending expensive input.

      **A measured correction to the premise.** The first draft used `^(a+)+$` on the textbook grounds
      that nested quantifiers backtrack exponentially, and the tests failed in three milliseconds with no
      abort. On Temurin 21.0.9 the engine's loop optimisations defuse that family — measured, with a
      counting `CharSequence`, against *n* `a`s plus a non-matching character:

      | pattern | n=16 | n=20 | n=24 | growth |
      | --- | --- | --- | --- | --- |
      | `^(a+)+$` | 270 | 372 | 490 | quadratic |
      | `^(a*)*b$` | 307 | 463 | 651 | quadratic |
      | `^(a\|ab)+c$` | 66 | 82 | 98 | linear |
      | `^(a+)+\1$` | 263,951 | 4,223,415 | >50,000,000 | **exponential** |

      What Java has not defused is a **backreference**: `\1` forces re-verification of captured text on
      every retry, which cannot be memoised. So the tests use that shape, and they *also* assert the
      quadratic patterns are still allowed through — a budget tuned to catch `(a+)+` would reject real
      content. Two consequences for anyone editing this: do not remove the budget because "Java fixed
      ReDoS" (it fixed one family), and do not tune it against `(a+)+`.

- [x] `platform.http.SafeHttpClient` — SSRF-hardened, with redirect revalidation, and **honest about what
      it does not do**.

      Controls, in order: scheme allow-list (`https` only by default — `file:///etc/passwd` is the
      cheapest SSRF there is); refusal of credentials in the authority; a port allow-list (a public IP on
      6379 is somebody's Redis); resolution with **every** returned address checked, not the first,
      because a name with one public and one loopback A record is a deliberate bypass and which one comes
      back first is not ours to control; manual redirect following with all controls re-run per hop,
      which is where most real SSRF chains live; and hard size and time ceilings.

      `AddressPolicy` is a separate, pure, network-free class holding the CIDR table, because that is
      where the security actually lives and it is fully unit-testable. It does not use the JDK's
      `isSiteLocalAddress` and friends, which are insufficient in three ways worth knowing:
      `Inet6Address.isSiteLocalAddress()` tests the RFC-3879-deprecated `fec0::/10` and returns **false**
      for real IPv6 private space `fc00::/7`; there is no helper for `100.64.0.0/10` CGNAT, where cloud
      providers put internal services; and none for NAT64 `64:ff9b::/96`, which is a direct route to an
      IPv4 address including a loopback one. IPv4-mapped and IPv4-compatible IPv6 forms are unwrapped
      before classification, so `::ffff:127.0.0.1` is not loopback wearing a v6 shape.

      **It does not defeat DNS rebinding, and must not be described as doing so.** Genuine
      resolve-then-pin means connecting to the address you checked. The JDK's `HttpClient` owns its own
      resolution and exposes no hook to supply one, so between our check and its connect there is a second
      lookup we do not control. Closing that in pure Java means either a process-wide
      `jdk.httpclient.allowRestrictedHeaders=host` to override `Host` while connecting to an IP literal,
      or hand-writing HTTP/1.1 over an `SSLSocket` including certificate and hostname verification — a
      much larger and more dangerous piece of code than the one it replaces. So the residual risk is
      accepted and named: the window is sub-millisecond, and **the real control is the network** —
      restricted egress and IMDSv2 with a hop limit of 1. This class is defence in depth on top of that,
      not a substitute for it.

- [x] `platform.idempotency` — `Idempotency-Key` handling scoped `{actorId, route, key}`, **failing
      closed**, which is the opposite of `CachePort`.

      The cache degrades to the database because a miss costs latency. This cannot: the entire purpose of
      an idempotency record is to stop a second execution of something with a side effect. If the store is
      unreachable and the operation runs anyway, the guarantee is gone at precisely the moment clients are
      retrying — the same network wobble produced the retry *and* took Redis away. So an outage surfaces
      as `IDEMPOTENCY_UNAVAILABLE` (503) and the operation does not run.

      The scope includes actor and route because a client-supplied key is a guess, not a namespace. Without
      the actor, two clients that both send `"1"` share an entry and the second is served the first's
      stored response — a cross-account disclosure through a request header. Without the route, a
      `POST /posts` can be answered with the stored result of a `POST /reports`. The storage key is a hash
      of a **length-prefixed** encoding, because `route="a", key="b:c"` and `route="a:b", key="c"` join to
      the same string and `:` is an allowed key character.

      Four outcomes, not two. `IN_PROGRESS` is the subtle one: two concurrent requests with the same key is
      the normal shape of a double-tap, and neither "execute it" nor "replay a response that does not exist
      yet" is available. `MISMATCH` (same key, different body) is answered `409` rather than executed —
      executing would mean the key protected nothing, replaying would answer a question nobody asked. The
      request fingerprint is recorded at **reservation** time rather than at completion, so a mismatch is
      caught while the first request is still running instead of being hidden behind "in progress".

      Two TTLs: 60 s for a reservation, so a process that dies mid-operation does not leave the key claimed
      for the whole retention window and refuse every retry; 24 h for a completed response, which is the
      replay window a mobile client can rely on. `abandon` on failure exists for the same reason — without
      it one transient failure becomes a minutes-long outage for that client.

- [x] `platform.i18n` — message resolution and locale negotiation, plus a Hindi bundle.

      **This closed a documentation defect, not just a gap.** The `localeResolver` bean was an
      `AcceptHeaderLocaleResolver` whose javadoc read "for an authenticated user the account's stored
      locale wins, because a person's language preference should not change because they borrowed
      someone's browser". An accept-header resolver has no access to a principal and reads only the
      header, so that had never once happened while the comment said it did. `LocaleNegotiator` now
      implements the documented order: account locale → `Accept-Language` → `en-IN`.

      Getting the account's locale onto the request cost nothing new: `NexoraPrincipal` gained an
      eleventh component and `PrincipalLoaderImpl` one more field in its delimited cache format, both on
      a path that was already loaded and cached once per request. The cache's field count went 5 → 6, and
      an entry written by the previous release now reads as a **miss** and falls through to PostgreSQL —
      correct, marginally slower, self-healing within the 30 s TTL. Padding short entries with defaults
      would instead have served every account the default locale for the length of a rolling deploy.

      `Accept-Language` parsing is bounded to 20 entries because the header is attacker-controlled and
      unbounded, and `q=0` is honoured as a refusal rather than a weak preference. `setLocale` throws:
      a writable resolver would be a second, undocumented way to mutate a user preference, reachable
      from a GET with no authorization declaration anywhere near it.

      `SupportedLocale` is an enum rather than a config property, because a supported locale is a claim
      that translated copy exists — a configurable list lets somebody add `fr` and have the application
      answer French requests with English text and no error anywhere.

- [x] **`ErrorCopyCoverageTest` — the build gate `ErrorCode`'s javadoc claimed and nobody had written.**
      That javadoc says "`ErrorCodeDocumentationTest` fails the build if an enum constant is missing from
      that table". No such class existed, so the gate had never run — and two codes had in fact drifted:
      `ALREADY_FRIENDS` and `FRIEND_REQUEST_NOT_FOUND` were in the enum with no entry in
      `errors.properties`, silently falling back to the enum's built-in default. Both are now present.

      The test asserts every `ErrorCode` has copy in every bundle, that no bundle has orphan keys (dead
      copy left by a rename), that no message names an internal component or claims a capability we lack,
      that Hindi is stored as Devanagari rather than ASCII escapes (an escaped bundle is unreviewable, so
      translation errors survive review indefinitely), and that Hindi actually **differs** from English —
      which is the assertion that catches a bundle created by copying the English one, the mistake most
      likely to be made under time pressure.

      Note there is deliberately no `errors_en.properties`: `errors.properties` *is* the English copy, so
      an unmatched locale resolves to English rather than to nothing, with no duplicate file to keep in
      step.

## Database

- [x] Flyway baseline: `identity`, `auth`, `profiles`, `users`, `privacy`
- [x] `socialgraph` tables with both-direction covering indexes; canonical-pair friendship
- [x] `posts`, `media`, `comments`, `reactions` (incl. `reactions_counter_shard`, 16 shards)
- [x] `feed_timeline_entry`, `feed_pull_author`, `feed_seen_marker`
- [x] `messaging_*` with `messaging_message` partitioned `HASH(conversation_id)` × 16 **from day one**
- [x] `notifications_*` partitioned `RANGE(created_at)` monthly
- [x] `moderation_*` incl. the queue-claim index
- [x] `security_audit_event` — `BEFORE UPDATE OR DELETE` trigger (verified to block both) + hash chain
      sharded by `hash(actor_id) % 16`. The **grant layer is not in force**: see "Found during
      implementation"
- [x] `analytics_event` partitioned monthly
- [x] `platform_outbox_event` (partitioned), `platform_consumed_event`, `platform_dead_letter_event`
- [x] `featureflags_*`, `search_*`, `recommendations_*`, `communities_*`, `pages_*`, `events_*`
- [x] Partition-provisioning job (a missing partition breaks the audit write — see RB-08). **This box was
      stale, not open.** `PartitionProvisioningWorker` runs every six hours over all four monthly-partitioned
      tables (`platform_outbox_event`, `notifications_notification`, `security_audit_event`,
      `analytics_event`), keeps three months ahead, and ensures the _current_ month too so a restored database
      becomes writable without waiting for a month boundary. The table list is hand-maintained on purpose —
      discovery from `pg_partitioned_table` would silently give a non-monthly table monthly partitions — and
      `PartitionProvisioningWorkerTest` reads the migrations and fails the build in **both** directions: a
      `PARTITION BY RANGE` table missing from the list, and a listed table that is not partitioned
- [x] Reference data: reaction types (`V1005`), interest topics, runtime config defaults, feature flags and
      moderation policy version 1 including the report-reason taxonomy (`V1011`). Roles and permissions are
      deliberately **not** rows: `RolePermissions` is the single definition in code and
      `EndpointAuthorizationCoverage` checks every handler against it at boot, which a table cannot do
- [x] Synthetic development seeds: `scripts/seed-dev.sh`. Eight accounts, a follow graph, a reciprocal
      friendship, posts across three audiences, reactions, comments, a direct conversation, one moderation
      report, and one staff account with TOTP. Idempotent — a second run reuses what exists and reports so.
      Communities and notifications are absent for the same reason each is elsewhere in this file: there is
      no `communities` module, and notifications arrive on their own through the outbox once the seeded
      follows, reactions and comments are written - Deliberately drives the **HTTP API** rather than `INSERT`ing. A SQL seed bypasses the invariants
      that make the data usable: a post with no outbox row never reaches a feed, a follow with no counter
      increment leaves the profile lying, a one-directional friendship row is not a friendship. The one
      exception is the first staff role, which must be an `INSERT` because granting one requires
      `admin:role:grant` → `ADMIN` → a passkey - Staff is a **separate** account from the eight, learned by getting it wrong: granting
      `SENIOR_MODERATOR` to an account that also posts made `checkStaffMfa` refuse every route for it,
      including `/users/me`, on the next run. `SENIOR_MODERATOR` rather than `ADMIN` because it is the
      widest role reachable with TOTP instead of hardware, so the seeded credentials can actually sign in

## Auth and identity

- [x] Register by **email**, uniform `202` anti-enumeration response (identical body whether or not
      an account was created; the address owner is notified out of band). Phone signup: see above
- [x] Email verification, phone OTP with attempt limits (phone: sign-in and add-number codes, V1026)
- [x] Argon2id hashing with the `m`/`t`/`p` stored per hash, so raising cost is a rehash-on-next-login
      rather than an impossible migration. Breach-corpus check: **not** implemented, see above
- [x] Login with uniform failure response and constant-work path for unknown users
- [x] Access token (15 min, RS256 in staging/production) + rotating refresh with family reuse detection
- [x] Session list, per-device revoke, logout all
- [x] Device identification, login history, new-device notification
- [x] Password reset (single-use, 30 min, revokes all sessions)
- [x] Change password (re-verifies the current password, ends every other session, invalidates
      outstanding reset tokens)
- [x] Change **email** with step-up and a cooling period. `POST /api/v1/auth/contact/email` and
      `POST /api/v1/auth/contact/email/{changeId}/confirm`, both behind
      `users:contact:change:own` with `stepUpMinutes = 15` and both audited.

      Every primitive already existed and was wired to nothing: `auth_otp_challenge` has permitted the
      `CONTACT_CHANGE` purpose since `V1002`, `OtpChallengeEntity.Purpose.CONTACT_CHANGE` is declared, and
      `USERS_CONTACT_CHANGE_OWN` has been granted to every `USER` since the RBAC table was written. No route,
      no service, no table — the same "catalogued and unreachable" shape recorded elsewhere in this file.

      **Why this was more than a settings screen.** The email address is the only recovery factor most accounts
      have, so an account whose address became inaccessible — a closed provider, an old employer's domain, a
      typo verified once — was unrecoverable by its owner and could only be abandoned. Change-email is the other
      half of account recovery.

      Two calls, not one. A single call would mean a stolen session plus one factor prompt converts a temporary
      hold on an account into permanent control; splitting it requires proving control of the **new** mailbox as
      well, and creates a window in which the alert below is still actionable.

      The controls, in the order they run: step-up; a **7-day cooling period** (`V1024`'s
      `identity_contact_change` is what makes it answerable — the old `identity_email` row is deleted, so the
      surviving row's `created_at` cannot tell you how many times the address has moved); rate limits on both
      send and confirm, keyed by account and IP; **an alert to the old address on the request as well as on the
      completion**; and a **uniform response** whether or not the target address is available.

      The last two are the ones worth not regressing. The alert is the control — an attacker who moves the
      address takes every recovery path with it, so the one message that must always be sent is the one to the
      address being moved away from, and sending it only on completion tells the owner after the door has shut.
      And refusing a taken address with a clear error — the natural way to write this — turns any signed-in
      account into an oracle for "does this person have an account", answerable for any address, for free. So a
      taken address gets no mail, the owner still gets their alert, and the response is byte-identical.

      On success every other session is ended, like a password change: if it was an attacker the owner keeps a
      session, if it was the owner an attacker loses one.

      Addresses in `identity_contact_change` are stored as peppered hashes, not plaintext. Support can still
      answer "was it *this* address" by hashing a candidate; nobody can enumerate, and the table does not become
      a permanent index of every address every account has ever used that the deletion saga would have to reach.

      The write lives on `AccountDirectory` (`completePrimaryEmailChange`) because `identity` owns
      `identity_email`. The ordering inside it is load-bearing and documented on the index: insert the new
      verified row, flush so the partial unique index can refuse it, **then** remove the old one. Reversed, a
      crash between the two steps leaves an account with no verified address — no sign-in, no reset, no recovery,
      and no way to tell us. The flush is not decoration either: without it the constraint violation surfaces at
      commit and an ordinary race (two accounts confirming a change to the same free address) becomes a 500.

      17 unit tests. `ModuleBoundaryArchTest` caught a real design error on the way: the first draft called
      `EmailEntity.normalise` from `auth`, which is both a boundary violation and a second copy of the folding
      rule that would drift — and when it drifted, `Priya+news@gmail.com` would read as a different mailbox from
      `priya@gmail.com`, so a cosmetic change would be accepted and would burn the cooling period. The rule now
      stays behind `AccountDirectory.isCurrentPrimaryEmail`.

- [x] Change **phone** — `PhoneService`; replacing a number is a contact change with the cooling period
- [x] **`admin` module.** The whole `admin:*` namespace was catalogued in `Permission`, granted to roles in
      `RolePermissions`, and referenced by **zero** routes — an RBAC matrix describing capabilities no
      request could exercise. Now 14 routes across three controllers: administrative account search and
      read, case-bound contact read, account-state change, cross-account session read and revocation, the
      staff roster, the role → permission matrix, role grant and revoke, audit search, chain verification,
      and an account dashboard.

      The module decides *whether* and delegates *doing*: `identity` owns `identity_user` and
      `identity_user_role` and performs the writes through `AccountAdministration`; `auth` owns sessions and
      implements `AdminSessionAccess`; `security` owns the audit table and implements `AdminAuditTrail`. The
      audit row is written here because it records **who decided**, which is the one thing the owning modules
      do not know — `identity.transitionState` takes no actor and deliberately does not persist its reason.

      Two controls exist only here and are asserted in both directions: the **grant ceiling** (nobody may
      grant or revoke a role at or above their own rank, or the twelve-role separation of duties collapses
      the moment one person can promote themselves) and the **self-grant refusal** (`ADMIN` holds no
      `moderation:*` permission by design, so a self-grant of `SENIOR_MODERATOR` would acquire enforcement
      power the separation exists to withhold). Both live in the service rather than a `Guard`, because a
      guard may not read the request body and the role is a body field — moving the role into the URL to
      satisfy the mechanism would be a worse API for an unrelated reason.

      Role grants were previously database-only. That is also why the bootstrap path still is: granting a
      role needs `admin:role:grant`, which only `ADMIN` holds, and `ADMIN` needs a passkey — so the *first*
      staff role in any deployment comes from an `INSERT`, which is the ordering the runbook already
      prescribes. `scripts/smoke-admin.sh`: **88 assertions, 0 failures**.

- [ ] **`admin` write paths reachable only with a passkey are not yet covered by an automated test.**
      `admin:user:state:write` is held by `TRUST_SAFETY_ADMIN` and `ADMIN`, and `admin:role:grant` only by
      `ADMIN` — all of which require WebAuthn, which a shell script cannot produce. `smoke-admin.sh` asserts
      those routes are correctly **refused** to every TOTP-class role, which is the other half of the
      property but not the half that proves the grant ceiling fires. The ceiling, the self-grant refusal and
      the state-change path need a Playwright spec driving a virtual authenticator, the way
      `passkey.spec.ts` already does. Until it exists, those three code paths are reviewed and not executed.
- [ ] **`admin` has no announcement, approval or data-request routes.** `ADMIN_ANNOUNCEMENT_WRITE`,
      `ADMIN_APPROVAL_GRANT`, `ADMIN_DATA_REQUEST_EXECUTE`, `ADMIN_STAFF_CREATE` and `ADMIN_STAFF_DISABLE`
      are still catalogued and unreachable. `STAFF_CREATE`/`DISABLE` are the narrower gap — creating a staff
      account is currently "register normally, then grant a role" — and `APPROVAL_GRANT` is the missing half
      of the two-person control on a permanent ban, which today applies and waits for a confirmation nothing
      can give.
      Remaining (2026-09-28): only `ADMIN_STAFF_CREATE` and `ADMIN_STAFF_DISABLE` are still unreachable (a staff
      account is still "register, then grant"); announcements (`admin/web/AnnouncementController`), approvals
      (`admin/web/ApprovalController`) and data-request execution (`users/web/DataRequestAdminController`) exist.
- [x] WebAuthn / passkeys: enrolment, login second factor, step-up, credential list, removal. A completed
      assertion opens the session with `amr` carrying `webauthn`, which is what makes
      `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` usable at all. Attestation provenance is
      deliberately not verified — see "Found during implementation" for why, and for the sign-counter rule
      that must not be tightened into rejecting synced passkeys
- [x] TOTP MFA enrolment, verification, recovery codes
- [x] Step-up re-authentication
- [x] Staff MFA enforcement (login rejected without a second factor)
- [x] 12-role RBAC: `RolePermissions` is a static table (deliberately **not** rank inheritance, since
      `ADMIN` outranks `MODERATOR` yet holds no enforcement permission). Roles are loaded from
      `identity_user_role` on every request with a 30 s cache; no role or permission is ever in a token

## Privacy and safety (P0 regardless of phase)

- [x] `privacy_settings` with the 32-setting catalogue and protective defaults
- [x] **`VisibilityEvaluator` — one implementation, order: deleted → block → state → audience → setting → mute/restrict → label**
- [x] `RelationshipSnapshotBatchLoader` — no N+1 privacy checks on any list surface
- [x] Fail-closed on any evaluator exception
- [x] Blocks: bidirectional, destroying follow, friendship and close-friend edges. Verified end to end
      by `scripts/smoke-privacy.sh`, including that unblocking does **not** restore the follow
- [x] `socialgraph.UserBlocked` / `UserUnblocked` / `FollowRemoved` / `FriendshipRemoved` published. The
      block write previously published **nothing**, which is why the fan-out below could not exist: there
      was no event for any consumer to react to. `TimelineEntryRepository.deleteByViewerAndAuthor` even
      carried the comment "The block path" while having no caller from any block path — an aspirational
      comment, indistinguishable from a true one
- [x] Block fan-out: **feed** (`FeedRelationshipPurgeHandler` purges both timelines symmetrically) and
      **notifications** (`NotificationPurgeHandler` → `NotificationRepository.deleteBetween`, both
      directions in one statement). The notification purge fixed a specific user-visible bug: the unread
      badge counts rows and the tray filters blocked actors, so after blocking somebody who had reacted to
      twenty of your posts the badge said twenty and the tray was empty, permanently
- [ ] Block fan-out across the remaining surfaces: **search** (mutual exclusion flags),
      **recommendations** (mutual exclusion both directions), **messaging** (archive the 1:1 read-only,
      collapse group messages), **stories**, **communities** (re-route moderation when the blocked party is
      a community moderator), **realtime** (close `presence:{B}` with `4403`), and the `security` audit row.
      Also third-party reshares of a blocked author's content, which `PRIVACY_MODEL.md` §4.1 requires and
      for which no repository query exists.
      **Why this is a tidiness gap and not a disclosure:** every one of those surfaces already filters
      blocked pairs at **read time** via `SocialGraphService`/`BlockRepository`. The consumers exist to stop
      stale rows consuming a page and inflating a badge, not to enforce the block. The reverse arrangement —
      an event-driven control with no read-time filter — would be a genuine timed-disclosure bug
- [ ] `FriendshipRemoved` is published by the block cascade but **not** by a deliberate unfriend, and has no
      consumer. `UserUnblocked` has no consumer either; its intended job is invalidating the caches and
      negative filters populated while the block existed
      Remaining (2026-09-28): `FriendshipRemoved` is now published on unfriend (`FriendRequestService`) and
      consumed by `FeedRelationshipPurgeHandler`, so only `UserUnblocked` still has no consumer (and
      `docs/architecture/EVENT_CATALOG.md` §2.0 still describes the old state).
- [x] `FeedRelationshipPurgeHandler` over-reaches slightly on unfollow: the delete is by author, so it also
      removes entries whose source was `FRIEND` or `COMMUNITY` rather than the follow. Acceptable today
      because a friend's posts are re-fanned-out on their next post; the fix is a source-aware delete, which
      needs the ranking pipeline's source taxonomy. Done (2026-09-28): an unfollow deletes only `Source.FOLLOW`
      rows and an unfriend only `Source.FRIEND` rows (`deleteByViewerAndAuthorAndSource` in
      `FeedRelationshipPurgeHandler`); a block still removes all of them
- [x] `platform_dead_letter_event` has a writer, and the outbox has the health surface its own repository
      javadoc described. `DeadLetterRecorder` writes an entry when an event crosses `MAX_ATTEMPTS` — once per
      `(event, consumer)`, enforced by a `NULLS NOT DISTINCT` unique index in `V1023` because the
      null-consumer case (an unparseable payload, which never reaches a handler) is the one path guaranteed to
      repeat.

      `OutboxHealthMetrics` publishes the five gauges: `nexora.outbox.depth`, `.oldest.age`, `.exhausted`,
      `.dead_letter.unresolved` and `.dead_letter.oldest.age`. Registered in the **constructor** rather than on
      first refresh, because a gauge that appears only after the first successful scheduled run is absent for
      exactly the window in which the process is most likely to be broken — and an alert on an absent series is
      not an error in Prometheus, it is a rule that is permanently green.

      Two design points worth keeping if this code is touched. **`DeadLetterRecorder` swallows every failure**:
      it runs inside the drain's batch transaction next to the `attempts` increment, and propagating would roll
      that increment back, so the event would be reclaimed next tick, fail, and arrive back — a full-rate retry
      loop created by the mechanism that exists to end retry loops. **`nexora.outbox.exhausted` and
      `.dead_letter.unresolved` are deliberately separate gauges**: they agree when recording works and diverge
      when it does not, which is the only way a swallowed failure becomes visible.

      Operator surface: `GET /api/v1/admin/dead-letters` and `POST /api/v1/admin/dead-letters/{id}/resolve`,
      under two new permissions held by `OPERATIONS_ADMIN` and `ADMIN`. **There is deliberately no replay
      route** — a replay button belongs on that screen only if the handler has been fixed, nothing there can
      know whether it has, and offering one guarantees it is pressed first. The response says so in a field
      rather than leaving a client author to infer it.

      Covered by 26 unit tests. Not covered: any of it running against a real database — see "what could not be
      verified here"

- [x] Report intake (32 reasons), deterministic triage, queue routing with SLAs
- [x] Case claim via `FOR UPDATE SKIP LOCKED` (two reviewers can never hold one case), with a lock
      **token** that must be presented with the decision — a boolean flag would let a reviewer whose
      twenty minutes lapsed overwrite a colleague's work from a stale page
- [x] Immediate escalation path for child safety and terrorism. Triage is **skipped**, not clamped: a
      heuristic that could lower a child-safety report's priority has no acceptable failure mode
- [x] Containment before review for immediate-escalation categories, and a `NO_ACTION` decision **lifts**
      it — otherwise a false report on a severity-5 category hides somebody's content permanently
- [x] Decision form requiring a specific policy rule citation (a category is refused)
- [x] Enforcement ladder, strikes with computed decay, appeals with `NotOriginalDecider` enforced in the
      service twice and by a database `CHECK`
- [x] Account status surface (visible strikes, expiry, appeal state), built from `moderation_enforcement`
      and `moderation_strike` only — so the reviewer's private rationale has no path to it
- [x] Reviewer wellbeing opt-outs honoured **in the claim predicate**, so an opted-out reviewer never
      sees the case at all
- [x] Enforcement actions audited in the same transaction, with a failed audit write rolling the action
      back. **Chain verifier and off-account archive still missing** — see "Found during implementation"
- [x] Report intake for comments and stories. `ReportableTargetResolver` now resolves `COMMENT` through a new
      `comments.api.CommentAccess` port and `STORY` through the `stories.api.StoryAccess` port that already
      existed and already named `moderation` as an intended caller.

      Both go through the reporter's own gate, so the endpoint does not become an existence oracle: a comment on
      a post the reporter cannot see, and a close-friends story they were never in the audience for, are both
      indistinguishable from content that never existed. `CommentAccess` applies the **composite** gate — the
      post's audience, the comment's own state, and any existing moderation label — which is the reason it is a
      port rather than a query rebuilt inside `moderation`: a copy would have to know that a comment carries no
      audience of its own and inherits the post's, and the way a copy gets that wrong is by being permissive.

      An **expired** story is unreportable, and that is the assertion worth having. `StoryAccess.summary` folds
      expiry into "not found", so there is nothing left for a reviewer to remove and no case is opened in the
      queue that child-safety reports share.

      `reporterIsSubject` is derived rather than assumed — a reply aimed at the reporter, or a comment on their
      own post, is first-person and `TriageScorer` raises priority sharply on it. A bystander is not the subject,
      and that negative is asserted, because hard-coding the flag true would flood the severe queue.

      `SHORT_VIDEO`, `COMMUNITY` and `PAGE` still answer empty. 13 unit tests

- [x] **Removing a comment now removes it.** Found while building the port above, and a worse defect than the
      missing intake. `ContentSafety.ContentType` has listed `COMMENT` since moderation was built and the
      enforcement ladder wrote `moderation_safety_label` rows against comment ids; `CommentService.thread` never
      read them. It filtered on the post's gate and on the comment's own `state`, and `state` is
      `PUBLISHED`/`HELD`/`HIDDEN` — the **post author's** control, not moderation's.

      `comments.domain.CommentSafety` is the label stage, batched into one query for the whole page, because a
      per-comment query makes the stage expensive enough that somebody eventually skips it on the thread view —
      and a label that applies on a permalink but not in the thread is not a label.

      Three decisions in it that should not be "simplified" later. It returns **only** `hidesContent` ids:
      collapsing an interstitial or an adult gate into "hidden" would silently upgrade "label this, let people
      click through" into "remove this" for everybody, which is a more severe outcome than the reviewer chose. A
      removed root **takes its replies with it**, or the thread renders orphaned replies that re-expose the
      removed comment through the quotes in the answers to it. And it adds **no try/catch** — `ContentSafety`'s
      contract is to fail closed, and an adapter that caught the failure and answered "no label" would
      un-remove every removed comment on the platform simultaneously, with nothing in the logs to say so

- [x] Report intake for messages, with the evidence window. A `MESSAGE` report resolves through the
      reporter's own conversation membership, so a message in a conversation they are not in is
      indistinguishable from one that does not exist. `ReportService` then asks `messaging` to open a fixed
      evidence window — `min(anchor − 24h, first message) .. min(anchor + 1h, report time)`, capped at 50
      messages — which is the **only** path by which message content becomes visible to staff. The window is
      read back by report id rather than by bounds (`MessageAccess.evidenceFor`), so a reviewer has no
      parameter through which to widen it; the control is structural rather than a rule somebody has to
      remember. One window per reporter per conversation, so repeated reports do not repeatedly widen access.
      No role reads a conversation by virtue of holding a role, and `SUPER_ADMIN` remains explicitly denied
      `moderation:message:read:case`
- [x] Two-person approval enforced on a permanent ban. **The ban no longer applies at decision time.**
      `DecisionEntity.Action.requiresSeniorApproval()` is true for `PERMANENT_BAN` and
      `LAW_ENFORCEMENT_REFERRAL`, and `DecisionService.decide` now skips `enforcement.apply` for those two:
      the decision row, the audit row and `markDecided` still happen, and the consequence happens in
      `confirm()`, in that transaction.

      Before this, `decide` applied enforcement unconditionally and then reported `awaitingConfirmation: true`
      in the response — so the two-person control was a record of agreement rather than a condition of action,
      and the second person had nothing left to refuse. `confirm()` and its route already existed; only the
      enforcement was in the wrong place.

      Four properties worth keeping. The response reports **empty** labels and no strike while deferred, rather
      than the consequences the action *would* have — describing them is what would make a reviewer believe the
      ban had landed. `confirm()` now also refuses the **subject** as approver, which the existing decider check
      did not cover, because nothing stops the account being banned from holding a senior role. The
      `isConfirmed()` early return was idempotency for a double-click and is now load-bearing: a second
      application would mean two strikes for one decision. And there is **no auto-approval timeout**, because a
      two-person control with a timeout is a one-person control with a delay — `awaitingConfirmation` is the
      queue that makes a waiting ban visible instead.

      No safety gap in the interval: containment already withholds the content of an immediate-escalation case
      before any review, and every lesser action — removal, reach limit, feature restriction, temporary
      suspension — still applies at decide time. Only the permanent, unappealable part waits. 9 unit tests,
      including that the four lesser actions are *not* deferred, which is what makes the deferral safe.

      Not verified here: the path end to end through `smoke-moderation.sh`, which needs a database

- [x] ~~Two-person approval enforced on a permanent ban at decision time.~~ Superseded by the item above. Done
      (2026-09-28): implemented as that deferred-ban item (`confirm()`, plus `admin/web/ApprovalController`). The
      original text read: today the ban applies and
      `moderation_decision.confirmed_at` stays null until somebody confirms, which
      `findAwaitingConfirmation` surfaces — the control is visible but not blocking
- [x] **Data export (NDJSON + HTML index + manifest + README of omissions).** Built. `AccountExport` is a
      per-module participant port mirroring `AccountErasure`; sixteen modules implement it,
      `DataExportWorker` runs them into a ZIP on disk, uploads it to the exports bucket, and
      `POST /users/me/export/{id}/download` mints a 15-minute signed URL after a password confirmation.
      `scripts/smoke-export.sh`: **54 assertions, 0 failures**, including that a post written before the
      request is found inside the downloaded archive.

      This was a **black hole, not a missing feature**, which is why it came first.
      `AccountLifecycleService.requestExport` had recorded a row and returned since it was written;
      `findDueExports` and `findExpiredExports` were both written and called by nothing; the service's own
      class comment named a `DataExportWorker` that did not exist. So the endpoint accepted a request,
      answered `202`, showed the person a queued row, and produced nothing, forever. A right that appears
      to work is one nobody escalates.

      Four decisions worth reading, because each is the opposite of the obvious one:

      **Columns are an explicit allow-list and there is deliberately no `SELECT *`.** `SELECT *` would make
      each participant two lines and keep working as the schema grew — which is the danger, because the day
      somebody adds a hash-shaped column to an exported table it lands in an archive we hand out and nothing
      fails. The allow-list fails the other way, by omitting a new column silently, so
      `TableExporter.assertColumnsExist` makes *that* loud: `AccountExportCoverage` checks every declaration
      against `information_schema` at boot, and the worker re-checks before writing and fails the export with
      a stated reason rather than shipping a short one. It logs rather than refusing to boot, because a
      drifted export declaration is a gap in a data right and taking the API down for the whole user base is
      the worse outcome — unlike a missing authorization declaration, which is a hole somebody can walk
      through now.

      **Coverage is checked by pairing against erasure.** The two answer the same question from opposite ends,
      so a module that erases and exports nothing is usually keeping data it will not disclose. Running the
      pairing check found exactly that in three modules: `search` erased a search history nothing exported,
      `security` erased the sign-in-attempt log — including the *failed* attempts, which is the half people
      actually need — and `feed` erased the impression log that `seenMarkerRetention`'s own comment already
      calls a privacy control. All three now export.

      **The archive is assembled on disk, and the storage port grew one method for it.** An export's size is
      set by how much one person has done, so buffering it to upload would make the memory ceiling of the
      whole process a function of the most active account, surfacing as an `OutOfMemoryError` on an unrelated
      request thread. `ObjectStoragePort.putDerivedFile` streams from the filesystem; `TableExporter` streams
      out of PostgreSQL with a fetch size and **throws if called outside a transaction**, because the driver
      silently ignores the fetch size with autocommit on and buffers the whole result set with no error.

      **An oversized export is refused, never truncated.** Handing somebody a silently shortened copy of
      their account is worse than telling them it failed: they cannot tell a dataset stops early and would
      reasonably conclude the missing part never existed.

      One gap it closed that it also created: an export archive is a whole account in one ZIP, and
      `MediaAccountErasure` only clears the uploads and media buckets. `UserSettingsAccountErasure` now
      deletes the exports prefix too, verifies it is empty, and clears `export_object_key` on the retained
      request row — keeping `manifest_hash`, which is 32 bytes and the only way to confirm an archive
      somebody downloaded before the deletion is the one we produced.

      Divergences from `docs/security/PRIVACY_MODEL.md` §6.1 are recorded there in a new "As built"
      subsection rather than left silent. The load-bearing one: the document specifies a **stepped-up**
      session for the download, and `MfaService.stepUp` verifies a second factor that an ordinary account may
      not have — so requiring it would refuse most people with an error telling them to do something they
      cannot do. That is the unsatisfiable-control failure already found once in the staff MFA gate. A
      password confirmation buys the same property and every account can satisfy it.

- [x] **Media originals are not in the export archive.** The largest incomplete part of it. The archive
      carries each asset's metadata, alt text, dimensions and SHA-256, and states the absence as an omission
      in `README.txt` and `index.html` rather than letting somebody believe a file listing their photos
      contains them. Closing it means streaming each original out of the media bucket into the ZIP, which
      makes the worker move bytes proportional to an account's whole upload history and forces the size
      ceiling to be reconsidered. Presigned URLs are **not** a substitute: they expire in minutes, so an
      archive of them is an archive of dead links.
      Done (2026-09-28): `DataExportWorker` streams originals into `files/` outside the transaction, capped by
      `nexora.users.export.max-file-bytes` (`ExportArchiveBuilder`, `ExportFileSink`).
- [x] **No multi-part export, so a very large account is refused rather than split.** `PRIVACY_MODEL.md`
      §6.1 specifies `export.part01.zip…` and says no export is refused for size. Above
      `nexora.limits.max-export-archive-bytes` (2 GiB) one is, with a reason naming the support address. No
      real account approaches the ceiling today because media bytes are not in the archive, so this becomes
      urgent at the same moment the entry above is closed.
      Done (2026-09-28): V1047 export parts; `ExportArchiveBuilder.PartConsumer` uploads each part and
      `DataExportWorker` records them.
- [x] **No email when an export is ready, and no audit row for a download.** In-app only, via
      `GET /users/me/data-requests`. The email is the usual blocker (no provider). The audit row is not:
      `@RequiresPermission(audited = true)` is declared on both export routes and nothing yet writes
      `security_audit_event`, which is the pre-existing gap recorded further up this file — a download of a
      complete account copy is exactly the event that most needs to be in it.
      Done (2026-09-28): `users/domain/DataExportReadyMailer` (`mail/users.export-ready.txt`) plus the
      `DATA_REQUEST_READY` notification (`users.DataExportReady`); `POST /api/v1/users/me/export/{requestId}/download`
      is `audited = true`, which `security/domain/AuditWriter` now enforces.
- [x] Account deletion 9-step saga, idempotent and resumable, with deletion-replay registration. **This box was
      stale, not open.** `AccountDeletionWorker` runs due deletions every five minutes and stalled ones on a
      _separate_ schedule, deliberately: in one pass, a single deletion whose media bucket is unreachable would
      be retried at the front of every batch forever and nobody else's would run.

      A participant failure stops the saga, records the reason and leaves the request `IN_PROGRESS` — not
      `REJECTED`, which is terminal, because a participant failure is a retry rather than a refusal. The
      tombstone seal is last and is the point of no return; everything before it is repeatable. Outcome is
      `PARTIALLY_FULFILLED` when anything was retained, rather than `COMPLETED`, so the record never claims an
      erasure that did not happen. Status writes are each `REQUIRES_NEW`, so a deletion that failed can still
      record that it failed.

      Verified by reading, not by running — `scripts/smoke-export.sh` and the deletion path both need a database

## Clients

- [x] `@nexora/design-tokens` — colours, type, spacing, radii, shadows, motion; CSS vars + Tailwind preset + Dart output
- [x] `@nexora/shared-types`, `@nexora/validation`, `@nexora/contracts`, `@nexora/analytics-events` — all
      four now exist and typecheck. The three new ones were empty directories with no `package.json`.

      The line that decided what goes where: `contracts` is **generated** from the server's OpenAPI
      document and describes endpoint shapes, so nothing may be hand-written in it. These three hold what
      no endpoint defines and the server therefore cannot describe. The test is "if the server changed,
      would this type be wrong?" — if yes it belongs in `contracts`; if it would merely be *unused*, it
      belongs here.

      **`shared-types`** — branded identifiers, `Cursor`, `IsoTimestamp`, the `ActionResult` envelope and
      a `Page<T>`. The brands matter because every id in this system is a uuid7 string, so the compiler
      cannot tell a post id from a user id, and every function taking two of them has a silent
      argument-order bug available to it. That is not hypothetical here: the moderation and privacy paths
      pass ids in order-significant pairs constantly (viewer/target, blocker/blocked, reporter/subject),
      and getting one backwards is an authorization bug that passes review because both arguments look
      identical. `Page<T>` documents on the type that `nextCursor` absent means the end but a **short page
      does not** — the privacy gate drops items during hydration, and assuming otherwise silently
      truncates every list in the product.

      **`validation`** — and the important decision is what it refuses to contain. Structural rules are
      mirrored (the handle charset and shape are a canonical product decision compiled into the server,
      changed only by a migration). Numeric limits are **not**: `postBodyMaxChars`, password min/max and
      the rest are deployment configuration already published by `GET /api/v1/meta/config`, so the
      validators take them as arguments. A caller cannot accidentally validate against a stale hardcoded
      number because there is no hardcoded number to reach for. `countCharacters` iterates code points
      rather than using `.length`, because the server counts code points and a composer using UTF-16
      units disagrees with it on any emoji — showing a count that refuses a post the server would accept.
      Password composition rules are deliberately absent: they measurably push people towards
      `Password1!` and away from passphrases.

      **`analytics-events`** — the brief §46 catalogue as a discriminated union, so `video_25_percent`
      without a `videoId` and a `positionMs` does not compile. `track(name: string, props: object)` is the
      usual shape and cannot be reviewed: a typo creates an event that silently never appears in a
      dashboard. Two privacy properties are structural rather than advisory: **no event carries content**
      (a search event has `queryLength` and `resultCount`, never the query), and consent is a client
      *hint* that the server must re-verify, because the flag is attacker-controlled and a long-open tab
      may hold a preference the user has since revoked. Negative signals (`post_hidden`,
      `negative_feedback`) are first-class, because brief §47 requires counter-metrics and a ranking
      change that raises engagement while doubling the hide rate is invisible without them.

      **Status: the server side is built; the client still does not send.** `POST /api/v1/analytics/events`
      exists and `com.nexora.analytics` implements ingestion, the consent gate, the property deny-list and
      the rollup. What is still missing is the wiring in `apps/web`: the default transport in
      `packages/analytics-events` continues to discard events and log one warning, because nothing has
      replaced it with an HTTP transport pointed at the new endpoint. Stated here and in the package, per
      brief §69.

      And `contracts` is under-consumed in a way worth naming, because it is the gap that already caused a
      real bug: `apps/web/src/lib/types.ts` imports five types from it and **hand-writes** the rest —
      `PostView`, `FeedResponse`, `EntitySpan`, `NotificationView`, `CommentView`, plus everything added
      this session for the graph, search, reporting and account-lifecycle surfaces. Generated equivalents
      exist for several of them. The hand-written `CommentView` was already missing five fields the server
      sends (`viewerReaction`, `pinned`, `canReply`, `canModerate`, `editedAt`), which is exactly the drift
      this package was created to stop; it was corrected against the Java record while building the comment
      thread, but correcting by hand only resets the clock.

      `ReportReceipt` was likewise written from a guess and then corrected against `ReportService.Receipt`
      after checking — the guess had invented a `duplicate` field and missed `caseId`, `severity`,
      `escalated` and `contentLimited`.

      ~~Also worth stating: `pnpm lint` has never worked in either app.~~ **Fixed.** See the
      `@nexora/eslint-config` entry below.

- [x] **`@nexora/eslint-config` — `pnpm lint` works, for the first time.**

      It had never run. Both apps declared `"lint": "next lint"` with no ESLint dependency and no config
      file, so `next lint` fell through to its interactive first-run setup — which prompts, which means it
      hangs rather than fails. CI consequently never ran it, `next build` printed "Skipping linting", and
      the root `lint` script was one that could not pass. `packages/design-tokens` declared
      `"lint": "tsc --noEmit"`, which is what its `typecheck` already did, so it reported success while
      linting nothing.

      Now: ESLint 9 flat config in `packages/eslint-config`, consumed by both apps plus `contracts` and
      `design-tokens`, all running `eslint .`, wired into CI's `frontend` job after `typecheck`. A package
      rather than root devDependencies because pnpm does not hoist — a root devDependency is not resolvable
      from `apps/web`, so the shape that looks simpler does not work.

      Type-aware rules are on, which is the only way brief §78's "no `any`, no suppressed errors" is
      enforceable rather than aspirational. `no-floating-promises` is the most valuable of them: a floating
      promise in a Server Action is a mutation whose failure nobody observes — the action reports success
      and the write did not happen.

      **It found 57 problems on first run, and triaging them was the real work.** Three categories:

      - **Genuine defects, fixed.** `settings/blocked/page.tsx` had a bare `new Map()` inferring
        `Map<any, any>`, which switched off type checking on every row prop downstream. And 11 occurrences
        of `String(formData.get(x) ?? '')` across four admin action files: `FormData.get` is typed
        `string | File | null`, so that idiom is well typed and produces the literal `"[object Object]"`
        for any request carrying a file part under that name. The values affected were a case id, a lock
        token, an enforcement action, a **policy rule citation** and a **moderator's rationale** — two of
        which land in an audit row, where `"[object Object]"` is an unfalsifiable entry. Fixed with
        `apps/admin/src/lib/form.ts`, which treats a non-string entry as absent so the caller's existing
        "missing field" branch handles it. It deliberately offers `formString` (trimmed) and
        `formStringRaw` (not), because trimming a password would reject a correct one and trimming a
        pasted TOTP code is required.
      - **A rule I was wrong to enable, removed.** `consistent-type-definitions` flagged 43 existing
        `interface` declarations. `interface` vs `type` is a genuine toss-up, the codebase had already
        settled, and rewriting 43 working declarations to match a preference introduced with the linter is
        diff noise that would have buried the findings above.
      - **False positives, suppressed narrowly with the reason.** `no-autofocus` on the reply composer —
        it is focused when it mounts in response to the user pressing Reply, which is
        focus-on-interaction and what WAI-ARIA recommends; the rule cannot distinguish that from
        focus-on-page-load. Backdrop-click dismissal on a `<dialog>` opened with `showModal()`, where
        Escape, focus trapping and inert background content are already provided by the platform.
        `label-has-associated-control` on a styled radio row, where the accessible text is three levels
        deep and the rule's default search depth is two.

        The autoFocus on the admin users **search** page was removed rather than suppressed, because
        there the rule is right: that page renders a results table, so focusing the input on load moves
        focus before either the heading or the results are announced.

      Two mistakes of my own worth recording, because both produce a config that appears to work:
      spreading `tseslint.configs.disableTypeChecked` and then declaring `rules` **replaces** its rules
      object rather than extending it, silently re-enabling every type-aware rule; and flat config resolves
      by order, so exemptions placed before `eslint-config-next` — which matches every file — are
      overridden. The first showed up as ESLint crashing while type-checking `eslint.config.mjs` itself.
      Also: `eslint-disable-next-line` applies to the next *line*, so a directive followed by more comment
      lines suppresses nothing and is then reported as an unused directive; those are block comments now.

- [x] Web: design system, BFF cookie session, CSRF, auth screens, onboarding, feed, composer, profile, settings

      Partially done, and the remainder is named rather than implied. **Built:** design system, BFF cookie
      session, auth screens, feed, composer, profile, post detail with comments, graph lists, requests,
      search, and four settings screens — 17 routes. **Not built:** onboarding (registration still
      hardcodes `region: 'IN'`, `locale: 'en-IN'`, `timezone: 'Asia/Kolkata'` because there is no screen to
      collect them), messaging, communities, media upload, MFA at sign-in (`signIn` refuses
      `MFA_REQUIRED` with `MFA_NOT_SUPPORTED_IN_WEB`; the admin console does implement it), and passkey
      enrolment (driven by a Playwright test against the API, with no screen).

      CSRF is not separately implemented and does not need to be for the current surface: every mutation
      goes through a Server Action, and the session cookies are `sameSite: 'lax'`. That is a statement
      about what exists, not a claim of general CSRF protection — a future non-Action mutation endpoint
      would need a token.
      Done (2026-09-28): every "not built" item above now exists — `app/(app)/onboarding`, registration collects
      country/timezone/locale, `app/(app)/messages`, `communities`, photo/video upload, `/login/mfa` (TOTP,
      recovery code, passkey) and passkey enrolment in Settings → Security. The one non-Action mutation route,
      `app/api/analytics/route.ts`, refuses anything that is not same-origin (`Sec-Fetch-Site` / `Origin`).

- [x] **Web: profile, post detail, graph lists, requests, search and settings.** The two that fixed
      broken flows rather than adding new ones are `/u/[handle]` and `/p/[postId]`: both were already
      linked — from the nav's Profile entry, from every author name and comment button in `PostCard`, from
      every resolved mention in `PostBody`, and from the notification tray's "View" link — and both 404'd.

      Three decisions worth recording:

      **The profile page reads the friend-request lists, which looks like overfetching and is not.**
      `ProfileView.relationshipLabel` cannot return `REQUESTED` (see the open item above), and more
      importantly the request *ids* needed to cancel or accept are not on the view at all. Those lists are
      the only way to render the friend button correctly.

      **`ProfileView.canMessage` is deliberately not passed to the actions component.** The flag is real
      and correct, and there is no messaging screen to send anybody to — so accepting it and ignoring it
      would leave a prop that looks wired and is not.

      **The privacy screen submits only changed keys.** Every key in a PATCH becomes permanently *explicit*
      server-side, so a form that submitted all thirty would, on the first toggle, opt the user out of
      every future default change — including ones that tighten privacy. The component holds state purely
      to diff against the server's values, which is the entire reason it is not a plain `<form action>`.

- [x] **Web: events.** `/events` (discovery, own events, unanswered invitations), `/events/new`, `/e/[eventId]`
      with RSVP and host controls. The first of the five backend modules to get an interface, and the reason it
      went first is that it is the only one of them a default account can use end to end: pages needs the
      `CREATOR` role, stories and reels need media upload, and discover is read-only.

      Four decisions worth recording, because each is a place the obvious implementation is wrong:

      **The joining link is rendered from the server's response, never from optimistic state.** Which RSVP
      button looks selected *is* optimistic — that is the user's own choice and a round trip to see it register
      feels broken. The link is not, because the server withholds `onlineUrl` from anybody who has not committed.
      A client that revealed it on its own authority would render `undefined`, or keep showing a stale link after
      the answer changed to "can't go". So `RsvpControls` holds the returned `EventView` and re-renders from it.
      `events.spec.ts` asserts all three transitions, including the withdrawal.

      **Times render in the host's timezone, with the zone named.** Not the reader's. An event carries the zone
      the host meant "7pm" in, and for a physical venue that is the only zone that matters — converting to the
      reader's local time produces a number they will act on and get wrong. `eventTime` uses `Intl` with
      `timeZoneName: 'short'` so the zone is always in the output, and `<time dateTime>` carries the instant.

      **A cancelled event renders fully and loses its controls.** Both halves are deliberate. It stays readable
      with its reason because the people who said they were going need to find out — that is the whole reason
      there is no delete route. The RSVP group is *absent* rather than disabled, because the server refuses an
      answer on a closed event with a 400, and the viewer's existing answer is still shown since "I said I was
      going to the thing that got cancelled" is exactly what they came to check.

      **`PRIVATE` is labelled "Invite only" and `COMMUNITY` gets a sentence.** Two of the six visibility values
      mean close to the opposite of what the word suggests: `PRIVATE` on an event means "invited", not "only me",
      and `COMMUNITY` is not narrower than `FOLLOWERS` — a member who does not follow the host can read it while a
      follower who is not a member cannot. Anyone reading the list as a ladder gets that one wrong, so
      `lib/events.ts` pairs every label with who can actually read it.

- [x] Web: events — editing, invitations and co-host management (2026-09-26: `/e/[id]/edit`, invite panel, co-host controls)

      `updateEvent`, `inviteToEvent`, `addCohost` and `removeCohost` all exist in `event-actions.ts` and are
      called by nothing. That is deliberate rather than half-finished: each needs a surface `HostControls` is the
      wrong shape for, and a button that opens nothing is the fake affordance §69 rules out.

      - **Editing** needs the create form in an update mode with `relocate` wired to the venue fields. The flag
        is the whole difficulty: the server ignores every venue field without it, so a form that forgets it
        returns 200 and changes nothing, which looks exactly like a save that worked.
      - **Inviting** needs a people picker over the caller's graph. Also needs care in the copy: the receipt
        reports how many were skipped and must never say *who* or *why*, because that would turn the form into a
        probe for other people's `privacy.events.who_can_invite`.
      - **Co-hosts** need a picker restricted to people who have already answered, since the server refuses
        anybody who is not attending with `userId`/`NOT_ATTENDING`.

- [x] Web: a `COMMUNITY`-visibility event can be created from the form (2026-09-26)

      `/events/new` loads `/communities/mine` and offers `COMMUNITY` only when the caller has an active, unbanned
      membership; the picker is required with that visibility and `communityId` is sent only with it. The server
      still re-checks membership and bans. The community page lists upcoming events and links members to
      `/events/new?community=<id>`. The edit form keeps `COMMUNITY` available for an event that has a community.
      `e2e/community-events-totp.spec.ts`.

- [x] Web: every required state per screen; `noindex` by default; SSR privacy gate for public routes

      Each new screen has explicit error, empty and content branches plus a `loading.tsx` skeleton, and
      the states that are *distinct* are kept distinct rather than collapsed: a withheld graph list renders
      as "this list is private" and not as "no followers" (the API returns `403 FOLLOWERS_LIST_PRIVATE`
      specifically so a client can tell them apart); trending distinguishes "never computed" from "nothing
      trending"; a person a viewer may not resolve renders as an unavailable row that still occupies its
      place in the count, rather than being dropped so the list silently disagrees with the number above it.

      `(app)/layout.tsx` sets `robots: noindex` for the whole authenticated segment. `/p/[postId]` is
      reachable without a session, so it sets `noindex` explicitly for anything whose audience is not
      `PUBLIC` — written out rather than inferred from "the gate would have stopped us", because that would
      make an SEO guarantee depend on a second file staying correct.

- [x] **Admin: staff login with MFA, RBAC-annotated navigation, moderation console, audit log.**
      `apps/admin` is a Next.js 15 console on port 3200: a two-step staff sign-in, an overview, the
      moderation queues and one case, account search and account detail, the staff roster, the role →
      permission matrix, and the audit trail with the chain verifier. 11 Playwright tests, all passing,
      wired into CI as `admin-e2e`.

      Three decisions worth knowing, because each is the opposite of the obvious one:

      **Its cookies are `nxs_at`/`nxs_rt`, not `nx_at`/`nx_rt`.** Cookies are scoped by host and not by
      port, so on `localhost` the console and the product app share a jar. Reusing the web app's names
      would mean signing in as a moderator silently replaced the reviewer's own product session, and
      signing out of one would sign out of the other.

      **Navigation is never hidden by an inferred role.** Every link renders and every screen asks the
      API, rendering a per-panel refusal that names the missing permission. Hiding a link is a
      convenience and never a control — and a console that hides what a reviewer cannot do leaves them
      unable to discover what to ask for. Roles are loaded per request from `identity_user_role` and are
      not in the JWT, so a client-side guess would also be wrong the moment a grant is revoked.

      **The grant/revoke form and the appeal-decision form are deliberately absent, and the pages say
      so.** `admin:role:grant` is held only by `ADMIN`, which requires a passkey; a form there would 403
      for every role that can currently reach the console with an authenticator code. Brief §69: no
      buttons that cannot work.

      One thing the console does that is only possible because of the WebAuthn work: it distinguishes
      "this account has no second factor" from "your role needs a hardware one" by calling
      `GET /auth/mfa` — both are `403 MFA_REQUIRED`, and that route is reachable without a factor only
      because of the `@PermitStaffFactorEnrolment` carve-out. The alternative was string-matching server
      prose.

- [x] Mobile: design system, `go_router`, auth + onboarding + feed + composer + profile + settings.
      Riverpod and Dio were **not** adopted: the app has exactly one piece of global state (the session)
      plus three small controllers, and `ChangeNotifier` + an `InheritedWidget` covers it without a second
      idiom to learn. Dio's interceptors would have replaced a refresh-on-401 that already collapses
      concurrent callers onto one attempt and is now covered by tests — a rewrite with no behaviour to gain.
- [x] Mobile: durable mutation queue — nothing a user typed is lost. `Outbox` persists a composed post and
      retries it, and the retry is **safe** rather than hopeful: it reuses one `Idempotency-Key` per entry,
      which the server now honours (see below). Drift was not adopted; the queue and the cached first feed
      page live in the same secure store as the tokens, because both are other people's content sitting on
      the device after the app closes and `shared_preferences` is world-readable on a rooted phone.
- [x] Mobile: `426` forced-update handling — one `onUpdateRequired` on the API client raises a blocking
      screen, rather than each call site deciding.
- [x] Mobile: video (2026-09-26). Gated on `capabilities.videoUpload` plus a listed type; posts (one video,
      alone), stories (≤ 60 s) and reels (new `/reels/new`, ≤ 3 min) stream the file to storage with an exact
      `Content-Length` and publish while transcoding. Playback uses the `HLS` master (`formatHint: hls`) in
      the media viewer, story viewer and reels; posters come from `POSTER`, and playlists are never handed
      to an image widget.
- [x] Mobile: push notifications (2026-09-26). `PushService` registers on sign-in (`PUT
/notifications/devices`: FCM on Android, the raw APNs token on iOS) and unregisters before sign-out;
      tapped notifications open `data.path` mapped onto app routes. Firebase is initialised from
      `--dart-define`s, so an unconfigured build has no push rather than a crash. Receiving a push needs a
      device and a Firebase project; not verified here.
- [x] Mobile: phone sign-in and phone settings; Google/Apple sign-in, signup-ticket completion and
      connect/disconnect (2026-09-26). Native ID tokens carry a server nonce (Apple gets its SHA-256);
      `OAUTH_LINK_REQUIRED` is shown, never auto-linked. Sensitive settings use a new step-up prompt
      (`withStepUp`), which also fixed two existing bugs: removing TOTP sent a password the server ignores
      (it needs a step-up), and recovery codes were read from `recoveryCodes` while the server sends `codes`,
      so enrolment showed none. The account sheets need devices; not verified here.
- [x] Mobile: passkey _enrolment_. Listing and removing credentials works; creating one needs a platform
      authenticator binding this app does not implement, so Security says enrolment is on the web.
      Done (2026-09-28): `features/settings/passkey_enrolment.dart` from the Security screen, enabled only when
      `NEXORA_PASSKEY_RP_ID` is set (`config/environment.dart`); needs a device and an associated domain to
      exercise.
- [x] Mobile: appeal form. `POST /appeals` exists and the mobile Settings screen points at the web app
      instead of pretending to submit one. Done (2026-09-28): `features/settings/standing_screen.dart`
      (`GET /account-status`, `GET /appeals`, `POST /appeals`).
- [x] Mobile: screen-level copy is only partly localised. The ARB catalogues (en, hi) cover navigation,
      states, actions, settings and auth; a good deal of body copy inside individual screens is still an
      English literal. The infrastructure is done, the translation pass is not.
      Done (2026-09-28): `apps/mobile/lib/src/l10n/app_{en,hi,ar}.arb` carry 1521 keys each; Arabic falls back to
      English on 3 placeholder-only keys. (Web: 2225 keys en/hi.)

## Infrastructure and CI

- [x] Docker Compose: PostgreSQL 16, Redis 7, MinIO, Mailpit, OTel collector, Prometheus, Grafana
- [x] Dockerfiles for api / realtime / workers — distroless, non-root, read-only root, pinned by digest.

      Multi-stage, with the runtime stage on `gcr.io/distroless/java21-debian12:nonroot` — a JRE, glibc
      and CA certificates, no shell and no package manager. So an RCE foothold has nothing to pivot
      with: no `sh` to spawn, no `curl` to stage a payload, no `apt` to install one. It also removes
      most of what a container scan actually reports, which is base-OS CVEs.

      Both bases are pinned by **real digests**, fetched from the registries rather than written from
      memory. A tag is a mutable pointer, so a tag-pinned build is not reproducible and a compromised
      tag is invisible in a diff. `scripts/verify.sh` asserts every `FROM` carries an `@sha256:` so a
      tag cannot creep back in.

      Spring Boot's `layertools` splits dependencies from application classes, so an ordinary deploy
      ships a few hundred KB rather than ~60 MB. Maven is installed with a verified SHA-512 rather than
      taken from a `maven:*` base image, which would pin a second JDK that then diverges from ours.

      Read-only root is **not** claimed by the Dockerfile, because a Dockerfile cannot make its own
      filesystem read-only — it is set by the runtime, and the two writable paths (`/tmp`, and
      `/var/export` for the export worker's on-disk ZIP assembly) are declared as `VOLUME` so
      `docker run --read-only` works and so the requirement is discoverable from `docker inspect`.

      `MaxRAMPercentage` differs per deployable and the reasons are workload-specific, not caution:
      75 for api; 70 for realtime, because a gateway holding tens of thousands of idle WebSockets spends
      an unusual share of memory *off*-heap on thread stacks and direct buffers, and starving that
      produces a native OOM with no heap dump; 60 for workers, which deliberately moves large objects
      through native memory. `ExitOnOutOfMemoryError` on all three, because a JVM that has exhausted its
      heap does not recover — it loops in full GCs, stays "up" to a TCP health check, and holds its place
      in the load balancer.

      **Not built.** The Docker daemon is not running in this environment, so none of these has produced
      an image here. The `containers` CI job builds all three and then asserts the three properties that
      are easy to lose in a rebase: that the image runs as uid 65532, that `/bin/sh` is **absent** (a
      base-image swap to alpine for a `HEALTHCHECK` would silently undo the whole point), and that it
      starts on a read-only root filesystem. Then Trivy scans it, failing only on fixable CRITICAL/HIGH —
      an unfixable finding in a base image is real but no pull request can act on it, and a gate that
      cannot be satisfied is one somebody deletes.

- [x] `scripts/bootstrap.sh`, `scripts/verify.sh` — and `verify.sh` found four real classes of problem
      on its first run.

      `bootstrap.sh` performs LOCAL_SETUP.md rather than describing it, checks tool **versions** not just
      presence (Java 17 fails on a record pattern with a bare syntax error; `docker` on PATH with no
      daemon behind it is the most common local failure and every later step then fails obscurely), and
      is idempotent so it doubles as the way to diagnose a broken environment. `--check` verifies
      prerequisites and changes nothing.

      It reports rather than merges a `.env` that has drifted from `.env.example`, because `.env` holds
      local edits a setup script must not overwrite. It deliberately does **not** background the API to
      run the seed: a script that starts a server leaves a process nobody owns and no log anybody can
      read.

      `verify.sh` makes nine assertions about the repository as a set of files — things no compiler or
      test can check. What it found:

      - **24 undocumented environment variables**, including `NEXORA_CURSOR_SIGNING_KEY`. That one is
        *required*: cursors are signed and bound to `{principalId, endpointId, filterHash}`, so a
        deployer following `.env.example` would have started a system where every paginated endpoint
        fails. All 24 are now documented with a placeholder and a reason.
      - **Five unpinned third-party GitHub Actions.** A third-party action runs with access to the
        workflow's secrets, so `@v4` is a mutable tag on somebody else's repository. All are now pinned
        to real 40-character SHAs, fetched from the API. First-party `actions/*` and `github/*` are
        accepted at a major tag because GitHub controls them.
      - **A broken action reference.** `aquasecurity/trivy-action@0.28.0` — the tag is `v0.28.0`, so that
        step would have failed at runtime. The pinning check caught it before it ever ran.
      - **Six scripts without the executable bit**, including `verify-format.sh`, which CI invokes via
        `bash` and so happened to work.

      Two bugs in the checker itself, both found by running it: it treated a commented-out
      `# NEXORA_COOKIE_SECURE=false` as undeclared (that is how this file documents an optional
      variable, so it is documentation) and reported fifteen false positives; and it stripped whitespace
      before removing the trailing `# v4` comment, gluing the comment onto the SHA so every correctly
      pinned action was reported as unpinned. A checker with false positives is a checker that gets
      ignored, which makes both of those worth more than a footnote.

      It also found that `.gitignore` was ignoring `.terraform.lock.hcl`. That file should be
      **committed**: it pins each provider's version and its per-platform checksums, so committing it is
      what makes a build reproducible and turns a compromised provider release into a checksum mismatch
      rather than a silent upgrade. Fixed, along with adding `*.tfplan` — a plan file records what will
      be written, which includes resolved secret values.

- [ ] CI: format, lint, typecheck, backend unit/arch/integration/**authorization**, api-contract + oasdiff, web unit + a11y, mobile analyze, security scan, e2e-critical

      Partially done, and the remainder is named. **Added:** `Lint` (see `@nexora/eslint-config`),
      `Repository hygiene` (`verify.sh`), an `infrastructure` job (`tofu fmt -check`, `validate` across
      every module and environment, Checkov), and a `containers` job (build all three images, assert
      non-root / no-shell / read-only-root, Trivy scan with SARIF upload).

      **Still missing:** a dedicated authorization test job — the property is currently enforced by
      `EndpointAuthorizationCoverage` refusing to boot and asserted from the log, which is real but is
      not the same as the negative tests brief §52 asks for; `oasdiff`, so a breaking API change is
      caught rather than merely a drifted document; web unit tests and an automated a11y assertion (the
      Playwright a11y spec exists but nothing runs axe over every route); `flutter analyze`, which has
      no subject yet.
      Remaining (2026-09-28): `oasdiff` (`contract` job) and `flutter analyze --fatal-infos` (`mobile` job) now
      run, so what is left is a dedicated negative authorization test job (brief §52), web unit tests, and an axe
      pass over every route (`apps/web/e2e/accessibility.spec.ts` does not use axe).

- [x] Terraform: VPC, ALB, ECS, RDS, ElastiCache, S3, CloudFront, WAF, Secrets Manager, IAM.

      Four modules (`network`, `data`, `storage`, `compute`) and two environments. **All six validate**
      (`tofu validate`, OpenTofu 1.12.6 with AWS provider 5.100.0) and `tofu fmt -recursive -check`
      passes. `validate` earned its place immediately: it caught `name_prefix` on
      `aws_elasticache_parameter_group`, which does not support it — `aws_db_parameter_group` does, which
      is precisely why the mistake is easy to make and hard to see.

      **Not applied.** No AWS account has run this, so nothing here is evidence that an apply succeeds.
      `README.md` in that directory says so, and the two genuinely account-specific values (an ACM
      certificate ARN and a CLOUDFRONT-scope WAF ACL in us-east-1) are marked `TODO(infra)` in place
      rather than filled with a placeholder that would fail at apply with a misleading message.

      The decisions worth reading, because each is the opposite of the common default:

      **Three subnet tiers, not two.** The usual public/private split puts the database in the same
      subnet as the application, so a compromised task can reach the database *and* the internet. The
      isolated tier has no `0.0.0.0/0` route at all, in either direction — that **absence** is the
      control, so an exfiltration attempt fails at the routing table rather than at a security group
      somebody might later widen.

      **Task egress is enumerated, not "allow all".** This is the control that makes
      `platform.http.SafeHttpClient`'s documented inability to defeat DNS rebinding acceptable: a task
      can reach 443, the data tier and the VPC resolver, and nothing else. VPC endpoints for S3, ECR,
      Secrets Manager, KMS, logs and CloudWatch exist so that narrowness is possible — without them
      every task needs broad outbound HTTPS just to pull an image.

      **Two IAM roles per task, never one.** The execution role fetches secrets before the container
      starts; the task role is what application code runs as and can reach S3 only. Collapsing them is
      the common shortcut and it hands application code the ability to read every secret in the account.

      **`maxmemory-policy = allkeys-lru`**, and this is the load-bearing line in the data module. The
      default `volatile-lru` evicts only keys with a TTL — which looks right, until you notice that
      idempotency reservations and rate-limit buckets also carry TTLs, so Redis would be free to evict a
      reservation currently protecting an in-flight write, or a login limiter currently holding off a
      credential-stuffing run. `noeviction` is worse: writes fail, and both of those subsystems fail
      closed, so the product stops accepting logins.

      **Autoscaling on request count, not CPU.** A JVM serving IO-bound requests becomes latency-bound
      waiting on PostgreSQL and Redis long before it becomes CPU-bound, so CPU is a lagging indicator and
      scaling on it adds capacity after users have noticed. Scale out in 60s, in after 600s — removing
      capacity during a lull is how a service loses what it needs two minutes later.

      **`skip_final_snapshot = false` and `deletion_protection = true`, in staging too.** A staging
      database still holds a week of test data somebody is midway through using, and `terraform destroy`
      in the wrong directory is exactly the accident this prevents. Relatedly, environments are separate
      **directories** rather than workspaces: workspaces share one backend and one variable file, so an
      apply in the wrong workspace is one mistyped word from production and the only guard is a habit.

      **Passwords are generated in Terraform, never passed as variables.** A password in a variable is a
      password in the plan output and in whatever CI log printed it. `random_bytes` for the 32-byte keys,
      stored in Secrets Manager, with `ignore_changes` on the secret value — regenerating
      `data_encryption_key` would lock every enrolled user out of their second factor (TOTP seeds are
      sealed with it and there is no re-encryption path yet), and a new `contact_lookup_pepper` would
      make every existing contact hash unmatchable, so nobody could be found by email or phone again.

- [x] Kubernetes manifests validated in CI (staged for Phase 4, not deployed).

      Kustomize base plus staging and production overlays. **Verified**: both overlays build
      (`kustomize build`) and every resource in the built output passes `kubeconform -strict` against
      Kubernetes 1.31.0 — **18 resources, 18 valid, 0 errors** for each. `kubeconform` and `kustomize`
      were installed to make that a measurement rather than an assertion.

      **Not applied.** The deployment target is ECS Fargate, and brief §98 says not to run Kubernetes
      without a need — the trigger is written down in `SCALING_STRATEGY.md` Phase 4 and none of its
      conditions is met.

      Why keep validated-but-unapplied manifests at all: **this is where the security posture the
      Dockerfiles describe is actually enforced.** `readOnlyRootFilesystem`, `runAsNonRoot`, dropped
      capabilities and `seccompProfile` are runtime settings that no Dockerfile can set. Having them here
      means the image work and the runtime that enforces it were designed together, and CI asserts both
      halves — the `containers` job checks the image has no shell and runs as 65532; this job checks all
      three workloads in both overlays carry the four required settings and grant none of `runAsUser: 0`,
      `privileged`, `hostNetwork`, `hostPID`. A schema check cannot do that, because `runAsNonRoot: false`
      is valid YAML.

      Decisions worth reading:

      **Three probes answering three different questions.** `startupProbe` with a 300 s budget because
      Flyway applies migrations at boot, so a cold start against a fresh database is legitimately slow and
      a liveness probe would otherwise kill the pod mid-migration, forever. `readinessProbe` fails on a
      lost database connection, which removes the pod from the Service *without* restarting it — correct,
      because a restart does not fix a database outage and a restart loop makes recovery slower.
      `livenessProbe` is deliberately the shallowest: if it also tested the database, an outage would
      restart every pod at once and turn a dependency failure into a total one.

      **`requests == limits` for memory, and no CPU limit at all.** Memory is not compressible, so a pod
      over its request but under its limit is one the scheduler has over-committed, resolved by OOMKilling
      whichever pod allocates next; equal values mean Guaranteed QoS. A CPU limit throttles through CFS
      quota, and a JVM throttled mid-request produces latency spikes indistinguishable from a slow
      database — so the request guarantees a share and the absent limit lets a burst finish.

      **No `replicas` on the api and realtime Deployments.** The HPA owns it. Setting both means every
      `kubectl apply` resets the count and the HPA scales back up, which is a visible oscillation on every
      deploy.

      **`terminationGracePeriodSeconds` differs 30 / 300 / 120.** The gateway's is ten times the API's
      because a WebSocket is a long-lived connection to one pod and a deploy has to let clients drift off
      rather than cutting them. Workers get 120 because one may be mid-way through assembling an export
      archive, and killing it there leaves a partial object in S3 plus a row claiming the job is running.

      **Workers have no Service and no HPA, and `strategy: Recreate`.** No Service because nothing calls
      it — creating one would publish an endpoint somebody could route to. No HPA because queue depth is
      the right signal and no metric publishes it yet; scaling on CPU would add workers when a transcode
      is busy, which is when adding them helps least (`TODO(infra)`). `Recreate` because a rolling update
      would briefly run two versions of the fan-out logic at once, and a few seconds with no workers is
      invisible since the outbox is durable.

      **The staging overlay lowers the realtime PodDisruptionBudget to 1.** A `minAvailable: 2` against a
      single replica can never be satisfied, so the eviction API refuses every node drain and a cluster
      upgrade stalls with no obvious cause.

      **NetworkPolicy is default-deny with DNS granted separately**, and the egress `ipBlock` excludes
      `169.254.0.0/16` — the metadata service, where one unauthenticated GET on a pre-IMDSv2 node returns
      node role credentials. That exclusion is the highest-value line in the file, and it is why egress is
      an `ipBlock` rather than a selector: RDS and ElastiCache are outside the cluster, so no pod selector
      can describe them. Stated in the file: a NetworkPolicy is enforced by the CNI, so on a cluster whose
      CNI does not implement them every one of these is silently inert — confirming CNI support is a step
      in the Phase 4 runbook, not an assumption.

      **`automountServiceAccountToken: false`.** These pods watch nothing and create nothing, so a mounted
      token is only a credential an RCE could use to enumerate the cluster. The namespace also enforces the
      `restricted` Pod Security Standard, which catches a manifest added later without a security context —
      the realistic failure, because nobody strips a securityContext from an existing file but everybody
      forgets one in a new file.

      No `Secret` manifest exists anywhere here. Secrets arrive as `nexora-secrets`, created by External
      Secrets Operator from Secrets Manager; a Secret in git is a secret in git. The ConfigMap generator
      deliberately keeps its name hash so a config change rolls the pods — without it, editing a value
      updates the ConfigMap and every pod keeps the old one until something unrelated restarts it, which
      is a change that appears applied and is not.

- [x] Backup configuration + monitoring per `docs/operations/DISASTER_RECOVERY.md` §6. Done (2026-09-28):
      `infrastructure/terraform/modules/backup` (vaults with lock, DR copy, RDS automated-backup replication, plan),
      `modules/alarms/backup.tf` (failure and no-success alarms), `scripts/dr/restore-drill.sh`. Not applied to any
      account.
- [x] Kubernetes manifests validated in CI (staged for Phase 4, not deployed). Done (2026-09-28): `ci.yml`
      `infrastructure` job builds the overlays and runs `kubeconform -strict` (pinned, checksum-verified), plus
      security-context assertions

---

# Phase 3 — realtime communication

## Messaging (`messaging`) — built

- [x] Conversations: direct and group. Direct creation is idempotent through a canonical
      `min(uuid):max(uuid)` `direct_key` with a unique partial index, so two simultaneous taps cannot split a
      history in half
- [x] Membership is the only access grant. No admin override and no staff role reads a conversation by virtue
      of holding a role; a non-member gets `CONVERSATION_NOT_FOUND`, never `403`
- [x] Messages: send, history (cursor-paginated, bounded below by the reader's `joined_at`), edit within a
      window, unsend for everyone (clears body **and** media), delete for me (per-user, invisible to others)
- [x] Message requests: first contact outside `WHO_CAN_MESSAGE` is stored, not refused, and not delivered.
      Accepting releases the backlog with one notification; declining is silent and permanent
- [x] Read receipts, reciprocal in both directions, with the read marker still advancing when receipts are off
- [x] Typing indicators and presence in Redis with short TTLs — the two places Redis is authoritative
      (`adr/0003`) — gated by `TYPING_INDICATORS`, `SHOW_ONLINE_STATUS` and `SHOW_LAST_ACTIVE`
- [x] Group administration: add (filtered by `WHO_CAN_ADD_TO_GROUP`, omissions reported as a count not a
      list), remove, promote, rename, leave with admin succession
- [x] Attachments through the existing `media` signed-upload pipeline, claimed inside the send transaction
- [x] Blocking cuts messaging in both directions; a group send is refused rather than partially delivered
- [x] Reactions on messages via the `reactions` module; message reports via the `moderation` module, with a
      fixed evidence window
- [x] `MessagingAccountErasure`, `MESSAGE` notification categories, four domain events on the outbox
- [x] `scripts/smoke-messaging.sh`: **101 assertions, 0 failures**
- [x] **The realtime gateway exists.** This item previously read "`backend/realtime` is still a one-file
      skeleton", which had stopped being true: it is a working WebSocket gateway on `:8081/ws` with an AUTH
      handshake, a four-namespace channel grammar, subscription authorisation, and `scripts/smoke-realtime.sh`
      passing 55 assertions — including the one the module exists for, a message sent over **HTTP to the API**
      arriving as a frame on a socket held by the **gateway process**. That is what makes it one delivery path
      reusing `messaging` rather than a parallel implementation of it.
- [x] **`messaging` has a web client.** Five routes in `apps/web`, a Messages nav entry, a Message button on
      every profile, and 6 Playwright tests across two viewports. Inbox with request routing, conversation
      with tombstones and read state, edit/unsend/hide, group administration, per-member mute and
      notification level, message requests with accept/decline, and a new-conversation picker that opens a
      direct conversation for one person and creates a group for several.
- [x] **The web client uses the realtime gateway.** `apps/web/src/app/api/realtime/route.ts` reads the access
      cookie server-side, opens the gateway socket (edge headers, so the per-address cap counts the user rather
      than the web server), subscribes to `user:<me>` and the open conversations, and streams `MSG`, `TYPING`,
      `RECEIPT` and `NOTIFICATION` as SSE. `RealtimeProvider` keeps one stream per tab; `LiveConversation`
      refreshes on events and falls back to `ConversationPoller` when offline; the nav badge updates from
      `NOTIFICATION.unreadCount`. REST typing and read receipts now publish to the bus, so web users are seen typing
      by socket clients. Token expiry (4401) ends the stream and `EventSource` reconnects through the refreshing
      middleware. Verified by `apps/web/e2e/realtime.spec.ts`.
- [x] Message media in the web client (2026-09-26: attach one photo, rendered attachments). `MessageView.media` is acknowledged as "1 attachment · not shown here
      yet" rather than rendered, because there is no rendition URL wired on this path and an `<img>` would
      point at nothing. The composer cannot attach anything either — send takes `mediaAssetId` and no UI
      supplies one
- [x] Message reactions in the web client (2026-09-26: reaction picker). The API is real (`PUT /reactions/MESSAGE/{id}`, and `MessageView`
      already carries `reactionCount` and `ownReaction`, both of which are rendered) but there is no control
      to add or remove one
- [x] Voice notes, forwarding, and multi-asset attachments per message. `messaging_message` carries
      `forwarded_from_message_id` and nothing sets it. Done (2026-09-28): `messaging/domain/MessageAttachments`
      (albums up to `maxPerMessage`; one voice note or document alone), forwarding in `MessageService` /
      `MessageEntity`
- [x] Push and email fan-out for messages — blocked on a provider, like every other notification channel.
      Done (2026-09-28): `MessageSent` → `NotificationEventHandler` → `MESSAGE` notifications (grouped per
      conversation) → `NotificationDeliveryService` push/email; production still needs FCM/APNs credentials
      (see Blocked)

---

# P1

- [x] **`featureflags` module: definitions, targeting, kill switches, invalidation.** Built on the `V1010`
      schema and the `V1011` reference data, which already held eight kill switches and nine phase gates.
      4 routes, 41 new unit tests, `api` 389 → 430.

      `FlagEvaluator` is pure — no Spring, no database, no clock, no randomness — which is what lets those
      41 tests cover combinations a shell suite could only observe through one composite boolean.

      **The order is the contract:** master switch, then rules in `sortOrder` with **first match wins**,
      then percentage. Rules before percentage is what makes an explicit allow-list immune to the dice
      roll — an internal tester must get the feature at 0%, and one account reporting a bug must be
      excludable without touching the rollout. First-match-wins rather than a boolean expression language
      because a person has to predict this during an incident from a list of rows, and precedence tables do
      not get read at 3am. The cost is that "A and B" is inexpressible, which is fine: two dimensions that
      must both hold wants a real segmentation service, and putting one in a flag table produces something
      nobody can debug.

      **Three findings worth recording, each of which would have been a silent high-consequence bug:**

      *Trust level must not be compared by ordinal.* `TrustLevel` is declared `T0(0), T1(1), T2(2), T3(3),
      TR(-1)` — so `TR`, which means *restricted* and is the lowest trust there is, has the **highest**
      ordinal. My first draft compared ordinals, which would have ranked a restricted account above `T3`,
      so every rule written as `TRUST_LEVEL GTE T2` to keep a feature away from new and abusive accounts
      would have matched exactly those accounts. The enum already carries `atLeast()`, whose real rule is
      `this != TR && level >= other.level`; the evaluator uses it, and a test asserts `TR` satisfies no
      threshold.

      *A missing dimension must not satisfy `NOT_IN`.* "Everybody except India" is `COUNTRY NOT_IN [IN] ->
      true`. If an absent country satisfied `NOT_IN`, every caller whose country is unknown would match —
      so the geo restriction would hold for the accounts we know about and fail open for everybody else.
      Both `IN` and `NOT_IN` are false on an absent value. `ROLE` is deliberately different: "holds no
      roles" is a known answer rather than an absent one, so `NOT_IN` *is* satisfiable there.

      *Version comparison must be numeric.* `"1.10.0" < "1.9.0"` is true for strings. A rollout gated on
      `APP_VERSION GTE 1.9.0` with a string compare would switch itself back **off** for every client that
      upgraded to 1.10 — appearing to work for weeks and then reversing on the release meant to complete
      it. `AppVersion` parses one to four components, treats `1.4` as `1.4.0`, and returns empty rather
      than throwing for anything malformed, which fails the rule closed in both directions (`LT` must not
      be satisfied by falling out of `GTE`).

      **Percentage buckets are `CRC32(length-prefixed flagKey + userId) % 100`, not random.** Randomness
      has neither property needed: stability, so a user does not flip between page loads and make an
      experiment readout meaningless; and independence across flags, so the same unlucky 10% do not receive
      every staged rollout and experience the product as permanently experimental. Length-prefixed because
      `a`+`bc` colliding with `ab`+`c` would put two flags on one bucket and reintroduce exactly that
      correlation. Not `String.hashCode`, which is not stable across JVMs and would re-bucket everybody on
      an upgrade. A partial rollout is **off** for anonymous callers rather than randomised — stated
      because it has a real consequence: staging anything on a pre-auth screen reaches nobody until 100%,
      so such a flag must target platform or version instead.

      **`isEnabled` fails closed and `isSubsystemAvailable` fails open**, and both live in one class so no
      caller picks a default by accident. An unreadable flag store must not enable a feature; an unreadable
      *kill switch* must not take search down because we could not confirm it was allowed to run. Getting
      that pair backwards turns one unavailable table into a total outage.

      **Invalidation needs no pub/sub, and the TODO line asking for it was describing a different design.**
      The definitions are one shared Redis entry, so `CachePort.evict` removes it once and every instance
      misses and reloads — pub/sub is only needed when each instance holds its own in-process copy. And
      because `evict` *throws*, a write that could not be published fails the request rather than telling an
      operator a kill switch was pulled when it may not have reached the other instances.

      The whole flag set is one cache entry rather than one per flag or one per `(flag, account)`: a page
      renders a dozen gated components, so per-flag caching is a dozen round trips, and per-pair caching is
      40 million keys with no way to invalidate them. Definitions are identical for everyone; evaluation is
      in-process and costs a CRC32.

      Reads use `JdbcTemplate`, not JPA, following `MetaController` which already reads
      `featureflags_min_version` the same way. These are small reference tables read as a whole set;
      JPA would add three entities that Hibernate validates against the live schema at boot, so one
      column-name typo becomes a process that will not start — and `values text[]` maps directly in JDBC
      and awkwardly in JPA.

      **What it deliberately does not do:**

      - **No rule writes.** `flags:targeting:write` is still catalogued and unreachable; creating or editing
        a targeting rule is a SQL insert today. The evaluator reads rules correctly and the operator surface
        shows a rule *count* so it is visible that targeting is in play, but the write path is not built —
        so this is not yet a complete self-service flag system.
      - **No client.** Nothing in `apps/admin` calls any of it, so per brief §69 there is no screen
        implying otherwise.
      - **No stale-flag job.** `GET /admin/flags/stale` works and reports release flags fully rolled out
        more than 60 days ago; nothing runs it on a schedule, so brief §54's weekly report is an endpoint
        somebody has to call.
      - **`featureflags_config` is untouched.** Runtime configuration with the `min_value`/`max_value`
        safety bounds is the separate open item below, and the table's whole point is that a rate limit
        cannot be raised beyond 10× its baseline — which needs the bounds enforced, not just read.

- [x] Runtime configuration with safety bounds on rate-limit changes. Done (2026-09-28): V1036,
      `featureflags/domain/RuntimeConfigService` + `RuntimeConfigStore` (typed definitions with hard bounds; out of
      bounds is `400 OUT_OF_BOUNDS`; `ratelimit.*` needs `config:ratelimit:write` as well)
- [x] `analytics` ingestion with server-side consent re-verification; `DailyMetricsWorker`
- [x] Anti-spam: registration clustering, duplicate-content SimHash, link reputation, follow-churn brake, trust levels.
      Done (2026-09-28): `identity/domain/SignupClusterDetector`; SimHash duplicates reported as `DUPLICATE_CONTENT`
      signals (`PostService.reportDuplicate`); `security/domain/LinkReputationService` (V1037); follow-churn in
      `socialgraph/domain/RelationshipWriteService`; trust levels in `security/domain/AccountRiskService` /
      `RiskScorer` (V1035), staff review in `security/web/SecurityReviewController`
- [x] Notification grouping and per-pair caps. Done (2026-09-28): `notifications/domain/NotificationService`
      (per-pair budget via `PairBudgetStore`, then write-time grouping via `NotificationGroupStore`)
- [x] **Four notification categories the schema permitted and nothing produced.** `EVENT_INVITE`,
      `EVENT_REMINDER`, `PAGE_ACTIVITY` and `CREATOR_UPDATE` were in
      `notifications_notification_category_valid` from `V1006` and absent from the enum, deliberately — adding a
      value before something raises it creates an enum a client can switch on for notifications that can never
      arrive. `events` and `pages` now raise them, so they are present.

      Three shaping decisions:

      **`EVENT_REMINDER` covers "starting soon", "moved" and "cancelled".** One category rather than three, because
      splitting them would let somebody mute "it was cancelled" while keeping "it starts in an hour", which is the
      wrong way round. Groupable on the event, so a reschedule followed by a reminder is one row.

      **`EVENT_INVITE` and `COMMUNITY_INVITE` are not groupable**, and that is not an oversight: an invitation is a
      decision the recipient has to make, and collapsing several behind a count hides the individual things they are
      being asked to attend. The anti-nag protection is structural instead — `events_invite` is unique on
      `(event, invitee)`, so one event can produce at most one invitation per person.

      **`NotificationService.Notify.system(…)` was added** for the two cases where no account caused the
      notification: an event reminder, which a clock raised, and a verification decision, where naming the reviewing
      staff account would put an individual's identity in front of somebody unhappy with the outcome. A null actor is
      what makes it work rather than a special case — the self-check is `actorId != null && actorId.equals(recipientId)`,
      so a system notification addressed to the person it concerns is not mistaken for somebody notifying themselves.
      That is load-bearing for event reminders, whose recipient *is* the subject.

- [x] **A fourth caller of `VisibilityEvaluator`, refused — and the fix is the reusable part.**
      `StoryVisibility` originally imported the evaluator directly, and
      `ModuleBoundaryArchTest.onlyKnownCallersReachTheEvaluator` failed. Correctly: that list is pinned at three
      because whoever holds that import decides what a viewer may see.

      The fix was **not** an entry on the list. The only reason the evaluator was needed there was the **label**
      stage: `PrivacyDecisionService.canViewContent` did not take a `ContentLabel`, so going through the port would
      have silently dropped safety-label enforcement and left a moderated story readable. So the port gained an
      overload taking a `ContentLabel` and a `customMember` flag, and the story adapter went back to being an
      adapter.

      That overload is now the supported way for a new content type to get label enforcement without becoming a
      fifth place that decides visibility, and it is the reason `EventGate` has label enforcement available to it
      too. Worth recording because the arch test found a real design gap rather than a naming violation — the
      evaluator-caller list was pinned and the port was missing the capability that made staying off it possible.

- [x] Email notification templates (branded from `platform.branding`, never hardcoded). Done (2026-09-28):
      `backend/platform/src/main/resources/mail/*.txt` (en + hi) rendered to text and escaped HTML by
      `platform/outbound/MailRenderer`, with `productName`/`supportEmail`/`webBaseUrl` from
      `NexoraProperties.Branding` in `NotificationDeliveryService`, `AuthMailer` and `DataExportReadyMailer`
- [ ] SSR/SEO: metadata, OpenGraph, JSON-LD, canonical URLs, sitemap shards, `robots.txt` — all privacy-gated
      Remaining (2026-09-28): everything but sitemap shards is built (`apps/web/src/lib/seo.ts`, `app/JsonLd.tsx`,
      `app/sitemap.ts`, `app/robots.ts`, indexability-gated), and the sitemap is one bounded file rather than a
      date-sharded sitemap index.
- [ ] Web performance budgets in CI (LCP, CLS, INP, bundle size)
      Remaining (2026-09-28): bundle size is enforced (`web-budgets` job, `scripts/check-web-budgets.mjs` +
      `web-budgets.json`), but nothing in CI measures LCP, CLS or INP.
- [ ] Mobile performance: frame-budget integration test on a low-end profile, APK size budget
      Remaining (2026-09-28): the frame-budget test exists (`apps/mobile/integration_test/feed_scroll_perf_test.dart`,
      run by hand with `flutter drive --profile`), but CI does not run it on a device profile and there is no APK
      size budget.
- [x] Data-saver mode. Done (2026-09-28): web `app/(app)/settings/data-saver` (honoured by media and
      `StoryViewer`), mobile data-saver setting (`app_*.arb` keys and the media widgets)
- [x] Read replica routing with read-your-writes pinning. Done (2026-09-28):
      `backend/platform/.../persistence/routing/` (`DatabaseRouting`, `ReadRoutingPolicy`, `PrimaryPinStore`,
      `ReplicaHealthMonitor`). Before a replica is enabled, `PrincipalLoader` must read on the primary (see
      "Still not done").
- [ ] Load-test stages S1 and S2, results committed — need a deployed staging topology; only a local
      smoke-harness run exists (`docs/operations/load-results/2026-09-27-local-smoke.md`)
- [x] Google OAuth, Apple Sign In, passkeys
- [x] **Communities with full moderation tooling.** Built as the `communities` module on the `V1009` schema:
      three visibilities, container-scoped roles, join requests with an oldest-first approval queue,
      invitations, bans (time-boxed or indefinite), rules, announcements, a per-community moderation log,
      discovery, search, ownership transfer, account-erasure participation, five domain events and two
      notification categories, plus posting into a community with an optional approval queue. 35 routes plus
      5 on `posts`; `scripts/smoke-communities.sh` is 200 assertions.

      Three things it deliberately does **not** do, each stated here so nothing reads as more complete than
      it is:

      - **No posts.** See the item below. A community today holds announcements and a roster.
      - **No escalation to platform T&S.** A community moderator cannot raise a case, and
        `communities_moderation_log` is explicitly not an audit trail — it has no hash chain and is writable
        by the community, so it must never be cited as evidence in a platform enforcement decision. Staff
        quarantine is supported by the schema (`quarantined_at`, `quarantine_case_id`) and there is no
        endpoint that sets it.
      - ~~**No client.**~~ There is one now — see the item below.

- [x] **A web client for `communities`.** Seven routes in `apps/web`: `/communities` (discovery, search and
      "your communities"), `/communities/new`, `/communities/invites`, `/c/[slug]`, `/c/[slug]/members`,
      `/c/[slug]/moderation` and `/c/[slug]/manage`. Plus a Communities nav entry and 9 Playwright tests run in
      two viewports.

      The three-way visibility rule is asserted **from a browser**, which is the point of testing it again at
      all: it is a property a UI can contradict one case at a time while every API assertion stays green.

      - `PRIVATE` is asserted by comparing the rendered page against a slug that was never registered and
        requiring the two to be **identical**. That is stronger than asserting a 404, because it also catches a
        page that 404s with a distinguishable message — and it asserts the name and description appear nowhere in
        the body.
      - `RESTRICTED` is asserted in both directions: name, description and rules present; roster preview absent;
        and `/c/[slug]/members` rendering "Members are visible to members" rather than failing, because a link
        can be shared or followed after somebody leaves.
      - `PUBLIC` is asserted to show the roster and announcements to a non-member.

      Also covered: the join outcome coming from the server's `state` rather than from the button's label
      (`JOINED` vs `REQUESTED`), the approval queue end to end across two sessions, a plain member being refused
      both `/moderation` and `/manage` with the server's deliberate 403-not-404 distinction preserved, and rule
      numbering surviving a removal.

      `CommunityView.canRead` decides whether the contents are fetched at all, rather than issuing the request
      and interpreting a 403. That avoids a guaranteed-failing request on every restricted community and keeps
      the authorization decision on the server where `adr/0007` puts it.

      **Deliberately not built, and the distinction matters:**

      - _Decisions._ No ban-duration picker (the API takes `expiresAt`; sending indefinite matches the server's
        own reasoning for not defaulting to a duration). No pin-date control on announcements (the server does
        not filter expired pins, so the control's only effect would be a line of text elsewhere — it would
        misrepresent itself). No reorder for rules (the API exposes no way to change `sortOrder`).
      - _Delivered rule editing._ The owner manage page now uses the native scoped `PATCH /rules/{id}` with an exact 200 receipt,
        current actor and current rule-list readback, confirmed-only projection, stable surviving `sortOrder` values, and
        read-only review on lost or mismatched receipts. The native create 201 and remove 204 routes have the same receipt
        discipline. The rule read distinguishes an unavailable list from an empty one. Local focused rule coverage passed
        26/26, full web typecheck, lint, formatter and endpoint inventory passed, and the added browser journey was discovered;
        hosted browser execution of this exact revision has not yet been confirmed. Historical sort-number reuse after deleting
        the highest existing rule remains a backend concern; no claim of lifetime monotonic allocation is made here.
      - _Gaps._ Inviting somebody to a
        community (the endpoint is wired in the action layer and no UI calls it, so `memberInviteEnabled` is a
        setting with no surface). Naming the community on the "requests you have sent" list —
        `JoinRequestView` carries a `communityId` and no name or slug, so that row cannot say which community it
        is for without a new field on the endpoint.

- [x] **Community posts.** What turns a community from a container into a place. `V1021__community_posts.sql`
      writes `posts_post.community_id`, adds the `PENDING_APPROVAL` state, and keeps
      `communities_community.post_count` current, so `CommunityView.postCount` is a real number.

      **No new `Audience` value, and that is the load-bearing decision.** The obvious move is
      `Audience.COMMUNITY`, and it is wrong: an audience *replaces* the tier check, so a `PUBLIC` post inside a
      `RESTRICTED` community would come out world-readable. Container membership and audience are independent
      questions and both have to be answered. So `VisibilityEvaluator.evaluateContent` gained a fourth
      **container stage** that runs alongside the audience stage rather than instead of it, carrying a
      `CommunityGate` (`NOT_APPLICABLE` / `READABLE` / `WITHHELD`) supplied by the caller for the same reason
      `ContentLabel` is: resolving it needs a repository in another module and the evaluator holds none. The
      closed six-value set in `CANONICAL_DECISIONS.md` §6 is untouched and `posts_post_audience_valid` did not
      change.

      Three states rather than a nullable `Boolean`: in a ten-argument signature `false` is ambiguous between
      "no container" (which would make everything invisible) and "withheld" (which would make everything
      world-readable), and those are the two worst possible failure directions.

      A held post is `PENDING_APPROVAL` rather than `PUBLISHED` with a flag, because every read path already
      treats `PUBLISHED` as the visible state and a flag would need four of them to learn a second column.
      Held posts raise **no** `PostCreated` — approval raises it, carrying the original `createdAt` — otherwise
      fan-out, indexing and notifications all fire before a moderator has looked at it. Rejection is a soft
      delete rather than a `REJECTED` state, since nothing would ever read the row again.

      Fan-out goes to members and to nobody else (`Source.COMMUNITY`, which
      `FeedRelationshipPurgeHandler` already cleans up on leave). Not also to the author's followers: that
      makes every community post a broadcast and leaks a private community's activity into unrelated feeds.

      **Deliberately excluded from global search.** `SearchIndexer` returns early and removes any existing
      document, because `SearchService.gatePosts` cannot supply a container gate without giving `search` a
      dependency on `communities`, and the no-container overload defaults to `NOT_APPLICABLE` — an indexed
      community post would be gated on audience alone and a `PUBLIC` post in a private community would be
      world-searchable. Under-inclusive rather than leaking, matching the existing `customMember=false`
      precedent. In-community search is the follow-up, not a global index entry.

      The dependency direction is `posts → communities`, one-way and verified: `communities` imports nothing
      from `posts`. The post counter is maintained through `CommunityAccess.adjustPostCount` rather than a
      `PostCreated` consumer inside `communities`, which would have needed
      `import com.nexora.posts.api.PostCreated` for its `TYPE` constant and closed the cycle.

- [x] Search: people, posts, hashtags, autocomplete, recent searches. Pages and events have their own search now
      (both modules carry a generated `search_vector` and query it directly, the same split `communities` uses);
      they are deliberately **not** in the shared `search_document` index.
- [x] **Trending, computed for the first time.** `search_trending.velocity` has had a producer-less column and a
      comment reading "rate of change, not raw volume" since `V1010`. It now has `TrendingWorker`.

      **The interesting part is where the data does not come from.** Both search tables were rejected as a source:
      `search_query_log` stores the query **hashed** and carries no actor column at all — by design, so it can
      answer "which searches return nothing" without being readable — so it can produce neither a readable term nor
      a distinct-searcher count. And `search_recent_query` does hold readable text, per account, which would mean
      aggregating everybody's private search history to build a public list. That contradicts the rule recorded on
      `users:search-history:read:own` that no role reads a search history.

      So the source is **hashtag usage in public posts**, through a new `posts.api.HashtagInsights` port. Content
      people published deliberately, already world-readable, and what a trending list is actually about.

      Two bounds are the anti-manipulation controls, and both are in the SQL rather than in the caller:
      `COUNT(DISTINCT p.author_id)` so one account posting a tag two hundred times contributes one, and
      `p.community_id IS NULL` so a private community's activity cannot reach a global list even when the post's own
      audience says `PUBLIC` — the same container-composition rule the visibility evaluator enforces, applied where
      there is no viewer to evaluate it for. Plus `h.blocked = false`, joined rather than filtered afterwards so a
      blocked tag cannot occupy a candidate slot and then be dropped, silently shortening the list.

      A term must have ≥25 distinct authors in the recent window to be eligible at all, and a flat or falling
      velocity is excluded rather than published with a negative score — "trending" means rising, and including
      stable tags would make it a popularity list wearing the wrong label.

      _Not built:_ per-country trending. `search_trending.scope = 'COUNTRY'` is still unwritten, and
      `TrendingRepository.findForCountry` deliberately does **not** fall back to the global list, so the surface can
      say "not available for your region yet" rather than showing global trends under a country heading. Doing it
      properly needs a country on each post, which the schema does not carry — and inferring one from the author's
      region would make a trending list a statement about where its participants live.

- [x] **Community search and discovery.** Served by `communities` rather than by the `search` module, and
      that is a deliberate split worth knowing about: `communities_community` carries its own generated
      `search_vector`, so PostgreSQL maintains the index and a renamed community is findable under its new
      name on the next query with no re-index path to forget. `PRIVATE` is excluded at index time by
      `communities_community_search_idx`, and everything else — quarantine, bans, the viewer's blocks — is
      applied by the gate afterwards, which is the same "index is a candidate set" ordering the `search`
      module uses. Consumes the shared `SEARCH` read budget, so it is not a cheaper way to enumerate.
- [x] Bookmarks, reposts, quotes, polls, link previews. Done (2026-09-28): `posts/web/BookmarkController` +
      web `app/(app)/saved`; repost/quote on `posts/web/PostController`; `posts/web/PollController`
      (`PUT`/`DELETE /posts/{postId}/polls/{pollId}/vote`, `apps/web/e2e/polls.spec.ts`); link previews by
      `posts/domain/LinkPreviewWorker` (V1039, refresh in V1044)
- [x] Group conversations, typing, presence, read receipts, attachments — all built, see "Phase 3" below.
      Attachments are single-asset per message and reuse the `media` pipeline's signed-upload path
- [x] Invite flows (cold-start mitigation). Done (2026-09-28): `V1041__socialgraph_invites.sql`,
      `socialgraph/domain/InviteLinkService`, `InviteAccepted` notification (V1042); web `app/(auth)/join/[token]`
      (`e2e/invites.spec.ts`), mobile `features/auth/join_screen.dart` and `settings/invites_screen.dart`
- [x] `CounterReconciliationWorker` reporting drift rather than silently fixing it. Done (2026-09-28):
      `reactions/domain/ReactionCounterReconciliationWorker` reports drift (logged at error, per target) and
      deliberately does not repair; the graph counters are still computed live, so they have no drift to report

---

# P2

- [x] **Stories** (photo/video/text, stickers, viewers, archive). 8 routes on the `V1010` schema — no migration
      needed, which is true of all five modules in this batch: the tables have been there since `V1009`/`V1010` and
      what was missing was Java.

      Three decisions worth recording:

      **Expiry is stored absolute at creation, never derived.** The obvious alternative — compare `created_at`
      against the *current* configured duration on every read — is wrong in a way that only appears after somebody
      changes the setting: shortening it retroactively expires stories people are mid-way through watching, and
      lengthening it resurrects stories that had already gone. Both are the same bug, which is that a story's
      lifetime is a promise made when it was posted.

      **Four audiences, not six.** `stories_story_audience_valid` permits `PUBLIC`, `FOLLOWERS`, `FRIENDS` and
      `CLOSE_FRIENDS`. `PRIVATE` is a story nobody can see, which is a note to self; `CUSTOM` needs a per-item
      member list that the tray's grouped read cannot batch without a join per author. Both are valid for a *post*,
      so a client will try them — they are refused in the factory with a field error rather than by the check
      constraint with a 500, and a test asserts the permitted set is exactly four so a seventh `Audience` value
      cannot become story-eligible by being added.

      **The tray returns rows, not frames.** Grouped by author server-side, ordered own-first then unwatched then
      recent. A flat list would mint a signed media URL for every frame the viewer will mostly never open, on the
      first screen of the product.

      _Not built:_ story polls beyond a stored sticker payload (the sticker is real and the vote is not), music
      (the `MUSIC_PLACEHOLDER` kind renders as a label and is named that way in the schema so no client wires it to
      a player), and replies (a story reply is a DM, and routing one needs a `messaging` write port that does not
      exist).

- [x] **Short video** (immersive feed, watch telemetry). 6 routes, and the module that reimplements the least.

      **Every short video is also a post**, which `V1010`'s own schema comment asks for. So there is a new
      `posts.api.PostComposition` port with exactly two methods — publish a companion, delete a companion — and
      `shortvideo` calls it rather than duplicating the composer. The consequence is that reactions, comments,
      bookmarks, reposts and reporting all work through the existing post routes, and `ShortVideoView.postId` is
      what the client uses for them. `ShortVideoVisibility` is one call to `PostAccess.resolveForActor`; there is
      deliberately no fourth visibility evaluator.

      `PostComposition` is narrow on purpose: there is no `publish(CreatePostCommand)`, because a general write
      port would let any module publish anything as anybody, putting the audience decision, the rate limit and the
      community gate behind an interface whose callers are invisible from `posts`.

      **The feed is strictly chronological and the endpoint says so.** Ranking it needs watch telemetry, which this
      module has only just started collecting. A pseudo-personalised ordering today would be a claim the data does
      not support.

      Telemetry is nine event types, batched, with counted events (`START`, `COMPLETE`, `REPLAY`) deduplicated per
      `(item, viewer, event)` inside ten minutes — because the counters are increments rather than recomputable
      totals, so a client retry would inflate them. The author's own watches are recorded and do **not** advance
      the public counters.

      _Not built:_ upload trimming (client-side), and there is no transcoder — see the HLS item below, which is why
      `POST /media/tickets` still returns `501` for every video type and a short video today can only carry an
      already-encoded asset.

- [x] Video posts with an HLS ladder — still blocked on a transcoder. This is now the single largest gap in the
      media pipeline, because two surfaces want it: video stories and short video both accept a `media_asset_id`
      whose only supported types are images.
      Done (2026-09-28): `media/domain/VideoProcessingWorker` (ffmpeg ladder + poster), `media/domain/HlsService`
      (signed playlists, WebVTT `SUBTITLES` from V1045), hls.js player on web; `apps/web/e2e/video.spec.ts`. The
      deployed image still needs ffmpeg — without it `/meta/config` reports `videoUpload=false`.
- [x] **Pages.** 23 routes: create, discover, search, read by id and slug, update, publication state, ownership
      transfer, delete, follow/unfollow, roster, role assign/remove, insights, reconcile, verification request and
      history, plus a staff-only controller for the decision and revocation.

      **Three roles, and the third is why the role model is worth having.** `ANALYST` can read insights and cannot
      publish. "Let the agency see the numbers" is the most common reason a brand hands over an account, and a
      model with only admin-and-editor forces exactly that — a contractor with publish rights they never needed is
      how a brand account gets compromised.

      **A draft page answers `404`, not `403`.** Whether a page exists is private until it is published; a `403`
      would confirm that somebody has registered that slug, which is what a competitor watching for a launch would
      use it for. Once published, refusals switch to `403`, because the page is plainly visible and hiding it would
      make a client retry.

      **The last admin cannot be removed or demoted**, and an admin cannot change their own role. A page with
      editors and no admin cannot change its own roles, cannot be deleted and cannot request verification — it is
      permanently stuck, and refusing the action is far cheaper than the recovery path.

      _Publishing **as** a page now works_ (`V1022`, `PostEntity.publishAsPage`, 82 assertions in
      `scripts/smoke-page-posts.sh`). `PageAccess.canPublishAs` became `publishAs` returning an enum, because a
      boolean could not carry the three refusals `pages` owes the caller — 404 for a page the caller cannot see,
      403 for one they can see but hold no publish role on, and a field-shaped 400 naming the state for a page they
      could publish from that is not itself published. Post-performance insights follow from it and are served by
      `creators` (`GET /api/v1/creators/me/dashboard`).

      _Still not built:_ audience demographics, deliberately, because they need a lawful basis this product has not
      established and the platform stores no such attributes to aggregate. And resharing **as** a page — a reshare
      is always by the account, stated at the `PostCreated` call site in `shareOrQuote` rather than half-built.

      Follower insights report **gross** additions only: unfollowing deletes the row, so churn leaves no trace the
      schema can count. `PageInsights.netGrowthOnly` carries that on the wire so a client labels the chart honestly
      rather than hardcoding the caveat, and measuring churn needs an append-only follow-event log.

- [x] **Events.** 14 routes: discover, mine, invitations, one event, community events, create, update, cancel,
      RSVP, host-only roster, invite, add/remove co-host.

      **Six visibilities, and two of them are not audiences.** `COMMUNITY` is a container question and `PRIVATE` is
      a per-item invite list. Both **compose** with the audience stage rather than replacing it, for exactly the
      reason there is no `Audience.COMMUNITY` for posts: as an audience, `COMMUNITY` would *replace* the tier check,
      so a public-audience event inside a private community would come out world-readable. `EventVisibility.
      toAudience()` maps `COMMUNITY → PUBLIC` deliberately, because the container is what narrows it — and a test
      asserts that, because it reads like a bug.

      **Coordinates are rounded to three decimal places (~110 m) in the entity, not the controller**, so no future
      caller can bypass it. An event is the one object in the product where a precise coordinate is both natural to
      send and a genuine safety problem, because "where I will be at 8pm on Friday" is the most sensitive thing a
      social product can publish about somebody. `HALF_EVEN` rather than `HALF_UP`, so repeated writes do not drift
      and there is no directional bias — which also means an edit that does not move the venue reports no change
      and notifies nobody.

      **The join link is withheld from everybody who has not said they are going.** A public online event that
      ships its link in its own payload is an event anybody can crash, and that is the most common failure of
      online-event features — the link gets treated as metadata when it is in fact the door.

      **`NOT_GOING` is stored rather than deleting the row**, which costs a row and buys two things: a host can tell
      "twenty people have not answered" from "twenty said no", and the reminder scheduler can tell a decline from an
      unanswered invitation. Without it, it would keep nudging somebody who has already said no.

      Reminders store `due_at` rather than deriving it, so a pass is an index scan over a partial index. The cost is
      that a reschedule has to rewrite them — done in the same transaction, and `rescheduleFor` clears `sent_at`, so
      somebody reminded about the old date is reminded about the new one.

      _Not built:_ event discussions (a post into an event has no container gate), and the erasure participant
      cancels a departed host's upcoming events **without** publishing `EventCancelled`, because an erasure
      participant must be idempotent and a re-run would notify every attendee twice. Attendees learn from the
      event's own state.

- [x] **Creator profiles, Creator Studio.** `creators` is now built and is the only module in the graph that owns
      **no tables at all**: it is a read-only composition over `PageAccess` and `PagePerformance`, because the
      question it answers is about a _person_ and the answer spans two modules. Two routes, both `/me`-scoped with
      no id in a path to substitute — `GET /creators/me/dashboard` and `GET /creators/me/pages/{pageId}`.

      This closed a permission that was granted and checked by nothing: `analytics:creator-insights:read:own` is
      granted to CREATOR and BUSINESS at `RolePermissions.java:202` and, until now, no endpoint consulted it — so a
      role that claimed to unlock creator insights unlocked nothing. Added to `ModuleBoundaryArchTest`'s module list
      and dependency table at the same time, which is what makes its two-module dependency set constrained.

      `engagementRate` is **absent** rather than zero when there were no impressions. Zero reads as "nobody
      engaged" when the truth is "nobody saw it", and the two call for opposite responses from whoever is reading.

- [x] Personalised ranking behind a flag with counter-metric gating. Done (2026-09-28):
      `V1046__feed_personalisation_experiment.sql`, `feed/domain/RankingVariant`, `FeedExperimentRecorder`, and
      `feed/domain/PersonalisationGuardrailWorker`, which turns the flag off through `featureflags.api.FlagAutomation`
      when TREATMENT's negative feedback regresses against CONTROL
- [x] **People / community / creator / short-video recommendations.** 7 routes and a five-stage pipeline:
      generate → filter → rank → diversify → record.

      **Stage 2 is the one that must not be skippable.** The privacy gate is re-applied at **read** time against
      the live graph, not only at generation time. A candidate set is cached for up to a day and served many times,
      so somebody who blocked an account after generation is still in the cache — and a recommendation is the one
      surface where a stale allow is *proactive*: it introduces, unprompted, somebody the viewer specifically got
      away from. Blocks are excluded at generation time as well, in one batch call rather than per candidate,
      which is what makes doing it twice affordable.

      **Dismissal suppresses future sets, not just the current card.** `ImpressionRepository.findDismissed` is read
      by the generator, and `RecommendationReaper` deliberately never reaps a `DISMISSED` row. Without both, the
      same suggestion returns on the next cache refresh — which is the single most common complaint about
      recommendation surfaces, and would be caused here rather than by the recommender.

      **`GET /recommendations/quality` reports accept *and* dismiss rates**, always, per brief §47. A recommender
      whose accept rate rises while its dismiss rate rises faster is getting worse, and that is invisible if only
      one number is published.

      **No contact-book matching and no location.** Both would work and both are how a "people you may know"
      feature becomes a privacy incident: a suggestion derived from an uploaded address book is indistinguishable
      from any other suggestion, which makes the consented contact-discovery flow decorative. Named here so it is
      a decision rather than an omission.

      _Not built:_ the `POSTS` domain has no generator and returns an empty list; `TOPICS` returns `501` rather
      than an empty list, so a client is told to use the interest catalogue instead of concluding there are no
      topics. There is **no model** — every score is a weighted sum of graph facts, and
      `recommendations_feature` is deliberately never written, because a feature store nothing reads is a table
      that looks like machine learning and is not.

- [x] Transparency report generation. Done (2026-09-28): `V1043__moderation_transparency_report.sql`,
      `moderation/domain/TransparencyReportService`, `moderation/web/TransparencyReportController`; public
      `apps/web/src/app/transparency`, staff screen in `apps/admin` (`e2e/transparency.spec.ts`)
- [x] Voice notes. Done (2026-09-28): `messaging/domain/MessageAttachments` (one `AUDIO` asset, alone, per
      message), `MessageService`, `MessageView`
- [x] Scheduled posts. Done (2026-09-28): `posts/domain/ScheduledPostPublisher`, `PostSchedulingProperties`,
      `scheduledFor` on `POST /posts` and the scheduled list in `posts/web/PostController`; web `app/(app)/scheduled`
- [ ] Kafka, OpenSearch, module extraction (`media` first), Kubernetes — **each on a documented trigger only**
- [ ] Load-test stage S3 — needs a deployed staging topology, like S1/S2

---

# Blocked

- [ ] Push notifications — needs FCM and APNs credentials. Code is done (`platform/outbound/FcmPushSender`, `ApnsPushSender`, verified against `scripts/dev/mock-push-provider.py`); `NEXORA_PUSH_PROVIDER=auto` sends nothing until credentials are set, and the UI does not pretend push works
- [ ] Google OAuth / Apple Sign In in production — code is done; needs the client credentials and the callback URLs registered. Buttons are **hidden** until configured, and the endpoints return `501 NOT_IMPLEMENTED`
- [ ] SMS in production — code is done; needs Twilio or SNS credentials (and India DLT registration). `NEXORA_SMS_PROVIDER=log` locally
- [ ] Malware scanning in production — `ClamdMalwareScanner` is done and verified against real clamd (EICAR rejected, verdicts recorded, `smoke-media.sh`); needs a clamd deployment. `noop` locally, refused in staging/production, and an unreachable scanner holds uploads rather than promoting them
- [ ] Under-18 accounts in India / EU / UK — blocked on `docs/security/PRIVACY_MODEL.md#legal-review` item 6 (age assurance and verifiable parental consent)
- [ ] Public launch in EU/UK — blocked on legal review items 1, 3, 4, 5, 8, 11, 16
- [ ] Any capacity claim — blocked on load-test stages S1–S3 having committed results (only a local smoke-harness run exists: `docs/operations/load-results/2026-09-27-local-smoke.md`)

---

# Quarantined tests

None. A quarantined test needs a ticket, an owner and a 7-day deadline listed here
(`docs/testing/TEST_STRATEGY.md` §14 rule 2).

---

# Completed

- [x] Phase 0: PRD, personas, user flows, feature matrix, information architecture, screen inventory
- [x] Phase 0: system architecture, module boundaries, scaling strategy, event catalogue
- [x] Phase 0: database ERD, API specification
- [x] Phase 0: threat model, RBAC matrix, privacy model, moderation system
- [x] Phase 0: observability, disaster recovery, deployment, runbooks
- [x] Phase 0: analytics event schema, test strategy, roadmap
- [x] Phase 0: 12 architecture decision records
- [x] Monorepo skeleton, `.gitignore`, workspace config, `.env.example` contract

---

## Session update — Creator Studio and the Flutter mobile app

Two of the four apps were empty directories (`apps/creator-studio`, `apps/mobile`). Both now exist,
are wired to the real API, and pass their toolchains. This section records exactly what runs.

### `apps/creator-studio` — built and verified

A third Next.js 15.1.6 client on port 3300, sharing `@nexora/design-tokens` and the BFF/httpOnly
session model of the other two apps. Session cookies are `nxcr_at` / `nxcr_rt`; the platform header is
`X-Nexora-Platform: creator`.

- **`pnpm --filter @nexora/creator-studio typecheck`** — clean.
- **`pnpm --filter @nexora/creator-studio build`** — succeeds, 10 routes.
- **`pnpm --filter @nexora/creator-studio lint`** — exit 0, no warnings.

Screens, each backed by a real endpoint (no placeholders): two-step sign-in; Overview (profile +
engagement computed from `/posts/mine` + pages summary); Content (compose `POST /posts`, `/posts/mine`
and `/posts/mine/pending`, delete, per-post reaction mix from `/reactions/POST/{id}`); Pages (`/pages/mine`,
create, edit, publish/unpublish, role roster, verification, follower-growth insights); Audience.

What it deliberately does **not** claim: audience demographics and post reach (the API does not compute
them), media in the composer, and page role assignment (needs handle search, which is in the main app).

### `apps/mobile` — the client build

Grew from 9 screens and 13 wired endpoints to roughly 40 screens covering every product area the API
serves. Verified this pass:

- **`flutter analyze`** — **No issues found**, with zero infos. CI runs it with `--fatal-infos`, so a
  widget deprecation from a Flutter upgrade is a red build rather than a slow accumulation.
- **`flutter test`** — **74 tests pass** (was 4).
- **`flutter gen-l10n`** — generates `en` and `hi` from ARB.

**Two defects fixed, and the first mattered.** `bootstrap()` treated _any_ failure of `GET /users/me` as a
dead session and cleared the tokens — so **launching without connectivity signed the user out**, and
because the credentials were gone, reconnecting did not bring the session back. The API client had drawn
the network-vs-revoked distinction correctly all along; the startup path had not. There is now an
`AuthStatus.unreachable`, a cached last-known profile, and `retryValidation()`; seven tests pin the three
outcomes apart. Second: `PostCard`'s comment button took a callback **no caller ever passed** and its share
button had no `onTap` at all, so both were inert on every surface in the app — brief §69. They now open the
post detail and a real share sheet, alongside an overflow menu (save, copy link, audience, delete, not
interested, hide, mute, block, report).

**A third defect was found by a test I wrote rather than by inspection**: `subscribe()` before the socket's
`READY` frame queued a `SUB` _and_ replayed it from the desired set, sending each subscription twice. The
gateway treats a duplicate `SUB` as idempotent, so nothing looked wrong — but it doubled the frame cost of
opening a screen, and the frame budget is enforced by closing the socket with 4429.

What the tests cover is chosen rather than uniform: the single-flight refresh under three concurrent 401s,
the offline-launch branch, realtime resubscribe-after-reconnect and no-reconnect-after-4401, the outbox
reusing one idempotency key across a retry, and a set of model assertions about **absence** — a hidden
follower count is `null` and renders as "—" rather than `0`, an unresolved mention stays plain text rather
than becoming a link to an account the reader cannot see, and a withheld event joining link is absent
rather than empty.

Deliberate non-adoptions, each because the thing it would replace already works: Riverpod (one piece of
global state), Dio (the refresh logic is tested), Drift (the cache belongs in the secure store, since it
holds other people's content).

Honestly-marked gaps in the UI, each stated on the screen rather than hidden: video upload and reel
capture (the server has no transcoder), push notifications (no provider or device-token endpoint exists),
passkey enrolment (needs a platform authenticator binding), the appeal form, avatar images (there is still
no avatar rendition endpoint, so avatars render initials — the same reason the web client does), and page
post timelines (`posts_post.author_page_id` is in the schema and nothing writes it).

### Configuration the deployment must supply

Neither app needs a secret to build or run locally against the default `http://localhost:8080`. For a
non-local backend:

- Creator Studio: `NEXORA_API_URL` (and `NEXORA_CREATOR_COOKIE_SECURE=false` only for local plain HTTP).
- Mobile: `--dart-define=NEXORA_API_URL=…`. On the Android emulator use `http://10.0.2.2:8080` to reach
  a backend on the host; `localhost` there is the emulator itself.

### Still open (unchanged by this session)

Web screens the public app does not yet cover — onboarding, stories, the short-video surface, a pages
UI, and saved/bookmarks — remain as noted elsewhere in this file. The backend for them exists; the
web client does not render them yet.

---

## Session update — web screens for the modules that had none

Five backend modules had endpoints and no web client: bookmarks, pages, short video, stories, and the
onboarding path. `apps/web` went from 34 routes to 47, each new screen wired to a real endpoint. The
app typechecks, lints and builds clean.

- **`pnpm --filter @nexora/web typecheck`** — clean.
- **`pnpm --filter @nexora/web lint`** — clean (also fixed one pre-existing stray `await` in
  `e2e/discover.spec.ts` that had nothing to do with this work — `clearRateLimits` is `void` and every
  other call site already omits the `await`).
- **`pnpm --filter @nexora/web build`** — succeeds, 47 routes.

What landed, and the honest edges:

- **Saved** (`/saved`): the caller's private bookmarks with a collection filter, re-gated on read, plus
  a Save/Unsave control on the post detail page. A bookmark is private, so it appears nowhere else.
- **Pages** (`/pages`, `/pages/[pageId]`, `/pages/new`): discover and search published pages, a public
  page profile with optimistic follow, and creation. A page's own posts are not a surface yet — the
  backend does not write `author_page_id` — so the detail page says so rather than rendering an empty
  timeline. Management stays in Creator Studio.
- **Reels** (`/reels`): the short-video feed, newest first (honestly not personalised, as the API names
  it). No `<video>` element, because there is no media rendition endpoint in the web client yet — a
  card shows real metadata and true counts and links to the post for comments and reactions. The
  `IMPRESSION` telemetry is real, fired from an IntersectionObserver when a card actually enters view.
- **Stories** (`/stories`, `/stories/[userId]`, `/stories/new`): the tray grouped by author with an
  unwatched ring, a frame-stepping viewer that records each view, and text-story creation with a live
  preview. Image and video stories are not creatable from the web client — those need the signed-URL
  upload flow — and that is stated rather than stubbed.
- **Onboarding** (`/onboarding` → profile → people → done): a skippable multi-step flow. The profile
  step reuses the exact `updateProfile` action the settings screen uses (one write path, not a copy),
  and the people step reuses Discover's recommender and suggestion row. Every step is skippable,
  because forcing them is how a funnel loses people.

Navigation now lists Stories, Reels, Pages and Saved alongside the rest — the entries were held back
until their screens existed, which is now true. Fourteen destinations is past the point where a grouped
information-architecture pass would be better; the mobile row still contains the overflow by scrolling,
so the page is never wider than the viewport. That IA pass is the largest outstanding navigation work.

Not done this session: Playwright was not run (it needs a live backend and browsers), and the
community-posting composer is still absent even though the backend supports it.
