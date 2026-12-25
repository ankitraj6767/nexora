# Implementation audit

Historical implementation snapshot, retained to explain previously verified findings and design
decisions. Route, migration, test, phase and client counts below are not current release evidence.
Use the [master traceability matrix](MASTER_REQUIREMENTS_TRACEABILITY.md) and [dated handoff](operations/CLIENT_HANDOFF_2027-01-06.md)
for the current exact-revision checkpoint. This audit distinguishes three things that are easy to conflate:

- **Built** — code exists, runs, and has been exercised against real PostgreSQL and Redis.
- **Scaffolded** — a table, setting, permission or column exists, but no code path reaches it.
  This is the dangerous category: it looks finished from the database and is invisible to a user.
- **Not started** — nothing exists.

The three defects fixed on the last pass were all _scaffolded_ things mistaken for built ones, so
that column is not pedantry. Verification counts come from `scripts/verify-all.sh`.

## Historical headline

|                                               | Count                                                                                                                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 architecture documents                | **20 / 20 built**                                                                                                                                                                           |
| Backend modules (brief §4 lists 27)           | **26 built** — `creators` since the last revision, which was the one left. `groups` is folded into `communities` and `reports` into `moderation`, both deliberately                         |
| HTTP endpoints                                | **293** (45 anonymous), all authorization-declared, verified at startup                                                                                                                     |
| Verified assertions (`scripts/verify-all.sh`) | **1771 across 23 suites, 0 failures** — measured in one full run, not summed from standalone runs. See the breakdown below                                                                  |
| Browser tests (Playwright)                    | **62** — 51 in `apps/web` including a full WebAuthn ceremony against a Chrome virtual authenticator and 7 for events, 11 in `apps/admin`. Every web spec runs at desktop and Pixel-7 widths |
| Flyway migrations                             | **21**, 0 cross-module foreign keys. The five new modules needed **no migration** — `V1009`/`V1010` had their schema                                                                        |
| Client applications                           | **4 of 4** — `apps/web` 46 routes, `apps/admin` staff console, `apps/creator-studio` 9 routes, `apps/mobile` ~40 Flutter screens. This row said "2 of 4 … `mobile`, `creator-studio` empty" |
| Shared packages                               | **5 of 5** — all populated and typechecking                                                                                                                                                 |
| CI/CD                                         | **built** — build, warnings, shell parse, route drift, JUnit, end-to-end suites, Playwright, **OSV dependency scan and CodeQL**                                                             |
| JUnit test suite                              | **built** — **1116 tests, 0 failures** (platform 368, api 748). The 15 new ones cover `IdempotencyInterceptor`                                                                              |
| Mobile test suite                             | **built** — **74 tests, 0 failures**; `flutter analyze` clean with zero infos. Was 4 tests                                                                                                  |
| `Idempotency-Key`                             | **built** — was the scaffolded-and-unreachable case again. Filter + interceptor; `scripts/smoke-idempotency.sh` **19 assertions** against the live API                                      |
| OpenAPI contract                              | **247 paths, 236 schemas**, regenerated from the running API and typechecked                                                                                                                |
| Development seed data                         | **built** — `scripts/seed-dev.sh`, idempotent, drives the HTTP API rather than `INSERT`ing                                                                                                  |

**The backend is no longer ahead of the clients, and the honest headline has changed.** Every module the brief
lists now has a user interface on at least one platform. The paragraph that used to sit here said "Stories,
short video, pages and recommendations exist only as API surface — there is no interface for any of them",
plus "media upload, onboarding and MFA-at-sign-in are also API-only". All seven of those now have one:
`apps/mobile` covers stories (tray, viewer, composer), reels with watch telemetry, pages with insights,
recommendations on Discover, signed-URL media upload with alt text, a four-step onboarding flow that writes
through on every step, and MFA inline at sign-in.

What remains is **depth rather than presence**, and it is worth stating precisely because "has a client" is
the kind of claim that hides a lot:

- `apps/web` has 46 routes and Playwright coverage; `apps/mobile` has ~40 screens and 74 unit/widget tests
  but **no integration or golden tests**, so its screens are analysed and type-checked rather than driven.
- Four capabilities are genuinely absent **server-side**, and every client says so rather than hiding it:
  video upload (no transcoder — `MediaService` answers 501), push notifications (no provider, no
  device-token endpoint), publishing as a page (`posts_post.author_page_id` is in the schema and nothing
  writes it), and end-to-end encryption (transport encryption only, disclaimed in three places).
- Mobile screen copy is only partly localised. The ARB catalogues cover navigation, states, actions,
  settings and auth; much body copy is still an English literal.

Events is the first of the five new modules to get a UI, and it went first because it is the only one a default
account can use end to end: pages needs the `CREATOR` role, stories and reels need a media upload that refuses
video with a 501, and recommendations is read-only. Three routes — `/events`, `/events/new`, `/e/[eventId]` —
with RSVP, host cancellation, and 7 browser tests. The assertion worth naming is the one about the joining link:
the server withholds `onlineUrl` from anybody who has not answered `GOING`, so the UI renders it from the
server's response rather than from its own optimistic state, and the spec drives all three transitions including
withdrawing a commitment. A purely optimistic client passes every API assertion and leaks the link.

**How the 1771 was obtained.** One full `scripts/verify-all.sh` run against live PostgreSQL, Redis and MinIO,
plus `smoke-realtime.sh` run immediately after with the gateway started — `verify-all.sh` skips that suite when
the gateway is absent and, correctly, treats the skip as a failure rather than reporting green without it.

`verify-all.sh` prints a total of **1076** because it can only sum the suites that report `passed: N`; six
suites print their own `✓ N assertions passed` line instead and are shown as `ok`. The full breakdown:

| Counted by `verify-all.sh`                                                                                                                                                    | Self-reporting                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| auth 48, webauthn 79, privacy 49, posts 61, social 78, friends 128, summaries 34, feed 81, notify 84, media 69, search 74, moderation 102, messaging 101, admin 88 → **1076** | communities 200, stories 68, pages 81, events 146, discovery 91, export 54 → **640** |
| realtime 55 (run separately, gateway started by hand)                                                                                                                         |                                                                                      |

That the four new suites pass **inside** the full run and not merely standalone is the part worth stating.
These suites share one database and one principal cache, and `smoke-pages.sh` is now the third in the file that
grants a role and clears that cache — the interleaving hazard the ordering comments in `verify-all.sh` exist to
manage. The full run also surfaced two failures the standalone runs could not have: `smoke-privacy.sh` pins the
privacy catalogue size, which the new `privacy.events.who_can_invite` changed from 31 to 32, and
`smoke-notifications.sh` was asserting read-state against a notification that its own block section had already
purged (see `TODO.md`). Both are fixed.

### Built since the last revision of this document

Five modules, and the thing worth knowing about all five is that **none of them needed a migration**.
`V1009` and `V1010` wrote `stories_*`, `shortvideo_*`, `pages_*`, `events_*` and `recommendations_*` a long
time ago; what was missing was Java. So the schema each one is described against below is the schema that has
been in the database since those migrations, and the "scaffolded" row in the three-way classification at the
top of this document is what these five were.

**`stories` (§17).** 8 routes. Photo, video and text stories with a configurable duration, a grouped tray, a
viewer list, an author-only archive window and sticker overlays including mentions. Two decisions worth
reading: expiry is stored absolute at creation rather than derived from the live configuration — so
shortening the setting cannot retroactively expire a story somebody is mid-way through watching — and the
audience set is deliberately four values rather than six, because `PRIVATE` is a note to self and `CUSTOM`
needs a per-item member list the tray's grouped read cannot batch.

**`shortvideo` (§18).** 6 routes, and it is the module that reimplements the least. Every short video is
also a post, so `ShortVideoVisibility` is one call to `PostAccess.resolveForActor` and the projector uses
`PostFeedHydration` as **both** the gate and the projection source — which means reactions, comments,
bookmarks, reposts and reporting all work through the existing post routes rather than through parallel
copies. Watch telemetry is recorded at nine event types with distinct-author dedup and a retention reaper.
The immersive feed is **strictly chronological** and says so on the endpoint; ranking it needs the telemetry
this module has only just started collecting.

**`pages` (§23).** 23 routes. Three container-scoped roles, and the third — `ANALYST` — is the one that
earns its place: "let the agency see the numbers" must not require handing over the ability to post. Draft
pages answer `404` to non-role-holders rather than `403`, so an unlaunched brand is indistinguishable from an
unclaimed slug. Verification is a T&S decision on its own controller with its own permission that no product
role holds.

**`events` (§24).** 14 routes. Six visibilities, two of which are not audiences — `COMMUNITY` is a container
question and `PRIVATE` is a per-item invite list — composed rather than substituted, for the same reason
there is no `Audience.COMMUNITY` for posts. Coordinates are rounded to three decimal places (~110 m) at the
entity, because "where I will be at 8pm on Friday" is the most sensitive thing a social product can publish.
The join link is disclosed only to managers and to people whose RSVP is `GOING`.

**`recommendations` (§48).** 7 routes and a five-stage pipeline: generate, filter, rank, diversify, record.
The filter stage re-applies the privacy gate against the live graph at **read** time, not only at generation
time — a cached candidate outlives the request that produced it, and a recommendation is the one surface where
a stale allow is _proactive_. `POST /{domain}/{id}/dismiss` suppresses the candidate from future sets as well
as the current one, which is the difference between "not interested" being a control and being an animation.
There is no model: every score is a weighted sum of graph facts, `recommendations_feature` is deliberately
unwritten, and the endpoint documentation says so.

**Trending, computed for the first time (§21).** `search_trending` has had a producer-less `velocity` column
since `V1010`. It now has one, and the interesting part is where the data comes from: **not** the search
tables. `search_query_log` stores queries hashed with no actor column, and `search_recent_query` is
per-account history that `users:search-history:read:own` says no role reads — so both were rejected, and the
source is hashtag usage in public posts through a new `posts.api.HashtagInsights` port. Counted by distinct
**author**, so gaming the list costs accounts rather than effort.

**A fourth evaluator caller, refused.** `StoryVisibility` originally called `VisibilityEvaluator` directly and
`ModuleBoundaryArchTest.onlyKnownCallersReachTheEvaluator` failed. The fix was not an entry on that list: the
only reason the evaluator was needed was the label stage, so `PrivacyDecisionService.canViewContent` gained an
overload taking a `ContentLabel` and a `customMember` flag, and the story adapter went back to going through
the port. That overload is now the supported way for a new content type to get label enforcement without
becoming a fifth place that decides what a viewer may see.

**The `admin` module (§30, §57).** 15 routes: administrative account search that finds accounts in states
no product surface will return, an account detail projection, session listing and cross-account revocation,
the staff roster, the role → permission matrix, and the audit trail. Deny-by-default across every route
before any role is granted; 88 assertions in `scripts/smoke-admin.sh`.

The part worth reading is the audit-chain verification, because of how it is tested. The suite asserts the
chain is intact, then **tampers with a real row** with the append-only trigger briefly disabled — the only
way to exercise what the chain exists to detect — and asserts the break is reported, names that row and
carries an actionable reason. It also asserts that altering `justification`, which is _not_ a hashed field,
is **not** reported, so the hash's exact coverage is pinned rather than assumed. Everything it alters is
restored and the trigger re-enabled, both asserted.

**`apps/admin` (§57).** The staff console over that module: overview, moderation queues and cases, account
search and detail, the staff roster, the role matrix and the audit trail. Its 11 Playwright tests sign in
through the real two-step staff form with a TOTP code computed in the test — there is deliberately no
endpoint that hands out a valid one — and assert the per-panel authorization refusals, each naming the
permission it needs.

**The realtime gateway (§19, Phase 3).** `backend/realtime` was a one-file skeleton whose pom could not
reach the `messaging` services its own javadoc promised to reuse. It now depends on `nexora-api` and
narrows its component scan, because `@SpringBootApplication` would otherwise register every
`@RestController` in the API and quietly break the promise that it "serves `/ws` and nothing else".
`RealtimeSurfaceGuard` fails startup if any non-framework `@Controller` is present, so that promise is
enforced by the process refusing to boot rather than by a comment. 55 assertions.

**Feed correctness.** Three terms that were configured, weighted and inert are now live: engagement counts
denormalised onto the timeline row and refreshed from the existing reaction and comment events (`V1019`),
`feed_seen_marker` written by a batched `POST /feed/impressions`, and `FeedMaintenanceWorker` actually
performing the pruning that `V1006`'s own comment had claimed a non-existent class was doing.

**The JUnit suite (§51)** and **development seeds (§67)**. 317 tests over the decision logic the
end-to-end suites can only observe through a composite answer, and an idempotent seed script that drives
the HTTP API rather than `INSERT`ing. Both are described in `TODO.md`, including the three defects the
tests found — a short-UUID channel-id collision, a deny-list bypass by punctuation, and an unbounded
ranking term that made the configured weights not describe the ranking.

**WebAuthn / passkeys (§6)** is built, and it is worth separating what was added from what was
discovered, because the second was the larger problem.

_Added:_ `V1018` (`auth_webauthn_challenge`, plus the credential columns a real registration produces),
`WebauthnService`, `WebauthnController` (8 routes), and the wiring that makes `webauthn` an offered
second factor. A completed assertion opens the session with `amr = {pwd, webauthn}`.

_Discovered:_ building the ceremonies was **not sufficient** to make the three WebAuthn-gated roles
usable. `AuthorizationInterceptor.checkStaffMfa` ran before permissions on every authenticated route,
including the routes by which a factor is obtained — so an `ADMIN` with `amr = {pwd, otp}` was refused
on `/auth/webauthn/registration/options` and `/auth/webauthn/step-up/options`, the only two routes that
could ever put `webauthn` into its `amr`. There was no sequence of requests by which the policy could be
satisfied. Fixed with `@PermitStaffFactorEnrolment`, a named carve-out from that one gate on exactly the
routes that report, add or assert a factor, asserted in both directions.

That is the same shape as the three defects recorded previously — a control that reads as working and is
reachable by no code path — except one level up: here the _policy_ was unsatisfiable rather than a single
stage being inert. It is the strongest argument yet for the rule these suites follow, which is to assert
that a right is **usable** and not merely that its absence is refused.

### Two other pre-existing defects surfaced on the way

Neither was caused by the WebAuthn work; both were found because it touched adjacent machinery.

**`GET /api/v1/openapi.json` had been returning `403`.** `FrameworkOwnedHandlers` exists precisely to stop
deny-by-default being written down twice and disagreeing — and only `EndpointAuthorizationCoverage` ever
consulted it. `AuthorizationInterceptor.preHandle` never did, while a comment at that exact spot claimed
springdoc was handled there. springdoc's document endpoint is an ordinary `@RestController`, so it arrived
as a `HandlerMethod` and fell straight through to the deny. `TODO.md` recorded this as fixed; it was half
fixed.

What made it invisible is the interesting part. The document's only consumer is `packages/contracts`,
which commits it so type generation works offline — so the committed copy simply froze while the API grew
around it. It was still describing **70 paths** when the API served **138**, and every generated type
type-checked perfectly against a server that no longer existed. Regenerating after the fix produced 138
paths and 133 schemas.

**`pnpm format:check` was red on `main`.** An inline code span in `TODO.md` wrapped across a line break
inside a list item, and Prettier 3.4.2 responded by indenting the following paragraph two further spaces
on _every_ pass — a runaway rather than a disagreement, so the documented remedy of running the formatter
made it worse each time while the output said only `[warn] TODO.md`. Unwrapping the span fixed it, and
`scripts/verify-format.sh` now asserts idempotency separately from cleanliness, because those two failures
have opposite remedies and previously produced the same message.

## Phase 0 — product foundation (brief §70, §75)

All twenty required documents exist. `docs/architecture/adr/` holds ADRs 0001–0012.

| Document                                                                | Status                                             |
| ----------------------------------------------------------------------- | -------------------------------------------------- |
| `PRD.md`, `PERSONAS.md`, `USER_FLOWS.md`, `FEATURE_MATRIX.md`           | built                                              |
| `SYSTEM_ARCHITECTURE.md`, `MODULE_BOUNDARIES.md`, `SCALING_STRATEGY.md` | built                                              |
| `database/ERD.md`                                                       | built                                              |
| `api/API_SPEC.md`                                                       | built; route inventory generated and drift-checked |
| `security/THREAT_MODEL.md`, `RBAC_MATRIX.md`, `PRIVACY_MODEL.md`        | built                                              |
| `moderation/MODERATION_SYSTEM.md`                                       | built (design only; no module)                     |
| `operations/OBSERVABILITY.md`, `DISASTER_RECOVERY.md`, `DEPLOYMENT.md`  | built (design only)                                |
| `analytics/EVENT_SCHEMA.md`                                             | built (design only; no collector)                  |
| `testing/TEST_STRATEGY.md`, `ROADMAP.md`, `TODO.md`                     | built                                              |

## Phase 1 — engineering foundation (brief §95)

| Item                       | Status          | Note                                                                                                                                                           |
| -------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo                   | built           | pnpm workspace; `apps/web`, `apps/admin`, `packages/design-tokens` and `packages/contracts` populated, the other five directories empty                        |
| PostgreSQL + migrations    | built           | 19 Flyway migrations, 203 tables, applied at boot                                                                                                              |
| Redis                      | built           | cache, rate limits, sessions; documented fail-open/fail-closed per limiter                                                                                     |
| Spring Boot backend        | built           | 5 Maven modules, 384 main + 8 test Java files (`platform` 65, `api` 307, `realtime` 11, `workers` 1)                                                           |
| Authentication             | built           | see §6 below                                                                                                                                                   |
| RBAC                       | built           | deny-by-default enforced at **startup**, not only by test                                                                                                      |
| Error system               | built           | `ErrorCode` catalogue, request-correlated, no stack traces to clients                                                                                          |
| Logging                    | built           | structured access log, per-request correlation id                                                                                                              |
| Metrics                    | partial         | `/actuator/prometheus` exposed; no dashboards, no alerts                                                                                                       |
| Object storage abstraction | built           | signed upload tickets pinned to length and content type, worker to `READY`, signed rendition reads; verified against real MinIO                                |
| Docker                     | partial         | local compose for Postgres/Redis/MinIO; no application image, which is also why there is no container scan                                                     |
| **CI/CD**                  | built           | `ci.yml`: build, warnings, shell parse, route drift and the JUnit suite; then end-to-end, browser and staff-console jobs against real services; OSV and CodeQL |
| **Flutter project**        | **not started** |                                                                                                                                                                |
| **Next.js web**            | built           | auth, feed, notifications; 44 Playwright tests including a real WebAuthn ceremony                                                                              |
| **Next.js admin**          | built           | staff console: overview, queues, cases, account search and detail, roster, role matrix, audit trail; 11 Playwright tests                                       |
| **`packages/*`**           | partial         | `design-tokens` and `contracts` built; `shared-types`, `validation`, `analytics-events` not started                                                            |
| **`database/seeds`**       | built           | not as SQL — `scripts/seed-dev.sh` drives the HTTP API, because a SQL seed bypasses the invariants that make the rows usable. Brief §67                        |
| **Terraform / Kubernetes** | **not started** | brief §5; justified to defer until there is something to deploy                                                                                                |

## Phase 2 — core social MVP (brief §96, §72)

| Feature                                                        | Status          | Verified by                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Signup / login / refresh / logout                              | built           | `smoke-auth.sh`, 48 assertions                                                                                                                                                                                                                               |
| MFA (TOTP + recovery codes)                                    | built           | `smoke-auth.sh`                                                                                                                                                                                                                                              |
| Password reset, change, session revocation                     | built           | `smoke-auth.sh`                                                                                                                                                                                                                                              |
| Profiles                                                       | built           | `smoke-privacy.sh`                                                                                                                                                                                                                                           |
| Privacy settings + visibility evaluator                        | built           | `smoke-privacy.sh`, 49 assertions                                                                                                                                                                                                                            |
| Follows, follow approval                                       | built           | `smoke-friends.sh`                                                                                                                                                                                                                                           |
| Friend requests, friendships, unfriend                         | built           | `smoke-friends.sh`, 128 assertions                                                                                                                                                                                                                           |
| Block / unblock / block list / mute / restrict / close friends | built           | `smoke-friends.sh`                                                                                                                                                                                                                                           |
| Posts, all six audiences, ceiling, mentions                    | built           | `smoke-posts.sh`, 61 assertions                                                                                                                                                                                                                              |
| Reactions (sharded counters)                                   | built           | `smoke-social.sh`, 78 assertions                                                                                                                                                                                                                             |
| Comments, replies, controls, approval queue                    | built           | `smoke-social.sh`                                                                                                                                                                                                                                            |
| **Onboarding flow**                                            | **not started** | needs a client to exist                                                                                                                                                                                                                                      |
| **Home feed**                                                  | built           | ranked, hybrid fan-out. `smoke-feed.sh`, 79 assertions                                                                                                                                                                                                       |
| Following / friends feeds                                      | built           | strictly chronological, never reordered                                                                                                                                                                                                                      |
| Not interested / hide post / hide author                       | built           | hard filters before ranking; hide-topic is 501, not a silent no-op                                                                                                                                                                                           |
| Transactional outbox drain                                     | built           | `OutboxDrainWorker`, at-least-once, `SKIP_LOCKED`, bounded retries                                                                                                                                                                                           |
| Feed seen-markers (`feed_seen_marker`)                         | built           | written in batches by `POST /feed/impressions`; the repetition penalty now reads a real `seen` flag                                                                                                                                                          |
| Feed engagement term                                           | built           | counts denormalised onto the timeline row (`V1019`) and refreshed from reaction/comment events, SET from source rather than incremented                                                                                                                      |
| Feed pruning                                                   | built           | `FeedMaintenanceWorker`, one transaction per viewer. Purge-on-delete is still absent: `posts` publishes no `PostDeleted`                                                                                                                                     |
| **Image upload / media pipeline**                              | built           | brief §12. Presigned PUT, pinned length + type, worker, rendition ladder. `smoke-media.sh`, 69 assertions                                                                                                                                                    |
| **Search**                                                     | built           | brief §21. People, posts, hashtags, autocomplete, recent, trending. `smoke-search.sh`, 74 assertions                                                                                                                                                         |
| **Notifications (in-app)**                                     | built           | 6 event types → tray, grouping, per-pair budget. `smoke-notifications.sh`, 82 assertions                                                                                                                                                                     |
| Push notifications                                             | **not started** | no provider; `device_token` and `delivery` tables deliberately left unwritten                                                                                                                                                                                |
| Notification preferences                                       | built           | `NotificationPreferenceService`, read and update endpoints, per-category × channel with quiet hours. Security alerts are exempt by design, not by omission                                                                                                   |
| Security-alert producers                                       | scaffolded      | the category bypasses every gate correctly and **nothing raises one**, so the security tab is always empty                                                                                                                                                   |
| **Reporting**                                                  | built           | brief §28. 32-reason taxonomy, dedupe, triage, containment. `smoke-moderation.sh`, 102 assertions                                                                                                                                                            |
| **Moderation review + enforcement**                            | built           | Queue claim via `SKIP_LOCKED`, lock tokens, decision with rule citation, ladder, strikes, appeals                                                                                                                                                            |
| **Audit logging**                                              | partial         | Per-shard hash chain, now with a working verifier (`POST /admin/audit/verify`). **No off-account archive**, so end-of-shard truncation stays undetectable                                                                                                    |
| **Admin moderation UI**                                        | built           | brief §29. `apps/admin`, 10 routes; 11 Playwright tests. Grant/revoke and appeal decisions are stated as absent rather than shown as buttons that 403                                                                                                        |
| **Messaging**                                                  | built           | brief §19. Conversations, requests, unsend, receipts, groups. `smoke-messaging.sh`, 101 assertions                                                                                                                                                           |
| **Settings screens**                                           | **not started** | backend settings exist; no client                                                                                                                                                                                                                            |
| Account deletion / data export                                 | built           | brief §58. `AccountLifecycleService` schedules; `AccountDeletionWorker` and `DataExportWorker` do the work out of band, idempotent and resumable. **No end-to-end suite drives either**, so this row is "built" on the strength of the code and not of a run |

## Cross-cutting requirements

| Requirement                                     | Status                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §26 privacy enforced server-side, never UI-only | **built** — one evaluator, asserted to be the only one                                                                                                                                                                                                                                                                                                                                                                                                               |
| §27 blocking applied consistently               | built for profiles, posts, comments, reactions, graph. Not yet applicable to search/messaging/recommendations because those do not exist                                                                                                                                                                                                                                                                                                                             |
| §30 RBAC least privilege + audit                | built; audit append-only enforced by trigger, and by grants where the app connects as the non-owner `nexora_api` (V1050; `nexora_db_app_role_privileged`)                                                                                                                                                                                                                                                                                                            |
| §35 rate limiting                               | built, per-policy fail-open/fail-closed, configurable                                                                                                                                                                                                                                                                                                                                                                                                                |
| §36 anti-spam / risk scoring                    | partial — follow churn, signup velocity, SimHash duplicate signal. No composite risk score                                                                                                                                                                                                                                                                                                                                                                           |
| §37 security baseline                           | built for the API surface; SAST (CodeQL, both languages) and dependency scanning (OSV over the Maven and pnpm graphs, plus `pnpm audit`) run in CI and can fail the build. No container scanning — there is no application image to scan                                                                                                                                                                                                                             |
| §38 API design, §39 cursor pagination           | built; keyset everywhere, no offsets                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| §34 domain events                               | built for 6 types — `posts.PostCreated`, `comments.CommentCreated`, `reactions.ReactionCreated`, `socialgraph.{FollowCreated,FriendRequestCreated,FriendshipCreated}` — with 3 consumers (feed fan-out, notifications, feed engagement counts). Append, drain, dispatch, bounded retry, exhaustion. `UserBlocked`, `PostDeleted` and the rest are still unpublished                                                                                                  |
| §40 design system                               | built — `packages/design-tokens` emits CSS variables and a Tailwind preset, consumed by both `apps/web` and `apps/admin`. No Dart output, because there is no Flutter app                                                                                                                                                                                                                                                                                            |
| §44 UX states                                   | built for the surfaces that exist: loading, empty, error and refusal states in `apps/web` and `apps/admin`, with the accessibility suite asserting them                                                                                                                                                                                                                                                                                                              |
| §45 offline, §80–82 interactions                | not started. The web app is server-rendered with no service worker and no optimistic queue, so it is honestly online-only rather than degrading                                                                                                                                                                                                                                                                                                                      |
| §46 analytics                                   | schema documented; no collector, no events emitted                                                                                                                                                                                                                                                                                                                                                                                                                   |
| §49 observability                               | partial — metrics endpoint only                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| §51 testing                                     | built at three levels: 1101 JUnit tests over the decision logic, 23 end-to-end shell suites (1771 assertions) against real services, and 55 browser tests across `apps/web` and `apps/admin`. **No exhaustive authorization matrices, no ArchUnit boundary suite, no Flutter tests (no app), no load tests**                                                                                                                                                         |
| §17 stories                                     | **built** — 8 routes: create, tray, one author's set, one story, archive, mark-viewed, viewers, delete. Absolute expiry, four-value audience, sticker overlays, author-only archive window, `StoryExpiryWorker`. `smoke-stories.sh`, 68 assertions. **No client**                                                                                                                                                                                                    |
| §18 short video                                 | **built** — 6 routes over a companion post, so reactions/comments/bookmarks/reports reuse the post machinery. Nine watch event types, distinct-author dedup, resume points, retention reaper. Feed is chronological and says so. `smoke-discovery.sh`. **No client, and the publish path cannot be driven with a real video — see below**                                                                                                                            |
| §21 trending                                    | **built** — `TrendingWorker` computes velocity from hashtag usage in public posts, counted by distinct author. Global scope only; per-country is refused rather than falling back to global. `smoke-discovery.sh` asserts the envelope and the freshness semantics, **not the content**: a tag needs 25 distinct authors in six hours and the worker has no HTTP trigger                                                                                             |
| §23 pages                                       | **built** — 23 routes: CRUD, three container-scoped roles, followers, publication state, ownership transfer, verification request + staff decision, follower-growth insights. `smoke-pages.sh`, 81 assertions. **No client**, and the staff verification decision is unreachable from a shell suite (WebAuthn-class factor) so its rules are pinned by `VerificationRequestEntityTest`                                                                               |
| §24 events                                      | **built** — 14 routes: CRUD, six visibilities, RSVP with reminder scheduling, invitations, co-hosts, host-only roster, `EventScheduleWorker`. Coordinates rounded to ~110 m. `smoke-events.sh`, 146 assertions. **Web UI built** — `/events`, `/events/new`, `/e/[eventId]`, 7 browser tests. Editing, invitations and co-host management have server actions and no surface; `COMMUNITY` events are created from the form with a picker over the host's memberships |
| §25 creators                                    | **built** — owns no tables; composes `PageAccess` + `PagePerformance` into a per-person dashboard. Closes `analytics:creator-insights:read:own`, which was granted and checked by no endpoint. No audience demographics, deliberately                                                                                                                                                                                                                                |
| §48 recommendations                             | **built** — 7 routes, five-stage pipeline, heuristic scores only. Privacy gate re-applied at read time against the live graph. Dismissal suppresses future sets. `smoke-discovery.sh`. No model, and `recommendations_feature` deliberately unwritten. **`privacy.data.personalised_recommendations` is not read by this module** — the setting exists and nothing in the recommender consults it                                                                    |
| §54 feature flags                               | scaffolded — table exists, nothing reads it                                                                                                                                                                                                                                                                                                                                                                                                                          |
| §56 i18n                                        | not started                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| §59 backup / DR                                 | documented, not implemented                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| §73 scale targets                               | **no load test has been run.** No claim about concurrent users is supported by evidence                                                                                                                                                                                                                                                                                                                                                                              |

## What is deliberately not claimed

Per brief §69, these are named so nobody mistakes a table or a document for a feature:

- **No end-to-end encryption.** Messaging is built, and message bodies are readable by the server and by
  anyone with database access. Nothing in the product claims otherwise, and this entry exists so that it
  cannot start to: retrofitting E2EE would change unsend, search, moderation evidence windows and read
  receipts, so it is a design, not a feature toggle.
- **No push notifications.** No provider, no device-token registration path.
- **Four admin permissions are reachable from no endpoint.** `admin:announcement:write`,
  `admin:approval:grant`, `admin:staff:create` and `admin:data-request:execute` are granted to roles and
  shown in the console's role matrix, and no handler declares any of them. The matrix is therefore
  truthful about the grant and misleading about the capability.
- **The realtime gateway refuses every `community:` channel.** There is no `communities` module, so one of
  the three channel families it understands can never be subscribed to. The guard denies rather than
  accepting-and-delivering-nothing, which is the right failure, but it is a denial and not an empty room.
- **Admin state-change routes that need a passkey have never been executed.** `admin:user:state:write` and
  `admin:role:grant` are asserted to be refused without a hardware factor and are asserted nowhere to
  work. The grant ceiling and the self-grant refusal are reviewed code.
- **No moderation AI.** No classifier. `SimHash` produces a near-duplicate signal that is logged
  and not acted on.
- **No payments or monetization.**
- **No analytics collection.** The event schema is a document.
- **No legal-compliance claim** for India, EU, UK or US.
- **No scalability claim.** Nothing has been load-tested.
- **Breached-password checking is a local ~150-entry deny-list**, not a corpus lookup.
- **Historical gap, subsequently implemented:** Phone/SMS OTP, Google OAuth and Apple Sign In now have source paths and synthetic provider verification (phone smoke and OAuth suite in CI 483). Real SMS/Google/Apple credentials and external provider execution remain deployment-dependent, not proven by the synthetic checks.
- **Passkey attestation provenance is not verified.** The ceremony is verified in full — origin, RP id,
  challenge, user verification, signature — but `createNonStrictWebAuthnManager` accepts `none` and
  self-attestation, so Nexora does not know _which vendor_ made a given authenticator. That is a
  deliberate product choice rather than an omission: a trust-anchor list would refuse most real
  passkeys to buy a guarantee there is no policy about. `aaguid` is recorded, so a policy can be added
  without a migration.
- **A non-advancing signature counter is accepted.** Only a counter going _backwards_ is treated as a
  cloned authenticator. Every synced passkey reports `0` forever, so refusing a non-increasing counter
  would reject mainstream passkeys on second use — which is the most likely way an implementation of
  this table locks people out.
- **No video.** `POST /media/tickets` returns `501` for every video type. There is no transcoder, and
  accepting the upload to leave the asset in `PROCESSING` forever would present a missing feature as a
  slow one after the user had already paid for the upload.
- **No WebP, HEIC or AVIF.** A stock JDK has no decoder, so they are refused at the ticket rather than
  accepted and failed. An iPhone photo cannot currently be uploaded, which is a real product gap and is
  a decoder dependency rather than a code change.
- **The "blurhash" column does not hold a BlurHash.** It holds a 4×3 RGB grid, base64-encoded, prefixed
  `g4x3:`. A client running a BlurHash decoder over it produces noise. Named in `MediaView` too.
- **Trending covers hashtags only, and only globally.** `TrendingWorker` now produces rows, so the list is
  no longer empty — but what it ranks is hashtag usage in public posts, not search terms. Search terms were
  rejected as a source: `search_query_log` is hashed with no actor column and `search_recent_query` is
  per-account private history. `search_trending.scope = 'COUNTRY'` is still unwritten, and
  `GET /search/trending?country=…` deliberately does **not** fall back to the global list, so a client can
  say "not available for your region yet" rather than showing global trends under a country heading.
- **No model behind recommendations.** Every score is a weighted sum of graph facts — mutual friends,
  reciprocal follows, shared communities, recency, view count. `recommendations_feature` exists in the schema
  and is deliberately never written, because a feature store nothing reads is a table that looks like machine
  learning and is not. The `POSTS` domain has no generator and returns an empty list; `TOPICS` returns `501`.
- ~~**No page posting.**~~ **Built.** `posts_post.author_page_id` is written by `PostEntity.publishAsPage`,
  gated by `PageAccess.publishAs`, fanned out to the page's own followers by `FeedFanoutHandler`, and read back
  through `GET /api/v1/posts/page/{pageId}`. `V1022` adds the two constraints that make a page post coherent — it
  is always `PUBLIC`, and never in a community — plus a `PAGE` value on `feed_timeline_entry.source`.

  The load-bearing detail: `posts_post.author_id` still records the account that pressed publish, because
  moderation, rate limiting, restrictions and audit all act on a person and a page can answer for nothing. The
  read path withholds it — `PostView` sends no `authorId`, `authorHandle` or `authorDisplayName` on a page post,
  even to the operator — so which employee posted for a brand is not public. Writing the smoke assertion for that
  found a real bug in my own first version: the withholding keyed on whether the byline _resolved_, so
  unpublishing a page made the operator's handle appear in place of the page's name. It keys on the row's
  `author_page_id` now.

- **Four modules have no client.** `stories`, `shortvideo`, `pages` and `recommendations` — 44 routes covered by
  end-to-end suites and called by nothing in `apps/web` or `apps/admin`. `events` now has one. See "Next" item 0.
- **Three event capabilities have server actions and no surface.** `updateEvent`, `inviteToEvent`, `addCohost`
  and `removeCohost` are written, typed and called by nothing. Deliberate rather than half-finished — each needs
  a surface `HostControls` is the wrong shape for, and a button that opens nothing is a fake affordance. The
  reasoning per capability is in `TODO.md`.
- **No short video can be published from a real video.** `POST /media/tickets` refuses every video content
  type with `501`, because there is no transcoding pipeline — the honest refusal, rather than accepting the
  bytes and leaving the asset `PROCESSING` forever. So the six `shortvideo` routes are exercised in
  `smoke-discovery.sh` from an **image-backed** asset. That proves the module's own logic (companion post,
  feed, watch counters, author-watch exclusion, cascading delete) and proves nothing about video ingestion.
- **Trending has never been observed non-empty.** The computation is real and unit-reasoned, but a tag needs
  25 distinct authors inside a six-hour window and `TrendingWorker` runs on a 15-minute schedule with no HTTP
  trigger, so no suite has ever seen a populated list. `smoke-discovery.sh` asserts the contract and the
  three-state freshness semantics instead.
- **The audit hash chain has a verifier but no off-account archive.** `POST /admin/audit/verify` walks
  every shard and recomputes each row hash, so an altered row is detected and named. Rows removed from the
  **end** of a shard are still undetectable, because the chain has no head known independently of the
  database being checked. The append-only trigger and that verifier are what protect the table today.
- **No perceptual image matching.** `media_asset.perceptual_hash` is computed and stored and matched
  against nothing.

## Next, in priority order

The five new modules are the largest thing added since the last revision, and the honest statement about all
of them leads this list because it is the one most likely to be mistaken for finished work.

0. **Five modules have no interface.** `stories`, `shortvideo`, `pages`, `events` and `recommendations` are 58
   routes that boot, declare their authorization, pass Hibernate's schema validation, and are now covered by
   four end-to-end suites — `smoke-stories.sh` (68), `smoke-pages.sh` (81), `smoke-events.sh` (146) and
   `smoke-discovery.sh` (91), which covers `shortvideo`, `recommendations` and trending together because the
   three are one product surface.

   Writing those suites was worth it for the reason the existing ones keep proving: **five defects that unit
   tests and a clean boot had both missed.**

   - `EventGate` denied every `PRIVATE` event to its own invitees. `PRIVATE` maps to `Audience.CUSTOM`, and
     both the single-event and batch paths called the `canViewContent` overload that hardcodes
     `customMember = false` — so the invite row was written, the gate's own invite pre-check passed, and the
     audience stage refused anyway. Invitation-only events were unusable, and the module's unit tests could
     not see it because the bug lived in the seam between two modules.
   - `EventService.create` reported `goingCount: 0` for an event whose host had just been recorded as
     attending. `adjustCounts` is a native update declared `clearAutomatically`, so the entity being projected
     was detached and stale. The database was right and the response was wrong.
   - A reschedule moved the existing reminder rows but never re-derived the lead set, so an event created for
     tonight and moved to next week kept only the leads that happened to be future-dated at creation — no
     day-before reminder, ever.
   - Event invitations were gated on `WHO_CAN_ADD_TO_GROUP`, which defaults to `FRIENDS`. That made the
     feature unusable for the case it exists for (a host cannot invite a colleague they follow) and coupled
     invitations to a messaging control, so narrowing your DMs silently stopped your invitations. Replaced
     with a dedicated `privacy.events.who_can_invite`, default `FRIENDS_OF_FRIENDS` and `FRIENDS` for a minor.
   - `POST /shortvideos` returned `201` when the media asset could not be claimed. `media.attach` drops assets
     it does not accept and returns the rest, which is right for an ordinary post and wrong where the video
     _is_ the post: the result was a published short video whose player had no source, indistinguishable to
     its author from a successful upload.

   What they still do **not** have is a client. Nothing in `apps/web` or `apps/admin` calls any of them. Per
   brief §69 there is deliberately no screen implying otherwise — no empty stories tray, no reels tab that
   404s.

   Two smaller gaps inside them, both stated rather than left to be discovered:

   - **Page insights report gross follower growth only.** Unfollowing deletes the `pages_follower` row, so
     churn leaves no trace the schema can count. `PageInsights.netGrowthOnly` carries that on the wire so a
     client labels the chart honestly instead of hardcoding the caveat. Measuring churn needs an append-only
     follow-event log, which is a migration and a retention decision.
   - **Page post performance does not exist**, because publishing _as_ a page does not.
     `posts_post.author_page_id` is in the schema and nothing writes it. Returning zeros would present a
     missing feature as an unpopular page, so the field is absent from `PageInsights` entirely.
   - **`recommendations` has no `POSTS` generator.** The domain is catalogued and returns an empty list;
     `TOPICS` returns `501` rather than an empty list, so a client is told to use the interest catalogue
     rather than concluding there are no topics.
   - **`creators` is built** and is now in `ModuleBoundaryArchTest`'s module
     list, so adding it is a change there too and cannot arrive unconstrained.

What follows is what was already on this list.

1. **The admin write paths that need a passkey.** `admin:user:state:write` and `admin:role:grant` are
   asserted to be correctly _refused_ to every TOTP-class role, and never asserted to _work_. So the grant
   ceiling and the self-grant refusal are reviewed code, not executed code — the strongest statement
   currently supported is "these routes cannot be reached without hardware", which is a security property
   and not a functional one. Closing it needs a Playwright spec driving a virtual authenticator, the way
   `apps/web/e2e/passkey.spec.ts` already does for sign-in.
2. **Four admin permissions are granted to roles and reachable from no endpoint.**
   `ADMIN_ANNOUNCEMENT_WRITE`, `ADMIN_APPROVAL_GRANT`, `ADMIN_STAFF_CREATE` and
   `ADMIN_DATA_REQUEST_EXECUTE` appear in `RolePermissions` and in the role → permission matrix the console
   renders, and no handler declares any of them. This is the scaffolded category at its most misleading:
   the console truthfully shows an `ADMIN` holding `admin:announcement:write`, and there is nothing an
   announcement can be written to. Either the endpoints land or the permissions come out of the catalogue;
   leaving both is what makes an RBAC matrix stop being trustworthy.
3. **`users`**: account deletion saga and data export. Both P0 in the brief. (Notification preferences
   and follower/following lists are built — this list previously said otherwise.)
4. **No `communities` module**, so the realtime gateway refuses every `community:` channel by design. The
   gateway's channel grammar knows the shape and the guard denies it, which is the right order — but it
   means one of the three advertised channel families is permanently unavailable rather than empty.
5. **`PostDeleted` is not published**, so `TimelineEntryRepository.deleteByPost` is called by nothing and a
   deleted post leaves timeline rows until pruning reaches them. Hydration drops the post, so the effect is
   a short page rather than a disclosure. This is a `posts` gap, not a `feed` one.
6. Container scanning, once there is an application image to scan (brief §37, §53). Dependency scanning
   and SAST are in CI now; a scanner with no subject is the one kind that always passes.
7. Notification follow-ups in `TODO.md`: preferences, a partition-maintenance job (only five months of
   partitions exist, so inserts fail past the newest), and a producer for `SECURITY_ALERT`.
8. **Load testing.** No load test has been run, so no throughput or concurrency claim in any document is
   supported by evidence, and `docs/architecture/SCALING_STRATEGY.md` should be read as a design and not a
   measurement.
