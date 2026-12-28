# Nexora — P0 cross-client acceptance evidence

Reviewed 25 December 2026 against master §§51–53, 71–74 and the repository's
[critical journeys](TEST_STRATEGY.md#10-critical-e2e-journeys). This supplement records actual
executed evidence separately from test/source inventory. It is not a declaration that all
client journeys passed, and it supplements rather than replaces the
[full master traceability](../MASTER_REQUIREMENTS_TRACEABILITY.md).

## 1. Exact verified baseline

Main [afaeaea05264e33afedc93c92d5f0647df66a756](https://github.com/ankitraj6767/nexora/commit/afaeaea05264e33afedc93c92d5f0647df66a756),
[CI run 471](https://github.com/ankitraj6767/nexora/actions/runs/51433476718), 23 December 2026.

| Executed job                                                                                                                                                                                                | Exact result and boundary                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Live API/gateway verification](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158933545641)                                                                                           | Reported 28 suites, 1,735 assertions, zero failures. OAuth and delivery provider-mode suites explicitly skipped. Realtime gateway smoke 58 assertions.                                   |
| [Static backend](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158932561695)                                                                                                          | Maven platform 556 tests reported, no skips; API 2,175 reported, 37 skipped; zero failures/errors. Includes module-boundary and API surface checks.                                      |
| [Negative authorization](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158932560797)                                                                                                  | 10 passed, 0 failures/errors/skips. Every non-anonymous handler, denied permission/product/staff caller and declaration checks; not by itself object-ownership proof.                    |
| [Frontend unit tests](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158932561306)                                                                                                     | Web 1,148/108 files; admin 135/14; Creator Studio 104/12, all passed. These are unit tests rather than live browser journeys.                                                            |
| [Desktop Chromium](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158934129007) and [mobile-browser](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158934128884) | Each 153 passed, 8 skipped. Both drive web, not Flutter. Same eight skips are detailed below.                                                                                            |
| [Staff console](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158934128847)                                                                                                           | 52 passed, 1 skipped (operations.spec.ts dead-letter summary/open entry, queue empty). Includes real privileged passkey writes and audit assertions.                                     |
| [Creator Studio](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158934128921)                                                                                                          | 9 passed: creator login, refusal, dashboard, held-comment review, normalized settings, real library and monetization readiness, scheduled-page recovery and section rendering.           |
| [Flutter](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158932561241)                                                                                                                 | Analyze no issues; 754 unit/widget tests passed and one skipped (design-token snapshot when dist not built); host feed-scroll test, debug APK and release footprint/layout gates passed. |
| [iOS](https://github.com/ankitraj6767/nexora/actions/runs/51433476718/job/158932561603)                                                                                                                     | Unsigned simulator build and upload succeeded. No installed-app runtime, signed archive or store result.                                                                                 |

The eight skipped cases in **each** browser profile were:

- `oauth.spec.ts`: Google sign-up/sign-in, Apple form_post and signup, no silent existing-account
  linking, and Google Security settings connect/sign-in. Both OAuth mock-provider capabilities must
  be enabled for this spec; provider mode was not running.
- `realtime.spec.ts`: new message, typing and notification arrive without reload. Gateway was not
  running for that browser job. The backend realtime smoke passed, but it is not the browser relay.
- `video.spec.ts`: post upload/process/play, publish a reel, and play a video story. Test checks
  `meta/config` and skips without the transcoder capability. Rich media is P1/P2, not a reason to
  fabricate native or browser evidence.

The static backend log explicitly lists skipped PostgreSQL queue claim ordering, notification
preference delivery/orphan groups, audit archive sealing/truncation, staff invitation/lifecycle,
conversation outcomes, duplicates, analytics, graph reconciliation/limits and migration-mode
checks, plus transcoder/image-processor cases. The aggregate API skip count is 37; do not sum
nested group summaries as distinct tests. `ThrowawayPostgres` is opt-in via `NEXORA_TEST_PG_URL`,
`NEXORA_TEST_PG_USER`, `NEXORA_TEST_PG_PASSWORD` and migrates/truncates its test tables. Use only
an isolated disposable synthetic CI database, never development, staging, production or a shared
smoke database. No signed app, actual provider delivery, deployed staging, load-capacity or
production status follows from those results.

## 2. P0 core journeys and evidence boundaries

The live API assertions and successful browser case titles below are from that exact run.
The green web unit job also covered profile follow intent, report exact/transport receipts,
appeal receipt, notification read actions, privacy draft and blocked-message behavior. A missing
browser journey does not mean those controls are untested. Flutter test filenames below identify
representative **unit/widget** coverage in the green mobile job. They do not prove the installed app has called a real service. The final freeze should
repeat this audit on the exact current main SHA and upgrade gaps with actual tests/results.

| First-launch journey          | Backend/live evidence                                                                                                                                   | Browser evidence (desktop + mobile viewport)                                                                                                        | Native evidence and next concrete verification                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signup, verify, login, logout | auth 48, webauthn 79, phone 51 assertions; provider OAuth skips                                                                                         | auth.spec.ts first signup/verify/sign-in, session cookie, denial and logout; phone and passkey specs                                                | phone_auth_test.dart capability/phone-first signup and device/passkey model tests; test native email registration, real backend login/session revoke and device credential handling.                                                   |
| Onboarding                    | auth/growth and privacy flows                                                                                                                           | features.spec.ts every skip step; onboarding-search.spec.ts return; no evidence of full all-fields journey                                          | screens_test.dart photo/notification skipping and chosen categories; onboarding_privacy_key_test.dart exact key; real native progress/resume and completed signup-to-feed.                                                             |
| Profile                       | summaries 34, privacy 88; graph permissions                                                                                                             | profile-graph-tags, profile-tabs, pending-recovery and media profile photo/cover cases                                                              | profile_graph_links_test.dart, profile_links_test.dart and model guards; real user edits/profile persistence on both mobile and web.                                                                                                   |
| Friends, followers            | friends 128, feed 152, social 94; cross-account pending accept and friendship gates                                                                     | discover suggested account Follow/dismiss, invite register→follow, visible lists; no direct UI send/accept/decline and Following-post journey found | graph list models/tests, close-friends and unblock guards; add real two-user app path and browser user journey; backend-only coverage does not prove buttons/navigation.                                                               |
| Text posts, home feed, cursor | posts 187, feed 152, idempotency 19                                                                                                                     | feed.spec.ts compose, retention, optimistic reaction, private post, chronological tabs; post-edit exact owner/receipt                               | composer/post_card/offline/draft/receipt tests and mocked app integration file; exercise native real post exact receipt, feed visibility and cursor.                                                                                   |
| Images                        | media 74, posts 187                                                                                                                                     | media.spec.ts photo/alt description upload/render, refusal, removal; photo viewer keyboard                                                          | composer receipt/draft, models and image media tests; actual installed app photo picker, signed upload, backend processing and render (synthetic image).                                                                               |
| Reactions/comments            | social 94, posts 187; cross-post cursor and blocked comments                                                                                            | feed/interactions optimistic reaction and rollback; comment-pin-sort author-only pin and ordering                                                   | post_card_test.dart and comment page/service/safety tests; live native vote/reply/count and failed rollback.                                                                                                                           |
| Search                        | search 79; private index exclusion and bidirectional block denial                                                                                       | composer-search mention/hashtag, filtered group/page search; onboarding search                                                                      | search_test.dart prefix/filters/cursor; stale response fencing candidate; two real native identities including blocked/private result denial.                                                                                          |
| Notifications                 | notify 84; follow/reaction/comment/reply/request grouping, prefs and access checks                                                                      | invite notification visible and preference persistence; no direct notification deep-link-open case found                                            | notification preference/preview receipt tests; actual native in-app notification receipt/deep-link, provider push and foreground/background tested separately.                                                                         |
| Messaging                     | messaging 168; request silence, receipt privacy, group roles; realtime 58                                                                               | messages.spec.ts two friends, request, nonmember not-found, photo/react; realtime browser case skipped                                              | conversation_offline_test.dart queue sends once and presence; receipt/history boundaries; real native two-account message, delivery/read, resumed live socket and request denial.                                                      |
| Privacy, block/unblock        | privacy 88, posts/feed/search/messaging/notification suites, negative auth and visibility checks                                                        | public.spec.ts private friends-only absence and SEO; audience selector; no direct browser block/unblock action journey found                        | privacy_settings_screen_test.dart single-key and minor lock; own blocked/unblock and feed privacy tests; live cross-client block exclusion across pages/search/feed/threads and correct unblock persistence.                           |
| Report, moderation and appeal | moderation 126, admin 88; report ownership, claim isolation, cited rule, original-decider appeal refusal and different reviewer overturn/strike expunge | staff queues/filters/case panels and privilege; creator held comments; no user-side report-action→staff case E2E found                              | report_exact_receipt_test.dart, report_without_implicit_block, screens_test.dart appeal UI; synthetic cross-client report into staff queue, reviewer decision and subject notice, independent appeal and restored visibility.          |
| Settings and account recovery | auth/webauthn/phone/privacy; real-provider delivery skipped                                                                                             | preferences/security/recovery specs reset, MFA/recovery code, email change, logout-everywhere-else; a11y/i18n                                       | settings, session named/bulk receipt and security tests; native password reset, session revocation and step-up against live synthetic backend; real email/SMS tested only in provider staging.                                         |
| Data export and deletion      | export passed; deletion 11 assertions + dedicated erasure/unit tests                                                                                    | baseline public privacy/standing and auth tests, no outside-app deletion guide; new guide commit below                                              | export-parts and account_deletion_scheduling receipt tests are synthetic, not actual grace/cancel/erase. Existing agent-owned dedicated tests must be reconciled, not duplicated. No real account or irreversible production deletion. |
| Staff/admin isolation         | negative 10 + admin 88; role checks, ownership and audit tamper                                                                                         | passkey-privileged admin suspend/reinstate, grant/revoke role, audit reason, staff role denials and queue panels                                    | staff console is web by design; user appeal/notice must work across native and public web. Complete integrated report→decision→notice→appeal flow.                                                                                     |

## 3. Strict authorization gates (§52)

Executed backend smoke proves stranger editing a post returns 404, unauthorized private posts are
omitted, blocked pairs are hidden, strangers cannot access conversations/requests, normal product
roles and anonymous callers are refused staff-only handlers, and moderator permissions do not grant
critical/admin-only queue or audit access. The negative authorization job validates actual interceptor
and handler declarations, not just mocked UI. Staff passkey tests verify role grant/revocation by an
authorized admin with audit reasons.

The static job also ran all three inbound `ApiSurfaceArchTest` cases (zero failures/skips):
forbidden privilege fields in request/command records, narrow typed-enum sanctioned fields and
immutable request records. Verify actual request-body role/ownership forgery explicitly wherever
accepted IDs or privileged fields can cross an API boundary. Server-owned identity must come from the authenticated principal; hiding a UI
button does not satisfy this requirement. Re-run the negative authorization and object-level smoke suites
on every exact integrated change. Do not interpret a UI-only refusal as authorization proof.

## 4. Native acceptance remains a separate gate

`apps/mobile/integration_test/app_test.dart` documents a fake network, secure store, push and
connectivity while driving the widget tree. It contains two tests, boot and composer; the baseline
CI explicitly ran only `integration_test/feed_scroll_perf_test.dart` outside the default unit/widget
directory. Running the omitted app integration file is good value, but even a green fake harness
does not produce live-service or installed-artifact evidence.

Use disposable **synthetic** accounts with a privately isolated backend, never real user accounts.
For Android emulator and iOS simulator/device, identify the tested build/commit, exercise
signup/verify→onboard→feed→photo/text→reaction/comment→friend/follow→message→notification→privacy
and blocking/reporting→settings/recovery, then record expected server outcomes and failures separately.
Only the owner may perform real production deployment and store workflow; no deployment or migration
was executed as part of this audit.

## 5. Current development increment

On 25 December, main moved to
[`2fed8f7f62f570a2a359e82cd82116fbbe58b60e`](https://github.com/ankitraj6767/nexora/commit/2fed8f7f62f570a2a359e82cd82116fbbe58b60e)
with public account-deletion guidance, localized copy and a new guest-gate browser test. Source
separates the outside-app guide from the authenticated settings action. The
[direct-push contract](https://github.com/ankitraj6767/nexora/actions/runs/51822967458) was green;
[Deploy](https://github.com/ankitraj6767/nexora/actions/runs/51822967449) skipped. At this review
[CI 472](https://github.com/ankitraj6767/nexora/actions/runs/51822967499) was in progress, so do not transfer
baseline success to the newer SHA. Public availability is an operator deployment and actual URL check.

## 6. Priority next verification work, not duplicate code

1. Run existing browser realtime case against a disposable gateway plus BFF; preserve assertions and
   both browser profiles. Keep API smoke already passing. Coordinate CI agent's changes.
2. Add missing actual-client UI friend request→accept, following-feed visibility, block/unblock,
   notification deep-link and report→staff case journeys with synthetic accounts. Start with web and
   corresponding real native smoke; backend fixtures alone are not enough.
3. Verify installed Android/iOS artifact runtime with no real user or store data; don't label the host
   Flutter tests or unsigned build as live-device proof.
4. Run targeted skipped P0 DB tests against the disposable `ThrowawayPostgres` fixture, including
   moderation claim order, audit sealing, staff lifecycle, notification preference delivery and migrate-only.
5. Real provider OAuth, OTP, SMTP/push, signed stores and staging deployment/restore have separate
   configuration/evidence gates. Prioritize native critical interactions and live behavior; browser
   video and OAuth skips remain visible until their intended configuration is tested.

## 7. Pending deletion-migration preflight (V1083 candidate)

The backend workstream prepared `database/migrations/V1083__one_open_account_deletion.sql`
(blob `c3560a9da8860cb17d2d0ff5fc1578c0399b6ad4`, unreferenced when reviewed).
The original V1003 schema and DataRequestEntity enum establish
`privacy_data_request(user_id, request_type, status, started_at, grace_ends_at)` and
open statuses RECEIVED, VERIFIED, IN_PROGRESS. The candidate takes a SHARE table lock, rejects
pre-existing duplicate open DELETION rows transactionally with a clear operator hint, then creates
a partial unique index on user_id for exactly those rows. Historical terminal requests and
EXPORT rows do not prevent a new deletion.

The backend workstream reported final candidate verification with Maven BUILD SUCCESS:
31 tests passed, zero failures/errors/skips, including 29 deletion-specific tests and two roster
tests. All 76 Flyway migrations including V1083 applied to disposable PostgreSQL 16.16, with
two actual JPA/database tests covering lock orderings and duplicate insert contention while
allowing history, exports and another account. The disposable database was stopped cleanly.
Hosted integration CI is still pending the candidate's integration. This is **synthetic-only**
verification, not production or staging migration evidence. No migration or deployment was
applied to the user's actual environment.

**Operator preflight before deploying the candidate** (once it is in the frozen main revision):
run the following read-only check only in the intended, approved environment using appropriately
scoped access, first rehearsing it on synthetic staging. Keep output private; do not paste account IDs
or confidential erasure history into Git.

```sql
SELECT user_id, count(*)
FROM privacy_data_request
WHERE request_type = 'DELETION'
  AND status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
GROUP BY user_id
HAVING count(*) > 1;
```

A nonempty result is a **hold**, not permission to delete or cancel records. In-progress deletion
may already have irreversibly erased data. The operator must reconcile the ledger against the account
state, verified account-holder request, applicable retention and erasure history using existing approved
procedures, then repeat the check. Do not auto-repair or choose a winner from timestamps.
The migration deliberately stops without ledger modification when such duplicates exist; a runtime
check can still catch newly created duplicates after the operator's preflight. Recheck exact hosted CI,
migration/rollback plans and deployed service version at handoff before running any real migration.

## 8. Interim cross-client evidence checkpoint — 28 December 2026, 00:20 IST

This supplements the historical baselines above. Do not transfer earlier job results to current main.

- Observed main [7bdde84](https://github.com/ankitraj6767/nexora/commit/7bdde84db978e4f415115d1e0cabce512c292f9f):
  [CI 682](https://github.com/ankitraj6767/nexora/actions/runs/52155013949) pending,
  [direct API contract 428](https://github.com/ankitraj6767/nexora/actions/runs/52155014034) succeeded,
  [Deploy 541](https://github.com/ankitraj6767/nexora/actions/runs/52155013979) skipped.
  No deployment, real provider invocation or release capability activation was performed.
- The previous completed [CI 674 at 0a9a64f](https://github.com/ankitraj6767/nexora/actions/runs/52149165675)
  remained red overall. Exact successful jobs included full Java reactor/static and environment/route
  hygiene, PostgreSQL contract 100 classes / 288 executed tests without skips, live backend 29
  suites / 2,555 assertions, Creator Studio 21 browser tests, staff browser 64 actual passes / one
  known empty-fixture skip, Flutter 1,296 passes / one known skip and six host checks, APK 33.38 MiB,
  and six container checks. These belong to that revision only.
  Both public-browser jobs stopped before runtime on route/contract preflight, with the actual fix
  later integrated in [db3d880](https://github.com/ankitraj6767/nexora/commit/db3d880b500e2447ed64984044afdb5c487d8bf9);
  [CI 679](https://github.com/ankitraj6767/nexora/actions/runs/52153829830) was active at the preceding
  observation. The iOS exact unsigned artifact, fingerprint, test host build and simulator boot
  passed in CI 674, but exact-app installation hit its 45-second bound; there was no installed
  first-screen proof.
- Text-comment aggregate correctness: code-only post/direct-parent transition and account-erasure
  fixes are in main [9bb7f79](https://github.com/ankitraj6767/nexora/commit/9bb7f799e4c7c8e7e4816e336ba8e8ac714ea2fe).
  Actual local full 49/49, no skips/failures, with fresh PostgreSQL 16.16 through 89 migrations at
  V1096, including ten real parent/post-counter concurrency/lifecycle tests. No historical repair,
  real account erasure or schema change for the counter fix.
- GIF comments: sanitized animation, exact own READY attachment and visibility-gated rendition
  backend are integrated. Web [f8b1cec](https://github.com/ankitraj6767/nexora/commit/f8b1cecf15801f4a68466d0a0af6288349e4eb86)
  adds capability-gated composer/read/manual playback, targeted 46/46 synthetic tests with strict
  TypeScript/lint; native [7bdde84](https://github.com/ankitraj6767/nexora/commit/7bdde84db978e4f415115d1e0cabce512c292f9f)
  adds the owner/session-bound composer on the already integrated read/receipt flow, exact recovered
  87/87 adjacent tests, analyzer and localization checks. The explicit synthetic browser opt-in
  fixture exists but has not been executed successfully in a hosted positive configuration.
  Keep `NEXORA_GIF_COMMENTS_ENABLED=false`; verified installed-client parity, positive disposable
  media/storage playback, moderation/export/erasure and configured staging provider evidence remain
  separate gates.
- No current exact integrated all-green/freeze claim. Installed Android/iOS runtime, synthetic
  SMTP/push and video/provider fixtures, broader cross-client acceptance, signed stores, protected
  staging deployment/restore, measured load/capacity and legal/operator approval remain open as applicable.

## 9. Interim synthetic delivery fixture — 28 December 2026, 00:23 IST

- Actual local isolated delivery smoke passed **24/24 assertions**, zero failures, with process
  exit 0 and every fixture process stopped. This execution used the executable API artifact from
  [CI 674 at 0a9a64f](https://github.com/ankitraj6767/nexora/actions/runs/52149165675)
  (verified SHA-256 `d4af79a3bed4f6db23d2add5dec2176ab4d54b2a654938574734b2f708494d4f`),
  fresh PostgreSQL 16.16 with all 89 migrations through V1096, checksum-verified Redis 8
  (the planned hosted lane uses Redis 7), and immutable Mailpit 1.21.8 from the official image
  `sha256:b68fac5c01d90c31cd2dcabed60bec3ca0c9680dadac87c527c6a43c85e5b814`.
  All endpoints and recipients were disposable loopback fixtures; no actual provider credentials,
  real addresses, real device tokens, or deployed services were used.
- The guarded launcher and smoke use exact native responses and SMTP receipt from Mailpit, not
  log-mail fallback. Actual registration challenge delivery, both mock FCM and APNs HTTP sends,
  unauthenticated/malformed/foreign device refusals, idempotent registration, no raw device-token
  echo, explicit own unregister, provider-rejected token disablement, exact delivery ledger outcomes,
  default follow-email suppression and user push-preference suppression all passed.
- This proves the isolated mail/push transport and notification behavior on that exact artifact,
  not installed-device push delivery, real SMTP/FCM/APNs, password-reset-link transport, or a
  current hosted CI pass. The separate strict synthetic delivery lane is being integrated; retain
  the existing log-mail/SMS and OAuth lanes independently. Real provider credentials, live
  configured staging and device acceptance remain operator gates. No deployment or release
  activation occurred.

## 10. Current-source launch journey inventory — 29 December 2026, 00:57 IST

Source reviewed: [cfa430b](https://github.com/ankitraj6767/nexora/commit/cfa430bd11e1641002edae69d74462bf4a336e32).
This appendix updates the **specification inventory**, not the historical execution results in §2.
The following explicitly named browser journeys now exist in that source:

- Friends and followers: `apps/web/e2e/friendship-lifecycle.spec.ts` sends friend requests from
  visible profile controls, checks the persisted outgoing/incoming trays, accepts one request and
  declines another, and checks the resulting reciprocal friend lists through the native API.
  This is a browser specification for the request lifecycle, not an installed Flutter journey.
- Reporting and appeal: `apps/admin/e2e/report-appeal-lifecycle.spec.ts` covers report intake, an
  authorized warning and independent appeal review with a terminal outcome. It uses native API
  calls and controlled synthetic case setup as well as browser staff controls; it is not proof
  that the entire consumer report-to-appeal flow was performed through public-web or native UI.
- Notification read and navigation: `apps/web/e2e/notification-request-link.spec.ts`,
  `notification-community-invite.spec.ts` and `notification-event-links.spec.ts` cover a friend
  request, community invitation and event invitation/cancellation, respectively, with matching
  owned notification navigation. Each explicitly requires an isolated synthetic API fixture and
  skips an external browser/API target. A skipped job or case is not a pass.

These are source observations, not newly executed tests. This review does not establish a
successful exact-revision hosted browser run, installed Android or iOS runtime acceptance,
real-provider delivery, configured staging, measured load capacity or deployment readiness.
Retain the historical results in their original scope and record actual exact-revision
execution evidence separately before any launch or freeze decision.
