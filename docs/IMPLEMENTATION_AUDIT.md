# Implementation audit

Status of every part of the product brief, as of the last verified run. Written to be read by
somebody deciding what to work on next, so it distinguishes three things that are easy to conflate:

- **Built** — code exists, runs, and has been exercised against real PostgreSQL and Redis.
- **Scaffolded** — a table, setting, permission or column exists, but no code path reaches it.
  This is the dangerous category: it looks finished from the database and is invisible to a user.
- **Not started** — nothing exists.

The three defects fixed on the last pass were all _scaffolded_ things mistaken for built ones, so
that column is not pedantry. Verification counts come from `scripts/verify-all.sh`.

## Headline

|                                               | Count                                                                                                                            |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 architecture documents                | **20 / 20 built**                                                                                                                |
| Backend modules (brief §4 lists 27)           | **19 built** (`admin` and the realtime gateway since the last revision), 8 not started                                           |
| HTTP endpoints                                | **179** (28 anonymous), all authorization-declared, verified at startup                                                          |
| Verified assertions (`scripts/verify-all.sh`) | **1093 across 16 suites, 0 failures**                                                                                            |
| Browser tests (Playwright)                    | **55** — 44 in `apps/web` including a full WebAuthn ceremony against a Chrome virtual authenticator, 11 in `apps/admin`          |
| Flyway migrations                             | **19**, 0 cross-module foreign keys                                                                                              |
| Client applications                           | **2 of 4** — `apps/web` covers auth, feed and notifications; `apps/admin` is the staff console. `mobile`, `creator-studio` empty |
| Shared packages                               | **2 of 5** — `design-tokens` and `contracts` built; `validation`, `shared-types`, `analytics-events` empty                       |
| CI/CD                                         | **built** — build, warnings, shell parse, route drift, JUnit, end-to-end suites, Playwright, **OSV dependency scan and CodeQL**  |
| JUnit test suite                              | **built** — **317 tests, 0 failures** (platform 27, api 290); found three defects the end-to-end suites could not see            |
| Development seed data                         | **built** — `scripts/seed-dev.sh`, idempotent, drives the HTTP API rather than `INSERT`ing                                       |

The backend is still ahead of the clients, though by less than it was. `apps/web` covers auth, feed and
notifications; `apps/admin` covers the staff console. Messaging, search, media, moderation intake,
profiles, settings and the whole graph surface are built in the API and have no interface at all.

### Built since the last revision of this document

`media` (§12), `search` (§21), `moderation` + `reports` + `appeals` (§28) and `messaging` (§19) are
built and end-to-end verified. Each is described in its own section below.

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

| Requirement                                     | Status                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §26 privacy enforced server-side, never UI-only | **built** — one evaluator, asserted to be the only one                                                                                                                                                                                                                                                                                                              |
| §27 blocking applied consistently               | built for profiles, posts, comments, reactions, graph. Not yet applicable to search/messaging/recommendations because those do not exist                                                                                                                                                                                                                            |
| §30 RBAC least privilege + audit                | built; audit append-only enforced by trigger (grant layer **not** in force — see `TODO.md`)                                                                                                                                                                                                                                                                         |
| §35 rate limiting                               | built, per-policy fail-open/fail-closed, configurable                                                                                                                                                                                                                                                                                                               |
| §36 anti-spam / risk scoring                    | partial — follow churn, signup velocity, SimHash duplicate signal. No composite risk score                                                                                                                                                                                                                                                                          |
| §37 security baseline                           | built for the API surface; SAST (CodeQL, both languages) and dependency scanning (OSV over the Maven and pnpm graphs, plus `pnpm audit`) run in CI and can fail the build. No container scanning — there is no application image to scan                                                                                                                            |
| §38 API design, §39 cursor pagination           | built; keyset everywhere, no offsets                                                                                                                                                                                                                                                                                                                                |
| §34 domain events                               | built for 6 types — `posts.PostCreated`, `comments.CommentCreated`, `reactions.ReactionCreated`, `socialgraph.{FollowCreated,FriendRequestCreated,FriendshipCreated}` — with 3 consumers (feed fan-out, notifications, feed engagement counts). Append, drain, dispatch, bounded retry, exhaustion. `UserBlocked`, `PostDeleted` and the rest are still unpublished |
| §40 design system                               | built — `packages/design-tokens` emits CSS variables and a Tailwind preset, consumed by both `apps/web` and `apps/admin`. No Dart output, because there is no Flutter app                                                                                                                                                                                           |
| §44 UX states                                   | built for the surfaces that exist: loading, empty, error and refusal states in `apps/web` and `apps/admin`, with the accessibility suite asserting them                                                                                                                                                                                                             |
| §45 offline, §80–82 interactions                | not started. The web app is server-rendered with no service worker and no optimistic queue, so it is honestly online-only rather than degrading                                                                                                                                                                                                                     |
| §46 analytics                                   | schema documented; no collector, no events emitted                                                                                                                                                                                                                                                                                                                  |
| §49 observability                               | partial — metrics endpoint only                                                                                                                                                                                                                                                                                                                                     |
| §51 testing                                     | built at three levels: 317 JUnit tests over the decision logic, 16 end-to-end shell suites (1093 assertions) against real services, and 55 browser tests across `apps/web` and `apps/admin`. **No exhaustive authorization matrices, no ArchUnit boundary suite, no Flutter tests (no app), no load tests**                                                         |
| §54 feature flags                               | scaffolded — table exists, nothing reads it                                                                                                                                                                                                                                                                                                                         |
| §56 i18n                                        | not started                                                                                                                                                                                                                                                                                                                                                         |
| §59 backup / DR                                 | documented, not implemented                                                                                                                                                                                                                                                                                                                                         |
| §73 scale targets                               | **no load test has been run.** No claim about concurrent users is supported by evidence                                                                                                                                                                                                                                                                             |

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
- **Phone/SMS OTP, Google OAuth and Apple Sign In are not implemented.** Email and passkeys only.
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
- **Trending is empty.** `search_trending` has no producer. `GET /search/trending` returns an empty list
  with a null `computedAt`, so a client can distinguish "not computed yet" from "nothing is trending".
  Deliberately not backfilled from raw popularity: the highest-volume terms are the permanent ones, so
  such a list would show the same words daily and look exactly like a working feature.
- **The audit hash chain has a verifier but no off-account archive.** `POST /admin/audit/verify` walks
  every shard and recomputes each row hash, so an altered row is detected and named. Rows removed from the
  **end** of a shard are still undetectable, because the chain has no head known independently of the
  database being checked. The append-only trigger and that verifier are what protect the table today.
- **No perceptual image matching.** `media_asset.perceptual_hash` is computed and stored and matched
  against nothing.

## Next, in priority order

The previous top three — the realtime gateway, the JUnit suite and the feed correctness gaps — are done
and are described above. What follows is what is left, and the first two are the entries most likely to be
mistaken for finished work, which is why they lead.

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
