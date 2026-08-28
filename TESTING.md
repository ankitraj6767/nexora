# Testing

Full strategy: [`docs/testing/TEST_STRATEGY.md`](docs/testing/TEST_STRATEGY.md).

## What is actually verified today

Most of this document describes the intended suite. This section describes what has been
**run and observed to pass**, so the two are never confused. Everything below runs against real
PostgreSQL and Redis in containers — no stubs, no mocks.

| Check                                                          | Command                                                | Status                                           |
| -------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------ |
| `platform` and `api` compile clean                             | `scripts/mvnq.sh -pl api -am compile`                  | passing, zero warnings                           |
| All 12 Flyway migrations apply                                 | boot the API; Flyway runs at startup                   | passing, 186 tables                              |
| Hibernate validates every entity against the migrated schema   | `spring.jpa.hibernate.ddl-auto=validate` at boot       | passing                                          |
| Deny-by-default endpoint coverage                              | enforced at startup by `EndpointAuthorizationCoverage` | passing, 85 endpoints declared / 19 anonymous    |
| Schema invariants                                              | `scripts/verify-schema.sh`                             | passing                                          |
| Auth flow end to end                                           | `scripts/smoke-auth.sh`                                | passing, 48 assertions                           |
| Privacy and visibility end to end                              | `scripts/smoke-privacy.sh`                             | passing, 49 assertions                           |
| Post audiences end to end                                      | `scripts/smoke-posts.sh`                               | passing, 61 assertions                           |
| Reactions and comments end to end                              | `scripts/smoke-social.sh`                              | passing, 78 assertions                           |
| Friend requests, follow approval, block list                   | `scripts/smoke-friends.sh`                             | passing, 128 assertions                          |
| Route inventory in `API_SPEC.md` matches the source            | `scripts/verify-routes.sh`                             | passing, 85 routes                               |
| Feed: outbox → drain → fan-out → ranked read                   | `scripts/smoke-feed.sh`                                | passing, 61 assertions                           |
| Notifications: 6 event types → tray, grouping, per-pair budget | `scripts/smoke-notifications.sh`                       | passing, 82 assertions                           |
| **All of the above**                                           | `scripts/verify-all.sh`                                | passing, **507 assertions**                      |
| Web app builds                                                 | `pnpm --filter @nexora/web build`                      | passing, 7 routes + middleware, 105 kB shared JS |
| Web types                                                      | `pnpm --filter @nexora/web typecheck`                  | passing                                          |
| Browser end to end, desktop + mobile viewport                  | `pnpm --filter @nexora/web test:e2e`                   | passing, **38 tests**                            |
| API types generated from the API, not transcribed              | `pnpm --filter @nexora/contracts build`                | passing, 70 paths / 60 schemas                   |
| The committed contract still matches the running API           | `pnpm --filter @nexora/contracts check`                | passing                                          |
| Formatting                                                     | `pnpm format:check`                                    | passing                                          |

The JUnit suites in [The hard floor](#the-hard-floor) are **not yet written**. The shell
suites exist because a running system that can be exercised end to end catches a different class
of defect than a unit test, and it catches it earlier — both of the bugs described below were found
this way and would have passed any reasonable unit test.

The Playwright suite makes the same argument one layer up. The nine shell suites drive the API
directly and all passed while sign-in was completely broken in a browser, because the fault was in
how the client read the login response rather than in what the server sent. A suite that never opens
a browser cannot see that, and the five defects listed under
[`apps/web/e2e`](#appswebe2e--playwright-38-tests-0-failures) are all of that shape.

### `scripts/verify-schema.sh`

Asserts, against a live migrated database: every migration applied and succeeded; no foreign key
crosses a module prefix; every table carries a known module prefix; `security_audit_event` refuses
`UPDATE` and `DELETE`.

The audit-log check attempts the mutation inside a rolled-back transaction rather than reading
grants. Reading grants was the first implementation and it was wrong in both directions: `REVOKE`
does nothing against a table's owner, and the application connects as the owner, so the check
reported a violation on a table that was in fact immutable — and would have reported success on a
database where the trigger had been dropped.

### `scripts/smoke-auth.sh`

Registers an account, reads the verification code out of the application log (the `log` mail
provider writes it there, which is why that provider is not a stub), verifies, signs in, rotates a
refresh token, replays it, enrols TOTP, completes an MFA challenge, changes a password, and requests
a reset. 48 assertions.

It clears the rate-limit buckets in the local Redis before starting, because the signup limiter is
3/hour per IP and fails closed. There is deliberately no HTTP endpoint that does this — such an
endpoint would be a way to turn the limiter off in production — so the script talks to Redis
directly, as a local harness resetting local infrastructure.

**Two real defects it found**, both of which read as correct code:

1. **Attempt counters never incremented.** `challenge.recordFailedAttempt(); save(); throw …` inside
   one `@Transactional` method rolls the increment back on the way out. The counter stayed at zero
   forever, so the 5-attempt cap that makes a 6-digit code safe was inert. The same shape silently
   un-revoked a refresh-token family after replay detection. Fixed by
   [`AttemptLedger`](backend/api/src/main/java/com/nexora/auth/domain/AttemptLedger.java), which
   commits those writes in their own transaction; the entity mutators were deleted so the mistake
   cannot be made again.
2. **"Password must not contain your username" never fired for a handle containing a digit.** The
   check folded the password (digits → letters) but not the identifier, so `smoke_1787836535` was
   never found inside the folded password.

Neither is visible by inspection, and neither would fail a unit test that asserted the method throws.

### `scripts/smoke-privacy.sh`

Registers two accounts and drives the visibility evaluator through the decisions that matter: default
public read (anonymous and authenticated), tightening profile visibility to `FRIENDS` and confirming
both readers now get `404 USER_NOT_FOUND`, field-level gating (a followers-only location hidden from a
non-follower and revealed after a follow), the bidirectional block, and the block cascade. 49
assertions.

The assertions are chosen to catch the failures that look like successes:

- a denial must be `404` with the resource's own code, never `403`, so "hidden" is indistinguishable
  from "absent";
- a hidden count must be `null`, not `0`, because a zero is a lie a client renders as a fact;
- a block must make the pair invisible **in both directions** even though only one side blocked;
- unblocking must **not** restore the follow the block destroyed;
- a setting reset to its default value must stay marked explicit, so a later change to the product
  default cannot silently move it.

**One real defect it found:**

3. **`Optional<Object[]>` from a native query is a trap.** `findChurn` returned
   `Optional<Object[]>`; for a pair with no churn history Spring Data returns a **present** `Optional`
   wrapping a zero-length array, so `row[0]` threw `ArrayIndexOutOfBoundsException` on the completely
   normal path — every first follow between two accounts was a `500`. Replaced with a typed projection
   interface, which cannot express that state.

Note what the smoke test caught here that a mock-based test could not: the bug was in the
_framework's_ behaviour at a boundary, not in our logic. A test that stubbed the repository would have
returned whatever the author assumed and passed.

### `scripts/smoke-posts.sh`

Two accounts, every audience value. Creates `PUBLIC`, `FOLLOWERS`, `FRIENDS`, `PRIVATE`, `CUSTOM` and
empty-`CUSTOM` posts and asserts exactly who can read each, anonymously and authenticated; that the
account-level ceiling narrows a post at write time; that a timeline omits invisible posts rather than
returning placeholders; that an unresolvable mention keeps the author's text and produces no link; that
reply settings are computed server-side; and that blocking retroactively hides an already-public post.
61 assertions.

**Two more real defects it found:**

4. **`? IS NULL` in a JPQL cursor predicate returns 500 on PostgreSQL.** The natural single query,
   `AND (:before IS NULL OR p.createdAt < :before)`, makes the driver send an untyped null and the
   server answers _"could not determine data type of parameter"_. Every **first page** — the most
   common request in the product — was a 500. Split into first-page and next-page queries, which is
   also the better plan.
5. **The near-duplicate check was gating post creation.** It refused a post whose normalised text had
   been published by three other accounts within a day. That sounds like anti-spam and is wrong: the
   most-duplicated bodies on any social platform are the innocent ones, so the fourth person to write
   "Happy birthday!" would have been told to put it in their own words. `SimHash`'s own class comment
   says it must never gate anything — the code violated its own documented contract. The duplication is
   now recorded as a signal for the moderation queue and the post goes through.

Defect 5 is worth dwelling on: it was found because this suite runs **fixed** bodies every time, so the
third consecutive run started failing. A suite that randomised its input to be "properly isolated"
would have passed forever and shipped the bug. Determinism caught it; isolation would have hidden it.
`scripts/smoke-posts.sh` now asserts explicitly that two accounts can post identical text.

### `scripts/smoke-social.sh`

Reactions and comments, 78 assertions. Proves that `PUT` on a reaction is genuinely idempotent (reacting
twice with the same type is `200`, not `409`), that changing type _moves_ the count rather than adding to
it, that the sharded counters and the post's own counter agree, and that the three comment gates — the
post's visibility, its reply scope, and the author's standing controls — are enforced independently.

The comment-moderation assertions are the ones worth having: a held comment is returned as **created**
with `pendingReview: true`, is visible to its own author, is invisible to everyone else, and does **not**
count toward the post's comment total until approved. Getting any one of those wrong produces shadow
banning, an inflated count, or a comment its author thinks was published.

**One design error caught before it shipped:** the sharded counter repository was first written as
`Repository<Object, Long>` to reuse Spring Data's `@Query` plumbing for a table with no entity. Spring
Data cannot build a repository for a non-entity domain type, so the application refused to start — the
right answer to a wrong idea. It is now a plain `JdbcTemplate` component, which is what "this is a
counter, never loaded" actually implies.

A second error was caught by reading the code rather than running it: a `reconcile` method computed
shards with `abs(hashtext(actor_id::text)) % 16` in SQL, which is **not** the same function as
`UUID.hashCode()` in Java. Totals would have summed correctly, which is exactly what made it dangerous —
nothing would look wrong until a later decrement hit a shard that had never been incremented and the
count silently drifted down. The method was removed rather than shipped; reconciliation has to bucket in
Java, and that is recorded in `TODO.md`.

### `scripts/smoke-friends.sh`

Friend requests, 128 assertions. This suite is not only about requests. Until the friend-request write
path existed, `socialgraph_friendship` had no producer, so the `FRIENDS` audience and every
`FRIENDS`-level privacy setting were **unreachable in practice** — evaluated correctly against a graph
that could never contain a friendship. The suite therefore walks a `FRIENDS` post and a `CLOSE_FRIENDS`
post from invisible, through a friendship, and back to invisible after an unfriend. That round trip is
the actual claim being tested.

The assertions that carry weight:

- **A decline and a settings refusal return the same code.** `FRIEND_REQUEST_NOT_PERMITTED` covers both
  "you were declined within 30 days" and "this account accepts no requests". The suite sends from an
  account that was declined and from one that never was, and asserts the two codes are byte-identical.
  If they differed, a requester could re-send to learn that a specific person looked at their request and
  said no, which is the whole harm declining is meant to avoid.
- **A cancel does not start a cooldown; a decline does.** The requester withdrawing is not a refusal by
  anybody, so the suite asserts a cancelled request can be re-sent immediately, while a declined one
  cannot.
- **A reciprocal send completes the friendship** rather than creating a mirrored second request. Both
  trays are asserted empty afterwards, and the response carries the _original_ request's id.
- **Accepting a request addressed to somebody else is `404`, not `403`** — a `403` would confirm the id
  exists, which is enough to learn that two other people are talking to each other.
- **Unfriending drops close-friend grants.** `addCloseFriend` refuses to add a non-friend, so a grant
  outliving its friendship would reach a state the write path forbids. The suite asserts the
  `CLOSE_FRIENDS` post stops resolving, not merely that the friendship is gone.

**Two real defects found by running it**, both of the "control you can enter but not exit" kind:

`RelationshipResponse.blocked` could never be `true`. The `canViewProfile` gate runs before the
relationship is loaded and denies a blocked pair _in either direction_, so the endpoint returned `404`
long before it could report a block. The field was permanently `false`, and a client written against it
would have shown "not blocked" for every account the caller had blocked. The field is gone.

Worse, and only visible once the first defect was understood: **there was no way to list your own
blocks.** `USERS_BLOCK_READ_OWN` was granted to the `USER` role and `BlockRepository.findByBlocker`
existed, but no endpoint used either. Combined with the `404`, blocking someone was a one-way door — the
blocker could not open that profile, could not read the relationship, and had no list to consult, so
unblocking required remembering a raw UUID. `GET /api/v1/graph/blocks` now exists and the suite asserts
the full round trip: block, find the account in the list, unblock, list is empty, relationship reads
again.

A third defect of the same family was found by extending this suite to follow approval:
**`FOLLOW_APPROVAL_REQUIRED` did not restrict who could follow an account, it stopped everyone.**
Every new follow edge landed in `PENDING`, a pending edge correctly grants no visibility, and no
endpoint could list or approve one — so switching the setting on made the account permanently
unfollowable and the pending rows piled up where nobody could see them. The suite now asserts the
whole path: a pending follower cannot read a `FOLLOWERS` post, the owner sees the request in a queue,
approving makes the edge active and the post readable, and rejecting leaves the requester unable to
see it.

### `scripts/verify-routes.sh`

Asserts that the route table in `docs/api/API_SPEC.md` matches the controllers. It exists because the
spec's paths drifted from the implementation almost immediately — the document specified
`/auth/signup`, `/auth/token/refresh` and an `/api/v1/social` prefix while the code served
`/auth/register`, `/auth/refresh` and `/api/v1/graph`, so a client written from the spec would have
404'd on most of the auth flow.

Correcting 76 rows by hand only resets the clock, so the block is generated by
`scripts/list-routes.sh` and this script fails when the committed copy is stale, printing a diff.
Verified to actually detect drift by tampering with one path and observing the failure, rather than
by trusting that it passes.

The generator also fails when any handler carries neither `@RequiresPermission` nor
`@PermitAnonymous`, which makes it a second, static check of the same invariant
`EndpointAuthorizationCoverage` enforces at boot. The two are independent and agree: 76 routes from
source, 76 declared at startup.

### `apps/web`, verified against the real API

`pnpm --filter @nexora/web build` succeeds: 7 routes, 105 kB shared JS, and the signed-out landing
page adds only 179 B of its own — brief §84 asks that an unauthenticated page not carry the whole
application bundle, and it does not.

Integration was checked by running both processes and walking the real path, not by asserting the
build output:

| Check                                                  | Result                                                                                        |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Landing page renders server-side                       | `200`, copy present                                                                           |
| `/login` renders                                       | `200`                                                                                         |
| `/feed` while signed out                               | `307` → `/login`, from the server-side gate                                                   |
| A post created through the API appears in the web feed | rendered HTML contained the body, author display name, handle and the `Public` audience badge |

That last row is the one that matters: it exercises browser → Next.js server → httpOnly session
cookie → Spring API → PostgreSQL → outbox → drain worker → fan-out → feed read → rendered HTML.
Nothing in the page is fixture data.

### `apps/web/e2e` — Playwright, 38 tests, 0 failures

Three specs (`accessibility`, `auth`, `feed`) run against the real API in a real browser, across a
desktop viewport and a Pixel 7 viewport. `38 passed (54.5s)`.

No mocking. A mocked E2E verifies that components render a fixture, which was never the part in
doubt; the interesting failures live in the seams — a cookie that is not stored, a field the server
nests one level deeper, a redirect that resolves somewhere else. The suite runs `pnpm build && pnpm
start`, not `next dev`, so the bundle under test is the one that would ship.

**Five real defects, found only by running the browser.** Every one of them passed the API suites,
because every one of them is a browser-or-contract fault rather than a backend fault:

1. **`login` returns its tokens nested; the web app read them flat.** `POST /auth/verify-email`
   returns `{accessToken, …}`, but `POST /auth/login` returns `{status, tokens: {accessToken, …},
newDevice}`. The hand-written client type declared the flat shape, so `accessToken` was
   `undefined`, an empty cookie was written, sign-in reported success, and `/feed` bounced straight
   back to `/login`. Nothing logged an error. This is the drift `packages/contracts` exists to
   prevent, and it is why `setSession` now throws on an absent token instead of writing `""`.
2. **`secure: process.env.NODE_ENV === 'production'` was compiled to `secure: true`.** `next build`
   replaces `process.env.NODE_ENV` with a literal, so the module-level constant was frozen at build
   time and the runtime environment was ignored entirely — the built output contained `secure:!0`
   with no branch left in it. A conditional the bundler has already decided is not a conditional.
   Now read per request from `NEXORA_COOKIE_SECURE`, defaulting to secure.
3. **Refresh could not write cookies during a render, and burned the token anyway.** Next.js only
   permits `cookies().set()` in a Server Action or Route Handler. During a page render the refresh
   call had already succeeded — so the server had rotated the family — and the new pair was then
   discarded because it could not be persisted. The browser kept a spent refresh token and every
   later request failed, recoverable only by clearing cookies by hand. Refresh moved to
   `middleware.ts`, which runs before the render and owns the response.
4. **`revalidatePath` fired before the post existed.** Fan-out happens in the outbox drain worker
   about a second after `POST /posts` returns, so revalidating immediately re-rendered a feed that
   did not contain the new post — and nothing revalidated again. The post stayed invisible until the
   user happened to reload, which reads exactly like the post was lost. The action now waits for the
   post to appear, bounded, before revalidating.
5. **Tab order made sign-in impossible without a pointer.** The "Forgot?" link sat between the
   identifier and password inputs in DOM order, so Tab from the identifier landed on the link and
   Enter navigated away mid-sign-in. Caught by the keyboard test, which is the entire reason that
   test exists.

Two of the accessibility findings were the _tests_ being wrong about correct markup, which is worth
recording because both mistakes are easy to repeat:

- `page.locator('body').click()` before `Tab` sets the sequential-focus starting point to the clicked
  element. Every clickable region sits after the skip link, so Tab moved _past_ it and the assertion
  failed against a page that was fine.
- The skip link cannot be reached by tabbing forward on `/login` or `/register` at all, because those
  pages autofocus their first field — correctly, on a screen whose only purpose is that one form. The
  assertion moved to the landing page, which is where a skip link earns its keep.

One product fix did come out of that: `<main id="main">` had no `tabIndex={-1}`, so following the
skip link scrolled without moving focus, leaving a screen-reader user exactly where they started.

This is **not** a WCAG audit and must not be read as one. Contrast on rendered text, screen-reader
comprehensibility and the usability of the whole flow all need manual testing with real assistive
technology, and that remains open.

### `packages/contracts` — the API's types, generated from the API

`apps/web` used to declare the server's response shapes by hand. One of those declarations was wrong,
and defect 1 above is what that cost: a type that had been true when written, was no longer true, and
nothing anywhere could notice.

The package fetches springdoc's document from the running API (70 paths, 60 schemas), commits it so
generation is reproducible without a backend, and emits types with `openapi-typescript`. Nothing in it
is hand-written except aliases that rename — and a rename cannot silently disagree with the server,
because if `LoginResponse` leaves the document the alias stops compiling.

Two details are what make this a fix rather than housekeeping:

**Every generated field is optional.** springdoc cannot infer non-nullability from a Java record, so it
declines to guess. That is the property worth having: `TokenResponse['accessToken']` is
`string | undefined`, so code cannot assume a token is present — it has to narrow, in one place
(`lib/session.ts#toSessionTokens`), and say what happens when it is absent. The missing step in the
original defect was exactly this one.

**The old bug is now an asserted compile error.** `packages/contracts/src/assertions.ts` is checked by
`tsc --noEmit`, which is the whole test — a `@ts-expect-error` fails the build if the error it expects
stops happening. So these hold as regressions, not as comments:

```ts
// @ts-expect-error LoginResponse has no top-level accessToken — the tokens are nested under `tokens`.
export type LoginResponseHasNoTopLevelAccessToken = LoginResponse['accessToken'];

// @ts-expect-error accessToken is optional in the contract, so it is not assignable to a required string.
const _cannotSkipNarrowing: { accessToken: string; refreshToken: string } = {} as TokenResponse;
```

A committed document can go stale, and a stale contract is exactly as dangerous as a hand-written one —
it type-checks perfectly and describes a server that no longer exists. `pnpm --filter @nexora/contracts
check` re-fetches the document and fails on any difference; it runs in the `e2e` job, which already has
the API booted. Key order is normalised before comparison, because springdoc builds the document from a
hash map and an unstable ordering would produce failures that mean nothing and teach everyone to ignore
the check.

Getting the document at all required fixing a real inconsistency in the authorization control, which is
recorded in `TODO.md`: `EndpointAuthorizationCoverage` exempted framework handlers by declaring package
and logged a clean startup, while `AuthorizationInterceptor` had no such exemption and returned `403`
for the same handlers — under a comment claiming springdoc was already covered there. Both now share one
definition. Coverage is unchanged at 85 declared / 19 anonymous, so nothing of ours was swept in.

### `.github/workflows/ci.yml`

Four jobs. `static` compiles the backend, fails on any compiler warning, parses every shell
script, and runs the route-inventory check — no services, so a broken PR fails in under two
minutes. `verify` boots the application against real PostgreSQL 16 and Redis 7 service containers
and runs `verify-all.sh`, then asserts the startup authorization-coverage line appeared and that
the log contains no unhandled exceptions. `e2e` boots the same stack plus the Next.js app, asserts the
committed OpenAPI contract still matches the running API, and runs the Playwright suite in headless
Chromium. `frontend` builds `packages/*` and typechecks.

`verify` and `e2e` are separate jobs because they check different seams, and defect 1 above is the
argument for keeping both: the API suites asserted the login response correctly and passed, while
sign-in was completely broken in a browser.

There is deliberately **no `mvn test` step**, because there is no JUnit suite. A step that ran zero
tests and reported green would be worse than no step at all: the badge would imply coverage that
does not exist. Dependency, SAST and container scanning are absent for the same reason — no scanner
is configured, and a disabled scan that always passes is a false negative with a checkmark beside
it.

Making the suites runnable in CI took a real change, not just a workflow file. All seven scripts
reached PostgreSQL and Redis through `docker exec nexora-postgres …`, which works on a laptop
running `scripts/dev-up.sh` and nowhere else — a GitHub Actions service container has a generated
name. `scripts/lib/nexora-lib.sh` now resolves access at runtime, preferring a direct client and
falling back to `docker exec`, and six byte-identical copies of `clear_rate_limits` collapsed into
one. Verified by re-running all nine suites through the refactored path: 507 assertions, 0
failures, unchanged.

## Commands

```bash
# Verification that runs today
scripts/dev-up.sh                                    # start PG + Redis + MinIO on non-colliding ports
scripts/verify-schema.sh                             # schema invariants against the live database
scripts/smoke-auth.sh                                # the auth flow end to end, 48 assertions
scripts/smoke-privacy.sh                             # visibility evaluator end to end, 49 assertions
scripts/smoke-posts.sh                               # post audiences end to end, 61 assertions
scripts/smoke-social.sh                              # reactions and comments, 78 assertions
scripts/smoke-friends.sh                             # friend requests, follow approval, block list, 128 assertions
scripts/smoke-feed.sh                                # the whole feed pipeline, 61 assertions
scripts/smoke-notifications.sh                       # notifications end to end, 82 assertions
scripts/verify-routes.sh                             # API_SPEC.md route block matches the source
scripts/verify-all.sh                                # all nine suites, one summary
scripts/mvnq.sh -pl api -am compile                  # quiet Maven: prints only warnings and the verdict

# Backend
cd backend
./mvnw test                                          # unit only, fast
./mvnw verify                                        # + integration (Testcontainers: PG, Redis, MinIO)
./mvnw test -Dtest='*ArchTest'                       # module boundaries, layers, guard purity
./mvnw test -Dtest='*AuthorizationTest,*MatrixTest'  # the hard floor
./mvnw -pl api test -Dtest=PostVisibilityAuthorizationTest

# Web — the Playwright suite is real and runs today. Needs the API already running,
# because Playwright cannot usefully own a Maven process that needs a migrated database first:
#   scripts/dev-up.sh
#   cd backend/api && mvn spring-boot:run 2>&1 | tee /tmp/nexora-api.log
pnpm --filter @nexora/web test:e2e                   # Playwright, 38 tests, chromium + Pixel 7
pnpm --filter @nexora/web test:e2e -- --project=chromium
pnpm --filter @nexora/web typecheck                  # tsc --noEmit

# Not written yet — listed as intent, not as available commands:
#   pnpm --filter @nexora/web test                   # Vitest unit + component
#   pnpm --filter @nexora/web test:a11y              # axe per component

# Mobile
cd apps/mobile
flutter test                                         # unit + widget + golden
flutter test integration_test/                       # journeys on a device or emulator
flutter analyze

# Everything a PR gate runs
pnpm verify && cd backend && ./mvnw verify && cd .. && pnpm lint && pnpm typecheck && pnpm test
```

## The hard floor

> **Status: not yet written.** This is the intended suite, listed here so it can be built against a
> fixed target. The one entry that is live today is `EndpointAuthorizationCoverage`, which is enforced
> at application startup rather than by a test — see the table above. Do not read this section as a
> description of current coverage.

These fail the build regardless of coverage numbers, and are **never** skipped, quarantined or
`@Disabled`. Weakening one is treated as a security incident, not a maintenance task.

| Suite                                 | Asserts                                                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EndpointAuthorizationCoverageTest`   | Every controller method declares `@PermitAnonymous` or an authorization annotation. **Also checked at application startup**, so an undeclared endpoint cannot boot |
| `PostVisibilityAuthorizationTest`     | 6 audience values × 10 viewer relationships × 6 author account states. Enumerates the enums, so adding a value fails until handled                                 |
| `PrivacyDecisionServiceMatrixTest`    | Every privacy setting × every relationship, exhaustive                                                                                                             |
| `VisibilityEvaluatorOrderingTest`     | The evaluation order is deleted → block → state → audience → setting → mute/restrict → label, proven by the denial reason when several rules would deny            |
| `VisibilityEvaluatorFailClosedTest`   | An exception inside the evaluator denies, never allows                                                                                                             |
| `BlockSemanticsMatrixTest`            | Every surface, from both the blocker's and the blocked party's side                                                                                                |
| `NotFoundIndistinguishabilityTest`    | Status, body **and p95 timing** identical for private and absent                                                                                                   |
| `CaseBoundMessageAccessTest`          | Each of the nine DM-access conditions independently blocks; `SUPER_ADMIN` is denied                                                                                |
| `RoleDenyInvariantTest`               | The T&S ladder's permissions have an empty intersection with `billing:*`, secrets, and staff management                                                            |
| `AuditCoverageForPrivilegedReadsTest` | Every privileged action writes a `security_audit_event`                                                                                                            |
| `ModuleBoundaryArchTest`              | Module imports, no cross-module JPA relations, no cycles                                                                                                           |
| `SchemaOwnershipTest`                 | No foreign key crosses a module prefix, checked against the real migrated schema                                                                                   |
| `QueryCountAssertion`                 | A 20-item feed page executes ≤ 6 queries                                                                                                                           |
| `GuardDeclarationMatchesDocsTest`     | Annotations match `docs/security/RBAC_MATRIX.md`. Doc drift is a build failure                                                                                     |
| Copy checks                           | No text implying end-to-end encryption or AI moderation                                                                                                            |

## Coverage

> **Status: no coverage gate is configured yet.** The thresholds below are the target.

A smoke detector, not a quality measure. `platform` 90 % line / 85 % branch · module `domain` 85 / 80 ·
`web` controllers 70 · `infrastructure` 60 (covered by integration tests instead) · web components and
mobile widgets 70.

We do not chase a global number. **An untested authorization path fails the build at 100 % coverage**,
and that is the property we care about.

## Rules

1. **A bug fix ships with a test that fails without it.** No exceptions.
2. **No `@Disabled`, `.skip`, `.only` on `main`.** A quarantined test is a ticket with an owner and a
   7-day deadline in `TODO.md`.
3. **Deterministic or deleted.** Time comes from an injected `Clock`, randomness from a seeded source,
   no `sleep`, no ordering dependence between tests.
4. **Real dependencies in integration tests.** PostgreSQL, Redis and MinIO in containers. No H2, no
   embedded Redis, no in-memory S3 — they diverge exactly where it matters.
5. **Synthetic test data only.** Never a copy of production data, in any environment, ever.
6. **Fixtures are builders, not SQL dumps.** `TestFixtures.user().withHandle("x").friendsWith(other)`
   so a schema change breaks compilation rather than producing a silently wrong fixture.

## Critical journeys

> **Status: 6 of 25 implemented.** Journey 1 (register → verify → sign in → manage sessions) by
> `scripts/smoke-auth.sh`; the block-semantics and privacy-settings journeys by
> `scripts/smoke-privacy.sh`; the compose-and-audience journey by `scripts/smoke-posts.sh`; the
> react-and-comment and comment-moderation journeys by `scripts/smoke-social.sh`. The remaining 19
> depend on modules that do not exist yet.

25 end-to-end journeys ([§10](docs/testing/TEST_STRATEGY.md)) cover register through moderation appeal,
block semantics, offline posting, and the version floor. Journeys 1–20 run on **every pull request**;
the full set runs nightly on web and mobile.

A flaky critical journey is a **P1 bug with an owner**, not something to re-run.

## Load tests

Six stages in [`docs/testing/TEST_STRATEGY.md`](docs/testing/TEST_STRATEGY.md) §11, all currently
**not yet run**. Results are committed to `docs/operations/load-results/` with the exact topology that
produced them.

Until a stage has a committed result we do not claim that level of capacity. The honest statement is
_"designed to scale; benchmarked to [the highest completed stage]."_
