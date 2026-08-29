# Nexora — Development Status

Priority definitions and the quality gate: `docs/ROADMAP.md`.
Feature-level status: `docs/product/FEATURE_MATRIX.md`.

**Updated continuously.** A checkbox moves in the same pull request as the code.

Last updated: 2026-08-29 · Current phase: **5 — Communities** (the container is built; posting into one is
not, and no client renders any of it)

Phase 3's gateway now exists, so the phase marker has moved. Read that narrowly: `communities` is a backend
module with a smoke suite and no user interface, and a community you cannot post in is a container rather
than a place. Both gaps are itemised below.

---

## What is running right now

<!-- Keep this section honest. A checked box means the code exists; this section means it has been run. -->

A checked box below means the code exists and compiles. This section records what has additionally
been **executed and observed to work**, because those are different claims.

- `backend/platform` and `backend/api` compile with zero warnings.
- The API boots against real PostgreSQL 16 and Redis 7. Flyway applies all 19 migrations at startup;
  Hibernate then validates every entity against the resulting schema, so an entity that disagrees with
  a migration prevents boot.
- `EndpointAuthorizationCoverage` verifies 215 endpoints (35 anonymous) at startup and throws if any
  handler lacks a declaration. This is enforced by the process refusing to boot, not by a test. The
  `communities` module added 35 of those and 7 of the anonymous ones; the count is cross-checked against
  the route inventory that `scripts/verify-routes.sh` generates from the controllers.
- `scripts/verify-schema.sh` passes: 19/19 migrations applied, 0 foreign keys crossing a module
  prefix, every table carrying a known module prefix, `security_audit_event` provably refusing
  `UPDATE` and `DELETE`.
- The JUnit suite runs green: **416 tests, 0 failures** (`backend/platform` 27, `backend/api` 389), with
  zero compiler warnings from the test sources. It covers the pure decision logic that the end-to-end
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
- `scripts/smoke-feed.sh` passes 79 assertions covering the whole feed pipeline: a post is appended to the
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
- `scripts/smoke-communities.sh` passes **154 assertions, 0 failures**, twice consecutively against an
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
  plus 54 for `smoke-export.sh`; `smoke-communities.sh` adds 154.

  Treat "eighteen suites, 1301 assertions" as arithmetic rather than a measurement: `smoke-communities.sh`
  has two clean standalone runs and has **not** yet run inside a full `verify-all.sh` pass. The suite ahead
  of it in the file, `smoke-export.sh`, is in the same position for the same reason.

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

**Not started at all:** Flutter app, Terraform, Kubernetes manifests, and application Dockerfiles.
`apps/admin` covers the console's overview, moderation queues and cases, account search and detail, the
staff roster, the role → permission matrix and the audit trail; `packages/design-tokens` and
`packages/contracts` exist. `packages/validation`, `shared-types` and `analytics-events` do not.

**Built on the API, with no client surface at all:** `messaging` (conversations, message requests,
receipts, realtime fan-out), `communities` (35 routes). Neither has a nav entry, deliberately — a nav
entry is the most confident possible promise that something exists.

**No Java module at all, though the schema is in `V1009`/`V1010` and error codes are reserved:**
`stories`, `shortvideo`, `pages`, `events`, `creators`, `analytics`, `recommendations`.

## Found during implementation

Work that did not exist in the original plan, discovered by building and running the system. Each of
these is a correctness or honesty problem, not a nice-to-have.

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

- [ ] **`ProfileService.label()` can never return `REQUESTED`.** `ProfileView.RelationshipLabel` declares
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

- [ ] **No container scanning.** Brief §37 and §53 ask for it. Still absent and deliberately not stubbed:
      there are no application Dockerfiles yet, so a container scan would have no subject. It is added
      with the image.
- [ ] **The audit chain has a verifier now, but no off-account archive — so truncation is still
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

- [ ] **No push notifications and no email fan-out.** `notifications_device_token` and
      `notifications_delivery` exist in the schema and are deliberately left **unwritten**: there is no
      provider, and filling a delivery table with rows describing sends that never happened would be worse
      than leaving it empty, because it reads as evidence. In-app only.
- [x] **Notification preferences.** Built: `GET`/`PATCH /api/v1/users/me/notification-preferences`, with
      `NotificationPreferenceCheck` consulted inside `NotificationService.notify` between the block and the
      budget — so a category the recipient turned off does not consume their per-pair budget. `SECURITY_ALERT`
      and `ENFORCEMENT_NOTICE` are exempt inside the check without reading anything, so a database failure
      cannot suppress a security alert. (This entry said "no endpoint" after the endpoint existed.)
- [ ] **No notification retention job.** The table is partitioned monthly and the design calls for a 90-day
      partition drop. Nothing drops partitions yet, and only five months were pre-created by the migration —
      so inserts will fail once the newest partition is passed. Needs a partition-maintenance job before this
      can run unattended for more than a few months.
- [ ] **`SECURITY_ALERT` and `ENFORCEMENT_NOTICE` have no producer.** The categories exist and bypass every
      gate correctly, but `auth` does not raise one on a password change or a new-device sign-in, and there is
      no moderation module to raise the other. The security tab is real and currently always empty.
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
- [ ] **`TimelineEntryRepository.deleteByPost` is still called by nothing.** Left open deliberately, and
      it is a `posts` gap rather than a `feed` one: `posts` publishes only `PostCreated`, so there is no
      `PostDeleted` event to hang the purge off. A deleted post therefore leaves timeline rows behind until
      pruning reaches them. Hydration drops the post, so the visible effect is a page one item short, not a
      disclosure. Wire it when `posts` publishes deletion — writing a scheduled scan instead would be a
      second, slower source of truth for something an event already knows exactly.
- [ ] **`userInterest`, `conversationProbability`, `spamPenalty` and `safetyPenalty` are all zero.** Each
      needs a model or classifier that does not exist. The weights are configured and the terms are wired,
      so they light up when the models do. Do not describe the feed as personalised beyond recency,
      relationship and negative signals.
- [ ] **Only `posts.PostCreated` is published.** Every other event in brief §34 —
      `FollowCreated`, `FriendshipCreated`, `CommentCreated`, `ReactionCreated`, `UserBlocked` and the rest
      — is still unpublished, so a block does not purge timelines and an audience change is caught only
      because hydration re-checks. Correct today; not sufficient once the feed is large.
- [x] **Follower and following list endpoints.** Built: `GET /api/v1/graph/followers/{targetId}` and
      `GET /api/v1/graph/following/{targetId}`, gated by `FOLLOWERS_LIST_VISIBILITY` and
      `FOLLOWING_LIST_VISIBILITY` through `canViewGraphList`. (This entry said they did not exist after they
      did.)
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
- [ ] **Reactions on stories and short videos.** `ReactionTarget` carries all five types and
      `POST`, `COMMENT` and `MESSAGE` have a resolver, so the other two correctly return `501`. Each becomes a
      new `ReactableTarget` implementation when its module lands, with no change to `reactions`.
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
- [ ] Report intake for comments and stories. `ReportableTargetResolver` resolves `POST`, `PROFILE` and
      `MESSAGE`; the remaining types return the same 404 as an unknown id rather than a receipt for a case
      nobody will see. Each needs its owning module to exist first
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
- [ ] Two-person approval enforced on a permanent ban at decision time. Today the ban applies and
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

- [ ] **Media originals are not in the export archive.** The largest incomplete part of it. The archive
      carries each asset's metadata, alt text, dimensions and SHA-256, and states the absence as an omission
      in `README.txt` and `index.html` rather than letting somebody believe a file listing their photos
      contains them. Closing it means streaming each original out of the media bucket into the ZIP, which
      makes the worker move bytes proportional to an account's whole upload history and forces the size
      ceiling to be reconsidered. Presigned URLs are **not** a substitute: they expire in minutes, so an
      archive of them is an archive of dead links.
- [ ] **No multi-part export, so a very large account is refused rather than split.** `PRIVACY_MODEL.md`
      §6.1 specifies `export.part01.zip…` and says no export is refused for size. Above
      `nexora.limits.max-export-archive-bytes` (2 GiB) one is, with a reason naming the support address. No
      real account approaches the ceiling today because media bytes are not in the archive, so this becomes
      urgent at the same moment the entry above is closed.
- [ ] **No email when an export is ready, and no audit row for a download.** In-app only, via
      `GET /users/me/data-requests`. The email is the usual blocker (no provider). The audit row is not:
      `@RequiresPermission(audited = true)` is declared on both export routes and nothing yet writes
      `security_audit_event`, which is the pre-existing gap recorded further up this file — a download of a
      complete account copy is exactly the event that most needs to be in it.
- [ ] Account deletion 9-step saga, idempotent and resumable, with deletion-replay registration

## Clients

- [x] `@nexora/design-tokens` — colours, type, spacing, radii, shadows, motion; CSS vars + Tailwind preset + Dart output
- [ ] `@nexora/shared-types`, `@nexora/validation`, `@nexora/contracts`, `@nexora/analytics-events`

      Only `@nexora/contracts` exists. `shared-types`, `validation` and `analytics-events` are empty
      directories — not stubs, no `package.json`.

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

      Also worth stating: `pnpm lint` has never worked in either app. There is no ESLint config in
      `apps/web` or `apps/admin`, so `next lint` prompts interactively, and CI does not run it — CI runs
      `format:check`, `typecheck`, `build:packages` and Playwright. `next build` prints "Skipping linting"
      and nobody has noticed. The root `lint` script is therefore a script that cannot pass.

- [ ] Web: design system, BFF cookie session, CSRF, auth screens, onboarding, feed, composer, profile, settings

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
- [ ] **No realtime gateway yet.** `backend/realtime` is still a one-file skeleton. Everything above is
      HTTP: send, history, receipts, typing and presence all work through REST, and typing/presence are
      pollable. So messaging is _functional_ and not yet _live_ — a client sees a new message on its next
      poll rather than instantly. `NexoraRealtimeApplication`'s javadoc is the spec to build to, and the
      module is deliberately shaped for it: writes arriving over a frame must go through these same services,
      so there is exactly one write path
- [ ] Voice notes, forwarding, and multi-asset attachments per message. `messaging_message` carries
      `forwarded_from_message_id` and nothing sets it
- [ ] Push and email fan-out for messages — blocked on a provider, like every other notification channel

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
- [x] **Communities with full moderation tooling.** Built as the `communities` module on the `V1009` schema:
      three visibilities, container-scoped roles, join requests with an oldest-first approval queue,
      invitations, bans (time-boxed or indefinite), rules, announcements, a per-community moderation log,
      discovery, search, ownership transfer, account-erasure participation, five domain events and two
      notification categories. 35 routes; `scripts/smoke-communities.sh` is 154 assertions.

      Three things it deliberately does **not** do, each stated here so nothing reads as more complete than
      it is:

      - **No posts.** See the item below. A community today holds announcements and a roster.
      - **No escalation to platform T&S.** A community moderator cannot raise a case, and
        `communities_moderation_log` is explicitly not an audit trail — it has no hash chain and is writable
        by the community, so it must never be cited as evidence in a platform enforcement decision. Staff
        quarantine is supported by the schema (`quarantined_at`, `quarantine_case_id`) and there is no
        endpoint that sets it.
      - **No client.** Nothing in `apps/web` or `apps/admin` calls any of it.

- [ ] **Community posts.** The gap that keeps a community a container rather than a place.
      `posts_post.community_id` and `communities_community.post_approval_required` both exist in the schema
      and **nothing writes either**, so `CommunityView.postCount` is zero for every community and is reported
      as zero rather than hidden.

      This is not a small wiring job, which is why it was not done alongside the module. `privacy.Audience`
      is a closed set of six values and its own javadoc says adding one requires changing
      `CANONICAL_DECISIONS.md` §4 first; `posts_post_state_valid` has no approval state, so a post held for a
      community's approval queue has nowhere to sit and would otherwise be `PUBLISHED` and visible in feeds
      while awaiting review. So it needs: a migration, a documented canonical-decision change, a new stage in
      `PostVisibility` that consults membership, and a feed path for community content.

      `CommunityAccess` is already shaped for it — `canReadContent` is the question `PostVisibility` will ask
      and `activeMemberIds` is what fan-out will need — so the integration is one change in `posts` rather
      than a redesign in `communities`.

- [x] Search: people, posts, hashtags, autocomplete, recent searches. Pages and events wait on those
      modules; trending waits on a worker that computes velocity rather than volume

- [x] **Community search and discovery.** Served by `communities` rather than by the `search` module, and
      that is a deliberate split worth knowing about: `communities_community` carries its own generated
      `search_vector`, so PostgreSQL maintains the index and a renamed community is findable under its new
      name on the next query with no re-index path to forget. `PRIVATE` is excluded at index time by
      `communities_community_search_idx`, and everything else — quarantine, bans, the viewer's blocks — is
      applied by the gate afterwards, which is the same "index is a candidate set" ordering the `search`
      module uses. Consumes the shared `SEARCH` read budget, so it is not a cheaper way to enumerate.
- [ ] Bookmarks, reposts, quotes, polls, link previews
- [x] Group conversations, typing, presence, read receipts, attachments — all built, see "Phase 3" below.
      Attachments are single-asset per message and reuse the `media` pipeline's signed-upload path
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
