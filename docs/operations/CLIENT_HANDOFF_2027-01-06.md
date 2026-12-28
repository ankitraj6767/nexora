# Nexora — development freeze and client handoff

**Target:** development freeze on 31 December 2026 (IST); client delivery on 6 January 2027.
**Status:** work in progress, not launch approval. This checklist separates the coding milestone
from deployment and public-release evidence. Recheck every gate against the final freeze SHA;
a prior green run cannot certify a later commit.

## 1. Verified starting point (25 December 2026)

At the review, the `main` ref was
[`afaeaea05264e33afedc93c92d5f0647df66a756`](https://github.com/ankitraj6767/nexora/commit/afaeaea05264e33afedc93c92d5f0647df66a756)
(committed 23 December 2026).

| Check                                                                                                | Observed result                                                                                            |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [CI, run 471](https://github.com/ankitraj6767/nexora/actions/runs/51433476718)                       | 25 jobs succeeded; the PR-only API contract job skipped on the direct push.                                |
| [Direct-push API contract, run 219](https://github.com/ankitraj6767/nexora/actions/runs/51433476715) | Succeeded; separate from the skipped CI job.                                                               |
| [Deploy, run 332](https://github.com/ankitraj6767/nexora/actions/runs/51433476690)                   | Skipped; build, staging, staging browser and production jobs individually skipped. No deployment evidence. |

Green CI covered negative authorization, dependency scan, CodeQL (Java/Kotlin and JS/TS),
backend static checks and live-stack verification, six scanned container builds, Terraform,
load-script smoke, web bundle budgets, Chromium/mobile-web browser suites, staff console and
Creator Studio E2E, Flutter analyze/unit/widget tests, host feed-scroll performance, Android
debug APK/release size and native-layout checks, and an unsigned iOS simulator build artifact.

It did **not** prove physical-device E2E, launch of the exact iOS artifact, signed store builds,
provider delivery on real accounts, staging/production availability, disaster recovery with a
real staging snapshot, legal readiness, or load-test capacity. The repository has a main-push
Deploy workflow gated by the repository variable `AWS_DEPLOY_ROLE_ARN`; a historic skip is not
proof that current configuration or external integrations cannot deploy. The exact baseline's
31 check runs were all GitHub Actions (26 successful, five skipped); no external status was
reported. Check the configuration before changing main, and do not publish a mobile release
tag before the operator is ready.

### Interim checkpoint (26 December 2026, 01:25 IST)

[Current exact main 6d9a09c](https://github.com/ankitraj6767/nexora/commit/6d9a09c44087ee9c68a96a1fed3a13eedbcc965b)
has [CI 491 pending](https://github.com/ankitraj6767/nexora/actions/runs/51839592277),
[direct-push contract succeeded](https://github.com/ankitraj6767/nexora/actions/runs/51839592326),
and [Deploy skipped](https://github.com/ankitraj6767/nexora/actions/runs/51839593090).
[The interim traceability checkpoint](../MASTER_REQUIREMENTS_TRACEABILITY.md#interim-evidence-checkpoint--26-december-2026-0125-ist)
records the earlier exact CI 483 successful jobs and unresolved browser/Creator failures;
its staff-console job was still pending. No staging, production, signed release,
installed-native or external-provider result is implied. The final acceptance table below
remains untouched.

## 2. Coding milestone — full master requirements

The 100-section master requirements are the source of product scope. The
[requirements traceability matrix](../MASTER_REQUIREMENTS_TRACEABILITY.md) maps every numbered
section to current evidence, remaining work, and explicit later/conditional items. Sections 71–72
define the P0 first-launch floor; §43's complete screen set, §70 phases 3–6 and §100's final product
also require rich media, stories/reels, communities/pages/events, creators, heuristic discovery and
all four applications. These remain in the requested product workstream even when not P0.

Follow the [roadmap quality gate](../ROADMAP.md) and
[critical journeys](../testing/TEST_STRATEGY.md#10-critical-e2e-journeys). A feature is done only
when applicable UI, API, DB, authorization, validation, analytics, logs, failure states,
tests, accessibility, responsiveness, security and documentation (§74/93) are verified.

- [ ] **P0 backend and safety:** Auth, recovery, profiles, graph, posts/images, feed, reactions,
      comments, search, in-app notifications, messages, privacy, blocking, reporting, moderation,
      deletion/export, audit and retention. Verify explicit §52 denied operations and all effective
      visibility checks. Never weaken tests to pass.
- [ ] **P0 core web/native:** Register/onboard/recover, core social actions, settings, account
      deletion/export and the public outside-app guide. Verify loading, empty, retry, offline,
      permission failure and accessibility; no session loss, draft loss or fake completion.
- [ ] **P0 staff console:** Moderator queue, decision/reason, notice, independent appeal, role
      isolation, privacy-safe evidence, step-up and audit. Confirm deployment backup/monitoring and
      other external P0 gates separately with actual evidence.
- [ ] **P1/P2 full master product:** Complete rich post/composer/media, stories/reels, group
      messaging/presence/notifications, communities/pages/events, creator/business management,
      broad search, recommendation/analytics and the entire §43 screen set. Reassess GIF comments,
      consent-gated duration metrics, provider gates and native parity; verify non-happy states
      and restrained premium UI instead of simply counting screens.
- [ ] **Explicit later/conditional work:** Kafka/OpenSearch/Kubernetes/sharding/extraction,
      multi-region and load-driven scaling, creator revenue/payments/ads/marketplace post-PMF,
      voice/video calls/live streaming, E2EE and complex ML. Don't fake or unblock these through
      unsupported shortcuts. Scheduled posts and provider-gated translation exist in source;
      preserve implemented behavior without claiming unsupported activation.
- [ ] **Freeze:** Record exact commit SHA, CI/direct-push contract and artifact links, verified
      per-client journeys, changed migrations, open issues/capabilities, provider requirements and
      rollback instructions. No checkboxes move based on a draft branch or skipped check.

Open drafts at the starting review (not certified on current main): #35, #36, #37 passed their
own CI; #9, #16, #18 and #27 failed their own CI. Reconcile against current source and retain
only relevant implementation/test changes. In particular #36 adds public deletion guidance,
#35 mobile recovery guidance, and #37 fixes stale mobile people suggestions; none of those
draft checks alone establishes that the change is present in main.

## 3. Operator handoff, 1–6 January 2027

Follow the detailed [deployment guide](DEPLOYMENT.md), [disaster recovery](DISASTER_RECOVERY.md),
[runbooks](RUNBOOKS.md), [.env.example](../../.env.example) and
[mobile release guide](../../apps/mobile/README.md). Keep credentials/private evidence outside Git.

| Proposed window (IST) | Manual gate and evidence                                                                                                                                                                                                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 Jan                 | Confirm client acceptance scope, final main SHA, staging/production isolation, approved launch markets, and provider/store accounts. Configure repository variables, GitHub environment gates and private secrets; do not commit credentials.                                                |
| 2–3 Jan               | Deploy exact frozen revision to synthetic staging; confirm six image digests, migration order, smoke/readiness, browser journeys, real provider configuration, account deletion/cancellation and recovery. Run private synthetic restore drill; collect evidence without real customer data. |
| 4 Jan                 | Run supported-device smoke tests and signed internal mobile builds when accounts are ready; verify legal URLs, store configuration, release endpoints and disabled-capability behavior.                                                                                                      |
| 5 Jan                 | Resolve P0 failures or hold release; confirm rollback, client-facing acceptance checklist and production approval. Perform load tests if staging is ready; state only measured capacity.                                                                                                     |
| 6 Jan                 | Deliver source revision, deployment instructions, verified artifacts/results, known limitations and access handoff. Deploy/promote only after approval and applicable gates; observe smoke and the post-release watch window.                                                                |

The [deployment discipline](DEPLOYMENT.md#8-deploy-discipline) forbids routine production deploys
after 16:00 local or on Fridays and requires a separate approver. A handoff date is not an
App Store/Play review guarantee; signed-build availability and public listing are different gates.

### Migration preflight for the manual deployment

The verified source through V1084 included two additive indexes checked on disposable PostgreSQL
16; all 77 migrations applied from an empty synthetic database. No real data was migrated.
The dated follow-ups below record V1085 and V1086 separately.

- V1083 enforces one open deletion request per account. Before the migration, the authorized
  operator should check the duplicate count on a protected staging/target snapshot:

  ```sql
  SELECT count(*) AS accounts_with_multiple_open_deletions
  FROM (
      SELECT user_id
      FROM privacy_data_request
      WHERE request_type = 'DELETION'
        AND status IN ('RECEIVED', 'VERIFIED', 'IN_PROGRESS')
      GROUP BY user_id
      HAVING count(*) > 1
  ) AS duplicates;
  ```

  If nonzero, stop and reconcile the affected ledger rows against account state and the
  actual erasure history using authorized access. Do not automatically cancel a request,
  delete a row, or infer which one is safe. The migration itself fails transactionally
  before changing any ledger rows.

- V1084 adds the stable messaging-history keyset index on the partitioned parent, including
  unsent tombstones. PostgreSQL cannot create this parent index concurrently. Schedule
  the ordinary migration maintenance window; measure lock/scan duration and disk usage on
  representative protected staging data before applying it to the target. Synthetic empty
  database timing is not a production duration estimate.

- **V1085 follow-up, 26 December 2026 (IST).** The migration is present in main at source
  `0cdc3999bb19840a78a4095d1b4752f3af6d32ee` and verified in snapshot
  `534af2adc9fb495ee654341fbe3af9a28e340314`; exact migration blob
  `06c1ceeff94472406b337ad135e54a9e14e31cb1`.
  It adds nullable `send_fingerprint`, `send_delivered` and `send_request_id` columns and
  a client-correlation lookup index, plus a partial unique receipt index on
  `(conversation_id, sender_id, client_id)` where `send_fingerprint IS NOT NULL`.
  The backend workstream verified all 78 migrations on a fresh disposable PostgreSQL database
  and a separate upgrade from V1084. Two deliberately duplicated historical correlation rows
  in the synthetic upgrade fixture both survived with null receipt columns; no old correlation
  was deduplicated, reconstructed, or backfilled. The targeted backend suite passed 37/37.
  A new exact keyed send can replay its existing receipt; legacy or cleared receipts and changed,
  edited, hidden, unsent or rejoined contexts require conflict review rather than inventing
  a receipt or creating another message. No production migration or deployment was performed.
  Before manual deployment, review the exact migration on a protected representative staging
  snapshot, measure disk/index-build duration and locking, plan the maintenance window and
  rollback/restore evidence with the authorized operator. Both indexes use ordinary
  `CREATE INDEX` on the partitioned table; synthetic timing is not a production capacity estimate.
  Do not automatically repair legacy duplicates or infer a receipt from correlation IDs.
  Keep `NEXORA_KEYED_MESSAGE_REPLAY_ENABLED` false (its safe default) until V1085 is applied
  and **all** API/realtime replicas run compatible code. Verify the startup schema/index
  capability on the application-role database connection; after the compatible rollout, the
  authorized operator may enable the flag and restart the relevant replicas. Check
  `GET /api/v1/meta/config` reports `capabilities.keyedMessageReplay: true` before relying
  on replay; absent or false keeps clients in status-review-only mode. This is a manual
  rollout gate, not automatic enablement by schema migration.

- **V1086 follow-up, 26 December 2026 (IST).** Exact migration blob
  `898abe562fc02fcab8f80bec792402bf1edcd4bb` adds the partial
  `communities_invite_pending_keyset_idx` on
  `(invitee_id, created_at DESC, id DESC)` for `state = 'PENDING'`.
  The old timestamp index is retained; there is no update, deduplication or backfill of
  historical invitations. On disposable PostgreSQL, an upgrade from V1085 (78 migrations)
  preserved the exact count and signature of 3,000 tied synthetic pending and terminal
  rows, and the new index was valid and ready. An independent fresh database applied all
  79 migrations through V1086. Local query plans changed from a top-N sort to use the
  composite index for the first and continuation pages; this is not a production
  scalability or latency claim.
  The authorized operator should assess the ordinary `CREATE INDEX` build's lock,
  storage and write overhead on representative protected staging data and plan a
  maintenance window. Review rollback separately: if appropriate, remove only the new
  index under an approved plan, preserving existing rows and older indexes; do not roll
  back or delete invitation history to repair an index issue. No production migration
  was applied.
  The related invitation list and pending-count gate scans at most 1,000 raw owner-pending
  candidate rows to exclude unavailable communities and inviter relationships before
  presentation; if an exact count or tray result cannot be determined within the bound,
  it reports dependency unavailable instead of guessing. Verify retention of the prior
  known badge and clear retry behavior under that condition; this is not an invitation
  limit or a claim that large inboxes always return a complete count.

### Bookmark compatibility gate for the manual rollout

- **26 December 2026 (IST).** The existing `PUT /api/v1/posts/{postId}/bookmark`
  request supports the additive, optional boolean `preserveExisting`.
  With `true` and an omitted or null collection, the compatible backend keeps an
  existing own bookmark's collection and saved time; if absent, it creates a
  bookmark in the default collection. With `false` or absent, the legacy behavior
  for an intentional collection move is unchanged. The existing success response
  and `DELETE` contract are unchanged. The workstreams reported 21/21 targeted
  backend tests, 51/51 targeted web tests and the generated contract check passed
  on synthetic inputs; hosted integrated verification remains a separate gate.
- **Backend first:** before enabling or serving clients that rely on preservation,
  verify every API replica runs the compatible request handling. An older backend
  may ignore the optional field and perform the legacy collection move. Do not
  fall back to a legacy request when preservation was requested. During the
  authorized manual staging check, verify an existing nondefault bookmark retains
  its collection and saved time, an absent bookmark becomes a default save, and a
  deliberate legacy move still works. Do not infer these results from a successful
  HTTP status alone. This is a compatibility sequence, not a production migration
  or deployment performed by the coding workstream.

### V1087 keyed personal text creation compatibility gate

- **26 December 2026 (IST).** The additive `V1087__keyed_text_post_create.sql`
  migration creates the new `posts_text_create_receipt` table with an
  owner/key primary key, expiry index and digest length constraints. Exact migration
  blob `48f8b9fff1979431a645de4bb89b8e67e190babe`. It does
  not rewrite or backfill existing posts, generic idempotency receipts or
  post content. Review migration shape, ordinary index/storage impact,
  backup/restore and erasure/retention behavior on protected staging before
  any approved production change; do not drop duplicate history or recreate
  posts during rollback. No production migration or flag change has been made.
- **Default off and backend first:** leave
  `NEXORA_KEYED_TEXT_POST_CREATE_ENABLED=false` (the default) until V1087 is
  applied, the expected schema is valid, and every API replica is compatible.
  The startup capability checks the receipt-table shape and valid required
  indexes; the API exposes `capabilities.keyedTextPostCreate` through
  `GET /api/v1/meta/config`. Missing or false means clients remain
  review-only, not that the normal post route is a safe fallback. Only an
  authorized operator may enable and restart the compatible API after
  those checks; confirm the capability on every serving replica before
  distributing or enabling a client that relies on it.
- The separate personal text endpoint `POST /api/v1/posts/create-once`
  has a 24-hour immutable owner/key window measured from UUIDv7 issue time
  (at most five minutes future skew). Changed or absent original content
  cannot be replayed as a replacement; the old key expires even if its
  receipt is purged. Verify a single unchanged request/replay returns the
  original exact post, different/edited/removed content is review-only,
  expired keys cannot create a replacement, and other compose contexts
  cannot use this route. Do not automatically repeat the request or use a
  new key after uncertainty.
- The bounded worker removes at most 500 expired receipts per default
  one-minute run. Retention and owner erasure must dispose of receipt
  metadata; exports include retained own IDs/date only, not request bodies,
  digest or cached response data. Verify representative growth, backlog
  and current erasure/export behavior in the authorized staging environment.
  Disposable PostgreSQL verification reported 32/32 targeted tests plus 3/3 independent
  fresh-database tests; the upgrade from V1086 applied one migration and fresh setup
  applied all 80. Same-key concurrent writes produced one post, receipt and outbox;
  rollback, expiry cleanup, owner export and erasure were covered. This is synthetic
  evidence only. Monitor cleanup backlog and review cadence under representative load;
  no universal retention SLA is inferred. Hosted exact-source and external operator
  runtime qualification remain necessary; this note is not release approval.

### V1088 own blocked-account paging gate

- **26 December 2026 (IST).** The additive
  `V1088__own_block_list_keyset.sql` migration (exact blob
  `3ed8a55242c63fe10e79c84aade84f9b558e2af9`) adds an index for the
  caller's outgoing block history ordered by timestamp and target UUID.
  Existing indexes and rows are retained; no history rewrite, backfill or
  deletion is required. Disposable PostgreSQL verified 23/23 upgrade-suite
  tests, one upgrade migration from V1087, and an independent fresh setup
  through all 81 migrations with 2/2 database tests. Natural plans used
  the new index without a sort for the first and continuation pages on a
  3,000-row synthetic fixture with ANALYZE; this is not a real workload
  benchmark, capacity or latency claim.
- Assess ordinary index build write-lock window, storage and ongoing write
  overhead on protected staging before an authorized migration. Preserve
  existing index and block history under any approved rollback; do not
  release or delete blocks to repair an index issue. No production migration
  or actual block action was performed.
- The existing bare-array `GET /api/v1/graph/blocks` now accepts optional
  `before`/ `beforeId` keyset continuation, with unchanged first-page
  default and maximum. Verify compatible API replicas before clients rely
  on it; an older server ignoring the new cursor must not be interpreted as
  progress or a complete list. Preserve the exact native timestamp and
  UUID tie boundary internally, do not expose the own relationship cursor
  in browser URLs or logs, and never guess incoming blocks, profile names
  or absence from a bounded page. The owner still has a usable unblock
  control even if profile identity is withheld. Use explicit review after
  an uncertain owner action, not automatic repetition. Hosted integrated
  verification and operator staging acceptance remain separate.

### V1089 community quarantine provenance — inactive stage 1

- **27 December 2026 (IST).** Integrated additive migration
  `V1089__community_quarantine_provenance.sql` (exact blob
  `e1d1f4ea7c70cd97440c6514b539de26a7c8d884`) introduces nullable active
  decision/expiry markers and constrained community quarantine receipt rows
  recording application, duration and eventual `REVERSED` or `EXPIRED`
  end reason. A nullable moderation enforcement-version marker separates
  later explicitly supported decisions from legacy rows. Existing indefinite
  quarantines and prior decisions are retained without approval eligibility
  or a historical backfill. The receipt records its case/community relationship,
  not copied owner or reviewer identifiers; moderation retains its own authority.
- Disposable PostgreSQL verified one upgrade migration from V1088, independent
  fresh application through all 82 migrations and 5/5 provenance database tests.
  These are synthetic stage-1 results, not a production migration, live staff
  decision, or completed quarantine/reversal/expiry feature.
- This integration is **inactive infrastructure only**. Do not expose, enable,
  or claim the staff quarantine workflow before the remaining enforcement and
  role/independent-approval stages are integrated, exact hosted tests pass and
  the operator explicitly qualifies the rollout. This stage alone provides no
  new API capability. Review ordinary DDL/index build locks, storage and
  constraints on protected staging with authorized backup/rollback evidence;
  preserve legacy rows and durable provenance. Do not release or reclassify
  historical quarantines to repair a migration. No production activation or
  migration has been performed.

### V1090 community discovery and read-time expiry — inactive stage 2

- **27 December 2026 (IST).** Integrated additive
  `V1090__community_discovery_current_keyset.sql` (exact blob
  `5825dc1b491302106f3c20542f1495a4e86f2cc8`) adds an ordered
  `(member_count DESC, id DESC)` index for live `PUBLIC` and `RESTRICTED`
  discovery candidates, retaining the old indexes. The index itself does
  not grant visibility: the native query still checks current eligibility,
  including quarantine expiry and the existing admission rules. No row
  rewrite or backfill is required. On disposable PostgreSQL, an independent
  fresh setup applied all 83 migrations, the V1089-to-V1090 upgrade applied
  one migration and the stage-2a related synthetic suite passed 39/39.
  A 20,000-row synthetic EXPLAIN fixture used the new ordered index without
  a sort (35 buffers for a 31-row page versus 464 in the prior scan/sort
  plan); this is not a production latency, throughput or capacity benchmark.
- The separate integrated stage-2b checks passed 37/37 synthetic tests,
  including actual PostgreSQL admission and community post/held-content
  current-state tests. Discovery, search, profile, invite, cached
  recommendation and staff reads already use the stage-2a current gates.
  Read-time eligibility is based on the actual expiry, independent of the
  cleanup worker finishing a backlog; legacy indefinite quarantines remain
  indefinite. The cleanup worker has a bounded 500-row batch and default
  `PT1M` initial delay and cadence via
  `nexora.workers.community-quarantine-expiry-initial-delay` and
  `nexora.workers.community-quarantine-expiry-interval`. Monitor backlog,
  operator clock and storage under protected staging; no universal cleanup
  or retention SLA is inferred.
- Assess ordinary index build locking, storage and write overhead in the
  authorized migration window; preserve the existing index and historical
  decision/receipt data. Stages 1 and 2 do **not** enable the new staff
  quarantine enforcement/independent-approval workflow. That requires the
  remaining stage-3 implementation, explicit capability qualification,
  exact hosted and operator acceptance before any manual activation. No
  production migration, flag activation or actual staff action was performed.

### Community quarantine stage 3 — implemented, capability held off

- **27 December 2026 (IST).** [Stage 3 at 42dd6f8](https://github.com/ankitraj6767/nexora/commit/42dd6f8)
  passed 149/149 targeted synthetic tests, including four actual PostgreSQL quarantine
  decision tests; [primary-role protection at 1b6a3ab](https://github.com/ankitraj6767/nexora/commit/1b6a3ab)
  passed 134/134 including six actual PostgreSQL authority-ordering tests. These are isolated
  test results, not deployed behavior or release approval.
- The checked-in support class reads `NEXORA_COMMUNITY_QUARANTINE_ENABLED` with default
  `false`. It verifies the required V1089 provenance/receipt constraints and indexes and
  the V1090 discovery index at startup; a configured
  `nexora.datasource.replica.url` also prevents capability availability. An absent or
  failed schema check leaves it unavailable. Keep the flag **false** for release until
  all primary-only compatible API replicas, current authority, moderation, notices,
  redress and owner lifecycle prerequisites are independently qualified.
- The feature uses existing moderation endpoints; the new independent approval requires
  current distinct authorized staff, `TRUST_SAFETY_ADMIN`, and the allowed temporary
  durations of 86,400 or 604,800 seconds without a strike. The owner notice, appeal and
  read-time expiry remain subject to their existing authority rules; flag-off does not
  erase retained decisions or disable existing appeal/expiry behavior.
- **DO NOT ENABLE:** member-specific quarantine notice, owner remediation/transfer,
  public community reporting, erasure-successor redress and marker browse acceptance
  remain incomplete or unqualified. Rollout and enablement require a separate authorized
  decision, exact hosted evidence, staging with synthetic identities, and deliberate
  configuration review and restart. No production migration, flag activation, actual
  staff decision or deployment was performed here.

### V1091 community quarantine notices — backend support, capability still held off

- **27 December 2026 (IST).** Integrated additive
  `V1091__community_quarantine_notices.sql` (exact blob
  `60c85aff55bcafcec52a8e19711bda8376fd9f3c`) adds nullable constrained public reason
  codes to the active community and retained decision receipt, plus bounded private owner
  explanation/remediation to the moderation decision and enforcement. Existing provenance,
  no-op history and legacy redress/expiry are preserved; there is no fabricated reason,
  historical explanation or data backfill.
- Disposable PostgreSQL verification at [cfd7147](https://github.com/ankitraj6767/nexora/commit/cfd7147):
  all 84 migrations applied on fresh storage, an additive upgrade passed, upgraded strict
  tests 193/193 and fresh PostgreSQL 16/16; the broader registered strict floor is 84 classes /
  220 tests. This is synthetic evidence, not a production migration.
- For newly issued quarantine decisions, the backend now exposes only bounded public reason
  and expiry to an eligible current active non-banned member. The own enforcement explanation
  and remediation are separate private fields; independent confirmation binds the exact
  issued reason/text/duration. Existing rows without those fields remain truthfully absent,
  and authorized appeal and expiry history must not depend on feature activation.
- Startup capability proof now also requires V1091. Assess the ordinary additive table
  alterations and constraint-validation lock/storage impact in the authorized migration
  window; do not invent old notices or rewrite decision history if a review is needed.
- V1091 closes backend support for new notice records, **not** the full product or rollout.
  Keep `NEXORA_COMMUNITY_QUARANTINE_ENABLED=false` while member banner, owner remediation/
  appeal presentation, staff issuance/confirmation UI, successor erasure/redress and
  public community reporting are not fully implemented and qualified on the exact hosted
  revision. Do not enable solely because the migration or synthetic backend suite passed.
  No real account/staff decision, production migration, flag activation or deployment
  was performed.

### V1092 stable community rule numbering — coordinated backend rollout required

- **27 December 2026 (IST).** Integrated additive
  `V1092__community_rule_highwater.sql` (exact blob
  `5e283a3ca7ffeed5d1f51708ba9ad601df63a5ad`) seeds each community's rule high-water
  mark from the maximum **surviving** rule number, or zero for an empty collection.
  Existing rule IDs and sort-order numbers are not rewritten. Numbers deleted before
  this migration cannot be reconstructed; stable non-reuse applies from the compatible
  rollout onward.
- Disposable PostgreSQL evidence at [041ab0a](https://github.com/ankitraj6767/nexora/commit/041ab0a):
  fresh 85 migrations and fresh PostgreSQL tests 4/4 passed; additive upgrade and focused
  strict suite 61/61 passed. Seeded surviving rules numbered 2 and 17 retained their IDs
  and numbers with high-water 17; empty scope initialized to zero. No live migration
  or real rule mutation was performed.
- The existing maximum of 20 active rules is unchanged. Exhausted stable numbering at
  32,767 returns native 400 `VALIDATION_FAILED`, field `rules`, detail code
  `NUMBER_EXHAUSTED`; do not reset the high-water mark or guess a deleted number.
  Existing current owner/manager authority remains required.
- Coordinate an authorized maintenance window: **freeze community rule writes throughout
  mixed old/new replica rollout**, apply and verify V1092, confirm all writing API
  replicas use the compatible serialization/number allocation, then independently
  qualify writes before removing the freeze. Review migration lock and storage impact;
  do not rewrite historical rule IDs or activate unrelated capabilities.

### V1093 account erasure preserves replies other people wrote

- **27 December 2026 (IST).** `V1093__comment_erasure_preserve_replies.sql` (exact blob
  `348881f74136a055d610ffda078c2fa302a157a4`) replaces cascading deletion of child
  comments with a foreign key that clears the direct parent reference when that parent
  is physically erased. Other authors' comment rows and their own archive remain.
  Depth is retained, and a missing parent or root is withheld by ordinary reader
  ancestry checks; no orphan becomes a top-level comment. The export omits an
  absent root reference rather than reconstructing its identity.
- Disposable PostgreSQL 16.16: fresh 86 migrations and one additive upgrade from
  V1092 both passed. The focused strict 7/7 suite includes two real database
  regressions for erasing a root or middle comment, withholding its descendants
  from ordinary thread/direct readers, preserving other authors' own export,
  and rejecting a new invalid parent. No real account erasure was performed.
- Before the authorized migration, check the existing root invariant with a
  read-only aggregate:
  `SELECT count(*) FROM comments_comment WHERE depth=0 AND root_comment_id IS NOT NULL;`
  A nonzero result requires operator investigation; do not automatically rewrite
  records. Review the table/foreign-key constraint validation and lock duration in
  staging, and coordinate the migration before enabling compatible erasure/export
  processes on all backend replicas. Keep destructive erasure work paused
  during an incompatible rollout. Restoring the former cascading FK would not
  recover old deleted rows and would reintroduce data loss; do not blindly roll
  back to it. Historical replies already removed are not reconstructed, and
  aggregate comment counters are a separate verification concern.

### V1094 additive page timeline keyset index

- **27 December 2026 (IST).** [0123f9b6](https://github.com/ankitraj6767/nexora/commit/0123f9b6da05456b1ec5a0ef05980c7658e8d241)
  integrates `V1094__page_timeline_keyset.sql` (exact blob
  `ec0abd4f3e94b950febbf85178184901c02cb5a6`) and an additive signed-cursor
  page timeline route. The older timestamp route and prior index remain.
  Fresh 87 migrations and the real PostgreSQL tests 4/4 passed; the additive
  upgrade from V1093 retained the synthetic row and both valid indexes,
  and the focused upgraded suite passed 26/26.
- The synthetic tied-timestamp plan supports a bounded complete timestamp/UUID
  keyset seek, not a production latency or capacity claim. The new endpoint never
  returns private page operator IDs or a false end: a bounded scan unable to
  establish a visible boundary returns explicit unavailable.
- During the authorized migration window, assess ordinary index build write locks,
  storage and index maintenance overhead on the staging workload; do not drop
  the retained legacy index as a shortcut. Verify every API replica and the new
  client route before the manual release. No live migration or deployment occurred.

### V1095 GIF comments — backend and guarded clients, write capability held off

- **27 December 2026 (IST).** Additive `V1095__comment_gif_attachment.sql`
  (exact blob `8b73de706b604f929189c964510b01fea8d0ff08`) adds a nullable immutable
  comment GIF reference and partial unique index. Existing text comments have no
  GIF reference; no historical backfill or data rewrite is performed. Fresh
  disposable PostgreSQL 16.16 validated all 88 migrations. Sequential V1094→V1095
  applied exactly one migration and retained the exact synthetic legacy text row.
  The upgraded focused strict suite passed 49/49, including three real GIF comment
  tests and prior account erasure/reader/media/permission regressions; independent
  fresh-database GIF and erasure tests passed 5/5.
- [5ba100](https://github.com/ankitraj6767/nexora/commit/5ba100bd1e6f1914ea992fa7d1893db0e840a30b)
  also implements bounded sanitized GIF animation re-encoding: generated synthetic
  multi-frame pixels, timing, disposal, loop and transparency verified, arbitrary
  metadata stripped. Static thumbnails remain available. Previously flattened
  GIF assets have no valid animated original and are not accepted for GIF comments;
  their missing historic frames cannot be reconstructed.
- **Client implementation, 28 December 2026 (IST).** Web
  [f8b1cec](https://github.com/ankitraj6767/nexora/commit/f8b1cecf15801f4a68466d0a0af6288349e4eb86)
  has the gated own-GIF composer, exact receipts and authorized static/manual animation
  (46 focused tests, strict TypeScript/lint). Native
  [7bdde84](https://github.com/ankitraj6767/nexora/commit/7bdde84db978e4f415115d1e0cabce512c292f9f)
  integrates current owner/session-bound composer, safe read and exact write receipts
  (87 adjacent tests, analyzer and localization). The browser positive synthetic
  opt-in fixture requires explicit loopback media configuration; its discovery is
  not a passed hosted execution. No real media/provider, installed Android/iOS runtime
  or compatibility qualification is asserted. The product capability remains disabled.
- **Positive isolated backend evidence, 28 December 2026 (IST).** The verified CI 692 API JAR
  (source `01bfb09bd1a384b1dbc098701bb613f0b2a3ffbd`) with fresh PostgreSQL 16.16 / 89 migrations,
  Redis 8 and a private local S3Proxy 4.4.0 stand-in passed 39/39 checks. Actual signed upload
  rejected altered lengths/types; an exact original synthetic GIF was processed READY, owner
  GIF-only creation returned 201, foreign/duplicate attachment were refused, and fresh thread
  read returned exactly that comment. Actual signed rendition GETs decoded the two original
  pixel frames and 160/240 ms durations exactly, plus a one-frame thumbnail; unsigned requests
  were denied by the stand-in. The opt-in was local and ephemeral only, and fixture data/logs
  were removed. The browser positive test could not run locally (repository MinIO sandbox
  startup denied; pinned Chromium unavailable). These results are not browser/manual
  animation playback, installed-device, real storage or provider qualification.
- **Keep `NEXORA_GIF_COMMENTS_ENABLED=false`.** The switch is independent of
  optional provider search and defaults off; explicit opt-in also requires verified
  real V1095 column/index at startup. Apply migrations in order, assess ordinary
  column/index build lock/storage during the authorized staging window, and ensure
  every writing API replica and supported client understands optional GIF receipts
  and GIF-only comments before enabling. Prove real configured media scanning,
  storage, upload and optional provider round trips, reduced-motion rendering,
  web/native comment/reply, moderation and own archive/erasure before release.
  No deployment, credential use, real GIF import or capability activation was performed.
- The write switch can remain off without disabling eligible existing GIF reads.
  Comment media uses exact own attachment and current visibility; a GIF withheld
  from this viewer, an unrevealed collapsed comment, missing ancestry or a sensitive
  interstitial receives no signed URL.
  A deleted comment releases its exact attachment, and own archive retains the
  original own reference. The ordinary reader gate and other authors' surviving
  rows from V1093 remain unchanged. Staff case media requires its existing
  permission and exact available attachment, not an unverified external image.

### Video and reel pipeline — synthetic backend qualification only

- **28 December 2026 (IST).** The isolated native video/reel API + storage fixture passed 90/90
  checks on the checksum-verified CI 692 artifact, fresh PostgreSQL 16.16 (89 migrations),
  Redis 8 and a private S3Proxy 4.4.0 loopback stand-in. It used the repository's exact
  pinned AMD64 FFmpeg/FFprobe `n8.1.2-50-g1a748fe2cd-20260831` build, required transcoder,
  single-worker and usual timeout/segment settings. Three unique assets from an original
  generated silent 854×480, 3-second fixture completed the actual worker and READY projection.
- Signed upload, poster, non-upscaled 360p/480p HLS playlists, VOD completion, signed segment
  redirects, private actual MPEG-TS fetches, metadata removal and complete decoding with
  the pinned FFmpeg were verified. Altered signatures and unsigned storage requests were
  refused. The native video post and public/friends reel with canonical companion post
  receipts correlated; a nonfriend could read/list only the public reel, with FRIENDS reel
  and companion refused. Synthetic fixture services stopped and private data/media/logs
  were removed.
- The silent encoded streams contain only video, while the master currently advertises AAC.
  Treat accurate codec signaling as a separate audit; no browser failure or successful
  web/native playback was inferred. The local proof is not container ARM64/runtime,
  real MinIO/AWS, configured malware scanning, browser/device playback or external provider
  qualification. Complete those authorized staging/installation gates before release.

### V1097 HLS codec metadata — exact new renditions, legacy unknown

- **28 December 2026 (IST).** Additive `V1097__media_hls_codec_metadata.sql`
  (blob `6d4d3a3a77cfc066cbbba85788fecd4477f01369`) adds a nullable, constrained codec
  metadata field for the existing HLS rendition rows. Fresh disposable PostgreSQL 16.16
  applied 90 migrations; V1096→V1097 applied exactly one, preserving the synthetic prior HLS
  row unchanged with the new value null and validating the grammar and HLS-only constraint.
  The focused Maven suite was 49/49, including two real PostgreSQL tests.
- The prior native audit found inaccurate codec declarations in five of six generated
  renditions. The corrected compiled API and actual pinned FFmpeg worker passed 79/79
  isolated checks plus six persisted metadata rows. All six signed emitted segments matched
  the manifest's actual AVC profile/constraint/level bytes and audio presence; no AAC is
  advertised for video-only renditions. The encode-time probe is bounded, operates only on
  generated local TS data, and never scans storage during playback. Ambiguous metadata and
  legacy rows omit the optional CODECS attribute; existing media bytes are not reconstructed
  or rewritten. Caption behavior and API/DTO routes are unchanged.
- Apply migrations in order before compatible API/worker rollout; assess the ordinary
  ALTER TABLE / CHECK validation lock and scan impact in protected staging, with backup
  and maintenance planning. Mixed-version old workers can still produce null metadata,
  so complete replica rollout before treating new rendition records as uniformly verified.
  Local synthetic evidence does not establish browser/installed-device playback, ARM64,
  real media/scanner/provider or production migration/deployment.

### V1096 reviewer wellbeing preferences — own generation and coordinated rollout

- **27 December 2026 (IST).** `V1096__moderation_wellbeing_optout_generation.sql`
  (exact blob `8b481dba74297c495a711e8e1f1c465e9ae28c7f`) adds a non-null unique
  preference generation to existing reviewer-category rows. Disposable PostgreSQL
  16.16 fresh 89 migrations and the focused strict suite 8/8 passed; the sequential
  V1095→V1096 upgrade applied exactly one migration, retained the synthetic existing
  temporary/indefinite category, creation and expiry values, generated distinct
  immutable IDs and verified the unique index. No real staff preference was read
  or changed.
- The existing reviewer self-only permission is enforced on list/opt-out/exact
  opt-in. New choices are indefinite; an already active temporary choice retains
  its expiry. Removal names the exact current preference generation, so a stale
  request cannot remove a later opt-out. There is no manager-facing list, performance
  signal or automatic case release. Existing claim and preference mutation
  serialization is reviewer-scoped.
- Plan the ordinary migration window in staging with an appropriate backup and
  independently verified restore procedure. The generated UUID default needs
  values for existing rows; assess table rewrite/lock duration, index storage and
  write impact. Coordinate compatible staff API replicas and claim processing
  before exposing the preference controls; avoid mixed-version writes bypassing
  the current reviewer serialization. No production migration or deployment
  occurred.

### Code-only comment aggregate erasure consistency

- **27 December 2026 (IST).** The focused PostgreSQL/JPA regression proved
  that physical account erasure previously left the post's comment aggregate
  inflated. The corrected path uses only the actual deleted own live PUBLISHED
  rows for atomic post deltas within the erasure transaction, preserves other
  authors' V1093 orphan rows, and keeps the existing aggregate semantics
  (not a viewer-visible count or a historical recount). The post ORM mapping
  cannot overwrite concurrent comment-count changes from a stale entity edit.
- A shared transaction-scoped **per-post** writer lock covers current comment
  creation, state/content mutations and erasure; it rechecks the current actor
  and comment authority after waiting. Erasure locks discovered post IDs in
  deterministic order and rolls back if an unexpected post appears, so the
  existing deletion worker can safely retry. Disposable PostgreSQL through
  V1096: focused strict 41/41 and merged Creator/GIF/counter 13/13 passed.
  Six real database tests include both previous same-row delete/erasure lock
  orders, concurrent distinct writes, exact repeat/rollback and stale ORM edit.
- The follow-up direct-parent aggregate correction uses the same writer lock.
  Actual PUBLISHED creation and approval increment the surviving live direct parent;
  actual re-hold, hide, deletion and physical erasure decrement it exactly once.
  Held, hidden and already soft-deleted children do not decrement again. Erased or
  soft-deleted parents are not revived. The parent ORM mapping cannot overwrite
  atomic reply-count changes from a stale entity edit. On a fresh disposable
  PostgreSQL 16.16 database, all 89 migrations through V1096 applied and the focused
  full 49/49 suite passed, including four direct-parent and six post-counter
  database regressions, existing GIF/orphan/privacy and architecture checks.
- **Coordinate compatible writers before running account erasure.** Pause
  deletion workers and comment mutation traffic during a mixed old/new
  backend rollout; confirm all writing API replicas and worker processes
  run the compatible per-post lock before resuming. Review contention on
  heavily active posts in authorized staging/load gates; no global scale claim.
  No new schema migration, live erasure or historical counter repair was
  performed. These aggregates are not viewer-visible counts or historical repairs.

### Synthetic mail and push delivery — local qualification only

- **28 December 2026 (IST).** Local guarded delivery smoke completed 24/24 assertions,
  process exit 0, on exact CI 674 executable artifact at
  [0a9a64f](https://github.com/ankitraj6767/nexora/commit/0a9a64f01f2fb347de74163890276bf71b1fbf81)
  with a fresh disposable PostgreSQL 16.16 database (all 89 migrations through V1096),
  Redis 8 and the pinned official Mailpit 1.21.8 image binary plus local FCM/APNs
  stand-ins. The exact synthetic SMTP challenge, both push HTTP calls, own-device
  receipts/refusals, provider-rejected-token disablement, ledger results and recipient
  preference suppression were verified. No real mail, push or account data was used.
- The normal hosted verification lane must exercise the same exact current artifact and
  separate disposable services, without substituting a skipped provider fixture for
  evidence or replacing the existing log-mail/SMS and OAuth lanes. Local Redis 8
  evidence is not a hosted Redis 7 result. Test actual password-reset-link and phone
  recovery transport as appropriate; preserve external delivery/installed-device gates.
- **Do not infer real delivery from the fixture.** During the manual staging window
  configure authorized SMTP, SMS, FCM/APNs credentials and app associations through
  the chosen secret system. Test real authorized staging accounts/devices, permission,
  opt-out and critical alerts, retry/backoff/dead-token handling, recovery links,
  retention and failure observability before an approved launch. Never use production
  credentials or real recipients in synthetic CI. No provider activation or deployment
  occurred.

### External dependencies that cannot be closed by coding alone

- AWS or chosen deployment environment, separate data stores, object storage, private secrets,
  DNS/TLS, monitoring and backups; configure and verify the appropriate environment explicitly.
- SMTP/SES email; FCM/APNs push, Google/Apple OAuth, SMS/DLT and GIF provider only if those
  capabilities are included and configured. Real provider round-trips require staging credentials.
- Staff WebAuthn: configure `NEXORA_WEBAUTHN_ORIGINS` with the **exact HTTPS origin**
  of the deployed admin console as well as the account-security enrollment origin, and
  `NEXORA_WEBAUTHN_RP_ID` with a valid RP ID shared by enrollment and sign-in (the
  origin's registrable domain or an allowed domain suffix). Do not use wildcards or widen
  default origins. The staff browser fixture may explicitly allow `http://localhost:3201`
  alongside local web origins 3000/3100; this is isolated synthetic CI configuration, not
  a production origin. Staff enroll a passkey in Nexora account security, then use their
  registered credential with required user verification during the admin password/MFA
  flow. A globally enabled WebAuthn capability does not authorize an unlisted origin;
  TOTP and recovery codes do not satisfy hardware-required staff roles. Before manual
  rollout, verify the exact origins, role policy, enrollment/sign-in and supported
  authenticators in staging. Do not export credentials or log challenge responses.
- Creator Studio WebAuthn: also explicitly include the deployed Studio's exact HTTPS
  origin in `NEXORA_WEBAUTHN_ORIGINS`, and use a valid RP ID shared by that origin and
  credential enrollment. The hosted synthetic Studio fixture can add
  `http://localhost:3301` to its job-only origin list; this is not a default or a production
  origin. Studio's pending-MFA credential stays in its separate server-side cookie, and
  the ordinary Studio session cookie contract is unchanged. Verify the real available
  enrollment and sign-in ceremony, required user verification and role eligibility in
  staging before manual rollout; the new virtual-authenticator browser witness still
  requires exact hosted qualification. Do not widen allowed origins or disclose credentials.
- Real malware scanner in staging/production; do not substitute the local noop provider.
- Web export downloads: configure `NEXORA_EXPORT_DOWNLOAD_ORIGIN` on the web process as
  the exact trusted private storage **HTTPS origin** (no path, user information, or query)
  for a custom S3-compatible endpoint. Without an override, configure the web process with
  the matching `NEXORA_S3_BUCKET_EXPORTS` and `NEXORA_S3_REGION` for its expected AWS
  bucket/region endpoint. Set `NEXORA_WEB_ORIGIN` to the production HTTPS origin; HTTP
  download origins are accepted only for the known isolated loopback development setup
  (loopback web origin, or loopback API if no web origin is configured). Fail closed on a
  different origin. Do not store or log signed archive URLs or provider credentials.
- Android upload keys/Play service account; iOS signing/team/App Store Connect; production API,
  realtime and web endpoints. Internal builds and store approvals are not interchangeable.
- [Legal review](../security/LEGAL_REVIEW.md) and [privacy-model gates](../security/PRIVACY_MODEL.md):
  do not claim legal compliance or enable blocked markets/minor accounts without approval.
- S1–S3 and other [staging load tests](../testing/TEST_STRATEGY.md#11-load-tests) have no committed
  capacity evidence in the reviewed baseline; no claim of millions of users.

### V1098 notification group contributor ledger — default off

- Additive `V1098__notification_group_actor_ledger.sql` adds an explicit incomplete legacy marker,
  unique per-group actor contributions, cascading group ownership, and bounded retention/sample indexes.
  Existing groups are not reconstructed or rewritten; a legacy or inconsistent total is unavailable.
- Keep `NEXORA_NOTIFICATION_GROUP_LEDGER_ENABLED=false` on every deployed API/notification writer
  until the exact migration and **all** compatible writer replicas have been qualified in staging.
  After an explicit operator decision, restart every approved writer with the opt-in and verify
  the startup marker `Notification group actor ledger writes enabled after verified schema`.
  Do not enable on a mixed old/new writer fleet. Disabling the flag preserves previously proven
  complete groups and starts separate incomplete groups. Missing schema proof preserves ungrouped
  base notifications rather than mutating unknown group metadata.
- Group detail returns only proven current visible distinct counts, latest sample and activity time.
  Legacy/unknown detail returns 404 and the base tray row remains. Block purge retracts known
  contributions in both directions; account erasure removes owned and contributed ledger rows.
  Group metadata retention is bounded to 500 rows per sweep at 90 days from the first contribution;
  base notification partition retention is unchanged. Export omits contributor IDs and unproven
  grouped details with an explicit reason.
- Fresh and upgrade evidence is from disposable PostgreSQL only. No production index build,
  migration, feature activation, provider delivery or production-scale capacity has been verified.

### Current reciprocal presence authorization

- Online status now applies the documented reciprocal opt-out (`SHOW_ONLINE_STATUS=NO_ONE`)
  to the viewer as well as the subject's current sharing, block and restriction. Last-active
  sharing remains independent and is never sent as a realtime presence timestamp.
- HTTP presence authorization and realtime subscription/delivery use the primary current decision;
  authorization does not read activity keys. Previous subscriptions silently stop receiving a
  revoked signal; a later allowed transition can resume, with own-account echo unchanged.
- Exact isolated verification passed 84 messaging/realtime tests and nine unchanged API architecture
  tests. No real provider, presence data, production replica behavior or deployment was exercised.
  Verify current revocation and ordinary allowed transitions across the actual staged API/realtime
  rollout before client acceptance.

### Current historical and realtime read receipts

- Shared historical read state now excludes both directions of a current block and respects
  reciprocal settings and reader restriction; a valid private unread marker can advance
  without a shared direct receipt. Existing message read entries use primary transactions.
- Read and delivery writes require current active membership and an exact visible through
  message. The shared bulk write starts at the current joined instant and excludes self-hidden
  messages. Historical read projection uses the retained joined-inclusive/left-exclusive
  interval, retains valid departed history and withholds unprovable older rejoin receipts
  without deleting or reconstructing rows; a private hide after a valid read stays private.
- Realtime receipt delivery independently verifies current active reader and viewer, exact
  visible non-tombstone through message, durable retained READ, current reciprocal settings,
  block and restriction. The existing minimal frame shape and own echo are unchanged; a
  stale subscription does not authorize a new receipt.
- Exact isolated strict verification: historical block stage 85/85; membership stage 94/94
  including both observed PostgreSQL lock orders; realtime stage 125/125 including the
  11-case actual subscriber audit, plus nine unchanged architecture tests. No real message,
  provider, replica behavior or production deployment was exercised.

### First-public-launch scope (§72): interim evidence checklist

Reassessed against the user's 20 first-launch domains. The references below are representative
implemented journeys, not a checklist of completed §74 quality gates. At freeze, run the existing
normal CI on the exact selected commit and review the actual browser, native, API, permission,
accessibility and data-lifecycle results.

| First-launch domain(s)         | Representative current test/source paths                                                                                                                                                      |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signup/login; account recovery | `apps/web/e2e/auth.spec.ts`, `phone.spec.ts`, `passkey-login.spec.ts`, `recovery.spec.ts`; isolated mail/SMS recovery and provider fixture jobs                                               |
| Onboarding; profile            | `apps/web/e2e/onboarding-finish-owner.spec.ts`, `onboarding-profile-preservation.spec.ts`, `profile-graph-tags.spec.ts`, `profile-tabs.spec.ts`; native onboarding and profile receipt suites |
| Friends; followers             | `apps/web/e2e/friendship-lifecycle.spec.ts`, `following-lifecycle.spec.ts`, `pending-follow-receipt.spec.ts`                                                                                  |
| Text posts; images; home feed  | `apps/web/e2e/feed.spec.ts`, `post-edit.spec.ts`, `media.spec.ts`; native composer/feed tests                                                                                                 |
| Likes/reactions; comments      | `apps/web/e2e/interactions.spec.ts`, `comment-create-receipt.spec.ts`, `comment-mutation-receipts.spec.ts`, `comment-pin-sort.spec.ts`                                                        |
| Search; notifications          | `apps/web/e2e/composer-search.spec.ts`, `search-history-receipt.spec.ts`, `notification-paging.spec.ts`, `notification-request-link.spec.ts`                                                  |
| Messaging                      | `apps/web/e2e/messages.spec.ts`, `message-history-paging.spec.ts`, `message-lost-receipt.spec.ts`, `realtime.spec.ts`; native conversation/offline integration tests                          |
| Privacy; blocking              | `apps/web/e2e/privacy-settings.spec.ts`, `blocking-lifecycle.spec.ts`, `public.spec.ts`; native privacy/block settings tests and API visibility checks                                        |
| Reporting; admin moderation    | `apps/web/e2e/report-review-receipt.spec.ts`, `report-supported-targets.spec.ts`; `apps/admin/e2e/report-appeal-lifecycle.spec.ts`, `decision-confirmation.spec.ts`, `wellbeing.spec.ts`      |
| Settings; account deletion     | `apps/web/e2e/preferences.spec.ts`, `security.spec.ts`, `account-lifecycle.spec.ts`; `scripts/smoke-deletion.sh` and deletion worker/participant tests                                        |

For [CI 894 at 40ee6b24](https://github.com/ankitraj6767/nexora/actions/runs/52361479991)
([exact commit](https://github.com/ankitraj6767/nexora/commit/40ee6b24d88f8439238d5727b6e482a7b06063b1)),
the recorded static/package, negative authorization, container scans and backend verification jobs
passed; the strict disposable PostgreSQL lane reported 140 classes / 567 passing cases without
skips. Flutter reported 1,635 passes and one skip, plus six host integration checks. Creator Studio
browser passed 24/24 first attempt, and the isolated GIF-positive browser case passed 1/1; the
synthetic notification group and delivery jobs also passed. These are not results for newer main.

At this observation, ordinary Chromium/mobile-browser and staff browser execution was still in
progress, and the iOS simulator job had failed after a successful direct Xcode build but before
signature inspection/install (a missing copy path). Do not transfer the earlier CI 874 Chromium
272 first-attempt passes / seven reviewed skips, staff 66 first-attempt passes / one known
empty-fixture skip, or Creator Studio 24 passes to a newer revision. Its mobile browser had one
hard highlight fixture failure and 271 passes; a correction was subsequently integrated but
requires the normal exact-revision runtime result.

**Remaining qualification gates, in launch priority:**

- [ ] Installed native first screen and real synthetic signup-to-feed, media, messaging/recovery,
      notification and account-lifecycle journeys. `apps/mobile/integration_test/app_test.dart`
      explicitly substitutes network, secure-store, push and connectivity fixtures: host checks
      do not qualify actual installed native transport or secure storage.
- [ ] Terminal deletion saga acceptance. The live deletion smoke and web account lifecycle
      exercise the grace-period request, immediate session revocation and cancellation; they do
      not wait out full erasure. Existing worker and per-participant database tests are valuable,
      but not a whole-saga deployed acceptance run. Any further destructive test must use a
      separately approved disposable synthetic-only fixture; never accelerate a real user's
      deletion.
- [ ] Exact frozen revision and complete normal CI, including actual P0 user-facing and staff
      authorization journeys, reviewed skips and unresolved failures.
- [ ] Separate manual staging, real provider/installed-device/signing/store verification,
      operator restore and measured load/capacity, legal review and written client acceptance.
      No public release or production deployment has been performed by this checklist.

Optional Creator Studio enhancements and the master brief's explicitly later features are not
first-public-launch blockers. Source presence, synthetic checks and exact hosted results must
remain separately labeled.

## 4. Final acceptance evidence (fill at freeze, not before)

| Evidence                                                | Final result |
| ------------------------------------------------------- | ------------ |
| Exact freeze commit and generated artifacts             | Pending      |
| CI, direct-push contract and per-client journey results | Pending      |
| P0 defects and unresolved limitations                   | Pending      |
| Manual staging/deployment/restore evidence              | Pending      |
| Signed mobile artifacts and store status                | Pending      |
| Client acceptance/approved launch markets               | Pending      |

A delivery may be a source-code handoff without public release if external gates are unresolved.
Do not describe an unverified or blocked capability as shipped.
