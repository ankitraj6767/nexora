# Nexora — Development Status

Priority definitions and the quality gate: `docs/ROADMAP.md`.
Feature-level status: `docs/product/FEATURE_MATRIX.md`.

**Updated continuously.** A checkbox moves in the same pull request as the code.

Last updated: 2026-08-28 · Current phase: **2 — Core social MVP**

---

## What is running right now

<!-- Keep this section honest. A checked box means the code exists; this section means it has been run. -->

A checked box below means the code exists and compiles. This section records what has additionally
been **executed and observed to work**, because those are different claims.

- `backend/platform` and `backend/api` compile with zero warnings.
- The API boots against real PostgreSQL 16 and Redis 7. Flyway applies all 12 migrations at startup;
  Hibernate then validates every entity against the resulting schema, so an entity that disagrees with
  a migration prevents boot.
- `EndpointAuthorizationCoverage` verifies 85 endpoints (19 anonymous) at startup and throws if any
  handler lacks a declaration. This is enforced by the process refusing to boot, not by a test.
- `scripts/verify-schema.sh` passes: 12/12 migrations applied, 0 foreign keys crossing a module
  prefix, 186 tables all carrying a known module prefix, `security_audit_event` provably refusing
  `UPDATE` and `DELETE`.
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
- `scripts/smoke-feed.sh` passes 61 assertions covering the whole feed pipeline: a post is appended to the
  transactional outbox, drained by `OutboxDrainWorker`, fanned out by `FeedFanoutHandler`, and read back
  ranked — plus that narrowing a post's audience after fan-out removes it from a follower's feed, proving the
  timeline is a candidate set and not an authorization decision.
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
- `scripts/smoke-search.sh` passes 73 assertions covering people, post and hashtag search: that the index
  is a candidate set and the gate does the work (the **same** index row is invisible to a stranger and
  visible to a friend), that `PROFILE_SEARCHABILITY` takes effect with **no re-index**, that a block removes
  both directions, that a `PRIVATE` post is never indexed, that the query log cannot hold query text, and
  that the reconciliation loop indexes a new account with no event to hang off.
- `scripts/smoke-moderation.sh` passes 101 assertions covering the whole T&S path: intake refusing a report
  on invisible content with the same 404 as a missing one, ten reports becoming one case, a withdrawal
  leaving the case open, containment hiding content before review and carrying no strike, `SKIP_LOCKED`
  giving two reviewers different cases, a vague policy rule refused, a stale lock token refused, a
  `MODERATOR` unable to ban, a removal actually 404ing the post through the ordinary read path, the audit
  row written without the private rationale in it, and an appeal the original decider cannot decide —
  overturned by somebody else, expunging the strike and restoring the content.
- `scripts/verify-all.sh` runs all twelve suites: **750 assertions, 0 failures**, and is re-runnable.

**Not started at all:** admin app, Flutter app, Terraform, Kubernetes manifests, the JUnit suite, and seed
data. `apps/web` exists and covers auth, feed and notifications; `packages/design-tokens` and
`packages/contracts` exist. `packages/validation`, `shared-types` and `analytics-events` do not.

## Found during implementation

Work that did not exist in the original plan, discovered by building and running the system. Each of
these is a correctness or honesty problem, not a nice-to-have.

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
- [ ] **Friend requests emit no notification.** `FriendRequestService.send` logs and returns. There is
      deliberately no outbox row: `platform_outbox_event` has an append path but no drain worker, so a
      row written today is a queue that grows and delivers nothing. Wire this when the `notifications`
      module and `OutboxDrainWorker` exist — the same gap that leaves
      `PostEntityExtractor.Extraction.notifiable` unused.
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
      nine suites. Deliberately no `mvn test` step: there is no JUnit suite, and a green step that ran
      zero tests is worse than no step.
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
- [ ] **No dependency, SAST or container scanning.** Brief §37 and §53 require them. Nothing is
      configured, and CI has no step for it rather than a step that always passes.
- [ ] **The audit hash chain has no verifier and no off-account archive.** Enforcement actions now write
      `security_audit_event`, and a failed audit write rolls back the action it was recording — so the trail
      cannot silently miss an enforcement. But nothing verifies the chain and it is not shipped off-account,
      so the `BEFORE UPDATE OR DELETE` trigger remains the only real protection. Needs the daily verifier
      and the hourly Object Lock shipper.
- [ ] **No push notifications and no email fan-out.** `notifications_device_token` and
      `notifications_delivery` exist in the schema and are deliberately left **unwritten**: there is no
      provider, and filling a delivery table with rows describing sends that never happened would be worse
      than leaving it empty, because it reads as evidence. In-app only.
- [ ] **No notification preferences.** `USERS_NOTIFICATION_PREFS_WRITE_OWN` is granted and there is no
      endpoint. Every discretionary category is currently delivered to everyone; the per-pair budget is the
      only volume control. `SECURITY_ALERT` and `ENFORCEMENT_NOTICE` are already exempt in code, so
      preferences can be added without revisiting the critical path.
- [ ] **No notification retention job.** The table is partitioned monthly and the design calls for a 90-day
      partition drop. Nothing drops partitions yet, and only five months were pre-created by the migration —
      so inserts will fail once the newest partition is passed. Needs a partition-maintenance job before this
      can run unattended for more than a few months.
- [ ] **`SECURITY_ALERT` and `ENFORCEMENT_NOTICE` have no producer.** The categories exist and bypass every
      gate correctly, but `auth` does not raise one on a password change or a new-device sign-in, and there is
      no moderation module to raise the other. The security tab is real and currently always empty.
- [ ] **The feed's engagement term contributes zero.** `FeedRanker` receives `reactionCount` and
      `commentCount` as `0` from `FeedService`, because fetching them would be a query per candidate or a
      join across a module boundary. The fix is to denormalise both counts onto `feed_timeline_entry` and
      refresh them on reaction and comment events. Deliberately zero rather than guessed — a plausible
      number from no data would look like ranking and be noise.
- [ ] **`feed_seen_marker` is written by nothing.** `FeedRanker` takes a `seen` flag and `FeedService`
      passes a hardcoded `false`, so the seen half of the repetition penalty is inert. Needs an impression
      endpoint or a client-batched write.
- [ ] **No feed prune or purge worker.** `TimelineEntryRepository.pruneToNewest` and `deleteByPost` exist
      and nothing calls them, so timelines grow without bound and a deleted post leaves rows behind.
      Hydration filters the deleted post out, so this is cost and page-shrinkage, not a leak.
- [ ] **`userInterest`, `conversationProbability`, `spamPenalty` and `safetyPenalty` are all zero.** Each
      needs a model or classifier that does not exist. The weights are configured and the terms are wired,
      so they light up when the models do. Do not describe the feed as personalised beyond recency,
      relationship and negative signals.
- [ ] **Only `posts.PostCreated` is published.** Every other event in brief §34 —
      `FollowCreated`, `FriendshipCreated`, `CommentCreated`, `ReactionCreated`, `UserBlocked` and the rest
      — is still unpublished, so a block does not purge timelines and an audience change is caught only
      because hydration re-checks. Correct today; not sufficient once the feed is large.
- [ ] **No follower or following list endpoints.** `USERS_FOLLOWERSLIST_READ` and
      `USERS_FOLLOWINGLIST_READ` are granted, the settings that gate them are enforced by
      `GET /graph/counts/{id}`, and `FollowRepository` has the queries — but only the friends list has an
      endpoint. The counts are readable; the lists behind them are not.
- [ ] **Comment pinning has no endpoint.** `comments_comment.pinned_at` exists and orders the thread;
      nothing sets it.
- [ ] **Dedicated non-owner database role.** `security_audit_event` revokes `UPDATE` and `DELETE`, but
      the application connects as the table owner and an owner cannot be revoked from — so the grant
      layer of the four-layer append-only design is **not in force**. The `BEFORE UPDATE OR DELETE`
      trigger is what actually enforces immutability today (verified behaviourally by
      `scripts/verify-schema.sh`). Closing this needs a `nexora_app` role that is not the owner, with
      `DEFAULT PRIVILEGES` for future tables, Flyway continuing to run as the owner, and the runbook
      updated. Until then `docs/security/THREAT_MODEL.md` must not claim four layers.
- [ ] **IP columns are `varchar(45)`, not `inet`.** `inet` is the better type — it supports the
      subnet-containment queries the anti-bot clustering wants — but Hibernate 6 maps it only to
      `java.net.InetAddress`, and adopting that across five tables to enable a query nobody issues yet
      was the wrong order of work. Subnet grouping happens in application code
      (`RateLimiter.subnetKey`). Revisit when a SQL-side subnet query is actually needed.
- [ ] **Breached-password corpus check.** `PasswordPolicy` enforces length, a local deny-list of ~150
      published breach-list entries (compared after undoing leetspeak substitutions), and containment
      of the account's own handle or email. There is **no** external k-anonymity corpus lookup;
      `auth_credential.breach_checked_at` stays null and `PasswordPolicy.breachCorpusConfigured()`
      returns false. Do not describe this as a breach check in user-facing copy.
- [ ] **Phone registration and SMS OTP.** Only email registration is implemented. The
      `auth_otp_challenge` schema and `OtpService` already carry a `channel` so adding SMS is a
      provider plus a controller, but today a phone signup has no code path.
- [ ] **WebAuthn / passkeys.** `auth_webauthn_credential` exists in the schema and
      `Role.requiresWebauthn()` gates `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` on it — which
      means those roles currently **cannot pass the interceptor's staff check**, because no WebAuthn
      registration or assertion flow exists. Either implement it or the three roles are unusable.
- [ ] **`platform.crypto` key rotation.** `nexora.secrets.data-encryption-key` seals TOTP seeds with
      AES-256-GCM and the ciphertext carries a version byte, but there is no re-encryption path. Losing
      or rotating the key locks every enrolled user out of their second factor.
- [ ] **Google / Apple OAuth.** `auth_oauth_identity` exists; no flow does. The config flags
      `googleOauthConfigured` / `appleSignInConfigured` are false and surfaced through
      `GET /api/v1/meta/config` so clients hide the buttons rather than showing ones that fail.
- [ ] **`@RequiresPermission(audited = true)` is declaration only.** Nothing writes
      `security_audit_event`, and the interceptor does not verify that anything did. The flag is set on
      the handlers that will need it so enforcement becomes one change rather than an audit of every
      controller — but a `true` there is currently not evidence that an action is audited. Needs: the
      per-shard sequence allocator, `AuditHashChain` computing `prev_hash`/`row_hash`, an interceptor
      check that rolls back with `AUDIT_WRITE_FAILED`, and the daily chain verifier.
- [ ] **Near-duplicate clustering has no consumer.** `posts_post.simhash` is computed and stored, and a
      duplicate body across accounts is logged, but nothing acts on it. It must **not** become a
      write-time refusal — that was tried and was a product bug, because the most-duplicated bodies on a
      social platform are innocent ones ("Happy birthday!"). The right consumer is the moderation queue,
      where a human sees a cluster of accounts rather than an innocent user seeing an error.
- [x] **Media on posts.** Built. Presigned PUT with a pinned length and content type, completion that
      compares what storage holds against what was authorised, a worker that probes the header before
      decoding, scans before decoding, and re-encodes every rendition from pixels — so EXIF, ICC and any
      trailing archive do not survive. `IMAGE` and `GALLERY` post kinds are derived from what actually
      attached. **`VIDEO` returns 501** and **WebP/HEIC/AVIF are refused at the ticket**, both because the
      capability is genuinely absent rather than slow.
- [ ] **Polls, reposts and quotes.** `posts_poll*` and the `original_post_id` self-reference exist;
      no endpoint creates them.
- [ ] **Reaction counter reconciliation.** The sharded counters and the content row's own counter are both
      written in one transaction, so they agree in practice — but nothing detects or repairs drift after a
      crashed transaction or a manual fix. The repair must bucket by the **Java** shard function
      (`UUID.hashCode()`), not by a SQL expression: a draft that used `hashtext()` would have summed to the
      right total while putting counts on shards the write path never touches, so a later decrement would
      silently clamp at zero and drift down. Belongs in `workers`.
- [ ] **Reactions on stories, messages and short videos.** `ReactionTarget` carries all five types and only
      `POST` and `COMMENT` have a resolver, so the other three correctly return `501`. Each becomes a new
      `ReactableTarget` implementation when its module lands, with no change to `reactions`.
- [ ] **Comment editing.** `comments_comment.edited_at` exists and nothing sets it; there is no edit
      endpoint. Deliberate for now — an edit window on comments needs the same "readers must see it was
      edited" treatment as posts, and it is not the highest-value next thing.
- [ ] **Comment pinning.** `pinned_at` exists and is read by the thread ordering; no endpoint sets it.
- [ ] **Counters are computed live, not denormalised.** `socialgraph_counter` exists and is the
      designed path, but the event consumers that maintain it are not built, so `SocialGraphService.counts`
      runs three `COUNT(*)` queries per profile read. Correct-but-slower rather than fast-but-wrong; the
      swap is a change inside one method. It becomes a real problem on an account with a large following.
- [ ] **`CUSTOM` audience membership is not wired.** `PrivacyDecisionService.canViewContent` passes
      `customMember = false`, because the per-item allow-list lives in `posts_custom_audience_member` and
      the posts module does not exist. That denies rather than allows, so it is safe — but a custom
      audience currently reaches nobody, and the posts module must supply membership through the batch
      form when it lands.
- [x] **Safety labels and age gating.** Wired. The stage was inert for one revision — see "Found during
      implementation" — and now runs for single-post reads through `PostVisibility` and for list surfaces
      through the batch paths in `PostService.project` and `SearchService.gatePosts`. An author can still
      read their own removed post, deliberately: you cannot appeal a decision about content you are no
      longer permitted to see.
- [ ] **Geo-blocking is declared and not enforced.** `moderation_safety_label.blocked_regions` exists,
      `ContentSafety.Label.blockedRegions` is always empty, and the evaluator has no region input. A
      `GEO_RESTRICTION` decision therefore applies a label that hides nothing. Needs the viewer's region
      threaded into the evaluator, which is a signature change on the one class that must not be got wrong.
- [ ] **Friend requests.** `socialgraph_friend_request` and `socialgraph_friendship` are in the schema and
      `FriendshipEntity` handles the canonical ordering, but there is no request/accept/decline flow — so
      the `FRIENDS` audience and every `FRIENDS`-level setting are currently unreachable in practice. This
      is the largest functional gap in the graph module.
- [ ] **Audit hash chain and off-account archive.** `prev_hash` and `row_hash` are `NOT NULL` columns
      that nothing populates, and there is no hourly shipper to a separate AWS account's Object Lock
      bucket. Until both exist, an operator with direct database access can drop the trigger and rewrite
      history undetected. `docs/security/THREAT_MODEL.md` T-23 has been corrected to say so.

---

# P0

## Backend platform (`backend/platform`)

- [x] Maven multi-module skeleton: `platform`, `api`, `realtime`, `workers`
- [x] `platform.id.Uuid7` — monotonic within a millisecond, RFC 9562 bit layout
- [x] `platform.error` — `ErrorCode` enum, exception hierarchy, `ProblemMapper` producing the canonical envelope
- [x] `platform.web` — strict Jackson (reject unknown properties), request/response conventions
- [x] `platform.logging` — JSON encoder, MDC propagation, `Redactor` field deny-list
- [ ] `platform.observability` — Micrometer, OTel bridge, correlation ids in spans
- [x] `platform.time.Clock` injection (no test may sleep)
- [x] `platform.config` — `SecretString`, Secrets Manager / SSM property sources, production fail-fast checks
- [x] `platform.branding` — the only place the product name and brand values are read
- [x] `platform.security` — filter chain, `JwtVerifier`, `PrincipalLoader`, `@RequiresPermission`, `@RequiresGuard`, `Guard` SPI
- [x] **Deny-by-default: application fails to start if any controller method lacks an authorization declaration**
- [x] `platform.pagination` — `SignedCursor` bound to `{principalId, endpointId, filterHash}`, 1-hour TTL, two-key rotation
- [x] `platform.ratelimit` — Redis Lua token bucket, `CompositeKeyLimiter`, `ReadBudgetLimiter`, documented fail-open/closed per call site
- [x] `platform.event` — outbox append (`DomainEventPublisher`, throws if called outside a transaction)
- [ ] `OutboxDrainWorker` with `FOR UPDATE SKIP LOCKED`, `@IdempotentConsumer`
- [x] `platform.storage` — `ObjectStoragePort`, `S3ObjectStorage`, `LocalFilesystemObjectStorage`
- [ ] `platform.cache` — `CachePort`, typed namespaced keys, TTL required at every call site
- [x] `platform.text` — `LinearScanner` (linear scan, no regex on user input, code-point offsets)
      and `SimHash` (64-bit, 3-word shingles, for near-duplicate signals only)
- [ ] `platform.text.BoundedRegex` — not written. Nothing currently runs a regex over user input,
      which is why it has not been needed; it must exist before anything does
- [ ] `platform.http.SafeHttpClient` — SSRF-hardened, resolve-then-pin, redirect revalidation
- [ ] `platform.idempotency` — `Idempotency-Key` handling scoped `{actorId, route, key}`
- [ ] `platform.i18n` — message resolution, locale negotiation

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
- [ ] Partition-provisioning job (a missing partition breaks the audit write — see RB-08)
- [ ] Seed data: roles, permissions, reaction types, report reasons, policy version 1
- [ ] Synthetic development seeds: users, graph, posts, comments, reactions, messages, communities, notifications

## Auth and identity

- [x] Register by **email**, uniform `202` anti-enumeration response (identical body whether or not
      an account was created; the address owner is notified out of band). Phone signup: see above
- [x] Email verification, phone OTP with attempt limits
- [x] Argon2id hashing with the `m`/`t`/`p` stored per hash, so raising cost is a rehash-on-next-login
      rather than an impossible migration. Breach-corpus check: **not** implemented, see above
- [x] Login with uniform failure response and constant-work path for unknown users
- [x] Access token (15 min, RS256 in staging/production) + rotating refresh with family reuse detection
- [x] Session list, per-device revoke, logout all
- [x] Device identification, login history, new-device notification
- [x] Password reset (single-use, 30 min, revokes all sessions)
- [x] Change password (re-verifies the current password, ends every other session, invalidates
      outstanding reset tokens)
- [ ] Change email / phone with step-up and cooling periods
- [x] TOTP MFA enrolment, verification, recovery codes
- [x] Step-up re-authentication
- [x] Staff MFA enforcement (login rejected without a second factor)
- [x] 12-role RBAC: `RolePermissions` is a static table (deliberately **not** rank inheritance, since
      `ADMIN` outranks `MODERATOR` yet holds no enforcement permission). Roles are loaded from
      `identity_user_role` on every request with a 30 s cache; no role or permission is ever in a token

## Privacy and safety (P0 regardless of phase)

- [x] `privacy_settings` with the 30-setting catalogue and protective defaults
- [x] **`VisibilityEvaluator` — one implementation, order: deleted → block → state → audience → setting → mute/restrict → label**
- [x] `RelationshipSnapshotBatchLoader` — no N+1 privacy checks on any list surface
- [x] Fail-closed on any evaluator exception
- [x] Blocks: bidirectional, destroying follow, friendship and close-friend edges. Verified end to end
      by `scripts/smoke-privacy.sh`, including that unblocking does **not** restore the follow
- [ ] Block fan-out across the remaining surfaces (posts, comments, messages, notifications, search) —
      blocked as those modules do not exist yet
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
- [ ] Report intake for comments, messages and stories. `ReportableTargetResolver` resolves `POST` and
      `PROFILE`; the other types return the same 404 as an unknown id rather than a receipt for a case
      nobody will see. Each needs its owning module to exist first
- [ ] Two-person approval enforced on a permanent ban at decision time. Today the ban applies and
      `moderation_decision.confirmed_at` stays null until somebody confirms, which
      `findAwaitingConfirmation` surfaces — the control is visible but not blocking
- [ ] Data export (NDJSON + HTML index + manifest + README of omissions)
- [ ] Account deletion 9-step saga, idempotent and resumable, with deletion-replay registration

## Clients

- [ ] `@nexora/design-tokens` — colours, type, spacing, radii, shadows, motion; CSS vars + Tailwind preset + Dart output
- [ ] `@nexora/shared-types`, `@nexora/validation`, `@nexora/contracts`, `@nexora/analytics-events`
- [ ] Web: design system, BFF cookie session, CSRF, auth screens, onboarding, feed, composer, profile, settings
- [ ] Web: every required state per screen; `noindex` by default; SSR privacy gate for public routes
- [ ] Admin: staff login with MFA, RBAC-guarded navigation, moderation console, audit log
- [ ] Mobile: design system, go_router, Riverpod, Dio with refresh interceptor, auth + onboarding + feed + composer + profile + settings
- [ ] Mobile: offline cache (Drift) and durable mutation queue — nothing a user typed is lost
- [ ] Mobile: `426` forced-update handling

## Infrastructure and CI

- [x] Docker Compose: PostgreSQL 16, Redis 7, MinIO, Mailpit, OTel collector, Prometheus, Grafana
- [ ] Dockerfiles for api / realtime / workers (distroless, non-root, read-only root, pinned by digest)
- [ ] `scripts/bootstrap.sh`, `scripts/verify.sh` (asserts `.env.example` parity and SHA-pinned actions)
- [ ] CI: format, lint, typecheck, backend unit/arch/integration/**authorization**, api-contract + oasdiff, web unit + a11y, mobile analyze, security scan, e2e-critical
- [ ] Terraform: VPC, ALB, ECS, RDS, ElastiCache, S3, CloudFront, WAF, Secrets Manager, IAM
- [ ] Backup configuration + monitoring per `docs/operations/DISASTER_RECOVERY.md` §6
- [ ] Kubernetes manifests validated in CI (staged for Phase 4, not deployed)

---

# P1

- [ ] `featureflags` module: definitions, targeting (global/percentage/account/platform/version/country/role/trust), kill switches, Redis pub/sub invalidation
- [ ] Runtime configuration with safety bounds on rate-limit changes
- [ ] `analytics` ingestion with server-side consent re-verification; `DailyMetricsWorker`
- [ ] Anti-spam: registration clustering, duplicate-content SimHash, link reputation, follow-churn brake, trust levels
- [ ] Notification grouping and per-pair caps
- [ ] Email notification templates (branded from `platform.branding`, never hardcoded)
- [ ] SSR/SEO: metadata, OpenGraph, JSON-LD, canonical URLs, sitemap shards, `robots.txt` — all privacy-gated
- [ ] Web performance budgets in CI (LCP, CLS, INP, bundle size)
- [ ] Mobile performance: frame-budget integration test on a low-end profile, APK size budget
- [ ] Data-saver mode
- [ ] Read replica routing with read-your-writes pinning
- [ ] Load-test stages S1 and S2, results committed
- [ ] Google OAuth, Apple Sign In, passkeys
- [ ] Communities with full moderation tooling
- [x] Search: people, posts, hashtags, autocomplete, recent searches. Communities, pages and events wait
      on those modules; trending waits on a worker that computes velocity rather than volume
- [ ] Bookmarks, reposts, quotes, polls, link previews
- [ ] Group conversations, typing, presence, read receipts, attachments
- [ ] Invite flows (cold-start mitigation)
- [ ] `CounterReconciliationWorker` reporting drift rather than silently fixing it

---

# P2

- [ ] Stories (photo/video/text, stickers, polls, viewers, archive)
- [ ] Short video (immersive feed, watch telemetry, trim upload)
- [ ] Video posts with an HLS ladder
- [ ] Pages, events, creator profiles, Creator Studio
- [ ] Personalised ranking behind a flag with counter-metric gating
- [ ] People / community / creator / content recommendations
- [ ] Transparency report generation
- [ ] Voice notes
- [ ] Scheduled posts
- [ ] Kafka, OpenSearch, module extraction (`media` first), Kubernetes — **each on a documented trigger only**
- [ ] Load-test stage S3

---

# Blocked

- [ ] Push notifications — needs FCM and APNs credentials. `NEXORA_PUSH_PROVIDER=noop` until then, and the UI does not pretend push works
- [ ] Google OAuth / Apple Sign In — needs client credentials. Provider buttons are **hidden** when unconfigured, and the endpoint returns `501 NOT_IMPLEMENTED`
- [ ] SMS OTP in production — needs an SNS or Twilio account. `NEXORA_SMS_PROVIDER=log` locally
- [ ] Malware scanning in production — needs a ClamAV deployment. `NEXORA_MALWARE_SCANNER=noop` locally, **fails closed** in production once configured
- [ ] Under-18 accounts in India / EU / UK — blocked on `docs/security/PRIVACY_MODEL.md#legal-review` item 6 (age assurance and verifiable parental consent)
- [ ] Public launch in EU/UK — blocked on legal review items 1, 3, 4, 5, 8, 11, 16
- [ ] Any capacity claim — blocked on load-test stages S1–S3 having committed results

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
