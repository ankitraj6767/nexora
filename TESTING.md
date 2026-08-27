# Testing

Full strategy: [`docs/testing/TEST_STRATEGY.md`](docs/testing/TEST_STRATEGY.md).

## What is actually verified today

Most of this document describes the intended suite. This section describes what has been
**run and observed to pass**, so the two are never confused. Everything below runs against real
PostgreSQL and Redis in containers — no stubs, no mocks.

| Check | Command | Status |
| --- | --- | --- |
| `platform` and `api` compile clean | `scripts/mvnq.sh -pl api -am compile` | passing, zero warnings |
| All 12 Flyway migrations apply | boot the API; Flyway runs at startup | passing, 186 tables |
| Hibernate validates every entity against the migrated schema | `spring.jpa.hibernate.ddl-auto=validate` at boot | passing |
| Deny-by-default endpoint coverage | enforced at startup by `EndpointAuthorizationCoverage` | passing, 50 endpoints declared / 17 anonymous |
| Schema invariants | `scripts/verify-schema.sh` | passing |
| Auth flow end to end | `scripts/smoke-auth.sh` | passing, 48 assertions |
| Privacy and visibility end to end | `scripts/smoke-privacy.sh` | passing, 49 assertions |
| Post audiences end to end | `scripts/smoke-posts.sh` | passing, 61 assertions |
| **All of the above** | `scripts/verify-all.sh` | passing, **158 assertions** |

The JUnit suites in [The hard floor](#the-hard-floor) are **not yet written**. The two shell
scripts exist because a running system that can be exercised end to end catches a different class
of defect than a unit test, and it catches it earlier — both of the bugs described below were found
this way and would have passed any reasonable unit test.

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
*framework's* behaviour at a boundary, not in our logic. A test that stubbed the repository would have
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
   server answers *"could not determine data type of parameter"*. Every **first page** — the most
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

## Commands

```bash
# Verification that runs today
scripts/dev-up.sh                                    # start PG + Redis + MinIO on non-colliding ports
scripts/verify-schema.sh                             # schema invariants against the live database
scripts/smoke-auth.sh                                # the auth flow end to end, 48 assertions
scripts/smoke-privacy.sh                             # visibility evaluator end to end, 49 assertions
scripts/smoke-posts.sh                               # post audiences end to end, 61 assertions
scripts/verify-all.sh                                # all four suites, one summary
scripts/mvnq.sh -pl api -am compile                  # quiet Maven: prints only warnings and the verdict

# Backend
cd backend
./mvnw test                                          # unit only, fast
./mvnw verify                                        # + integration (Testcontainers: PG, Redis, MinIO)
./mvnw test -Dtest='*ArchTest'                       # module boundaries, layers, guard purity
./mvnw test -Dtest='*AuthorizationTest,*MatrixTest'  # the hard floor
./mvnw -pl api test -Dtest=PostVisibilityAuthorizationTest

# Web
pnpm --filter @nexora/web test                       # Vitest unit + component
pnpm --filter @nexora/web test:a11y                  # axe per component
pnpm --filter @nexora/web test:e2e                   # Playwright
pnpm --filter @nexora/web test:e2e -- --grep @critical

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

| Suite | Asserts |
| --- | --- |
| `EndpointAuthorizationCoverageTest` | Every controller method declares `@PermitAnonymous` or an authorization annotation. **Also checked at application startup**, so an undeclared endpoint cannot boot |
| `PostVisibilityAuthorizationTest` | 6 audience values × 10 viewer relationships × 6 author account states. Enumerates the enums, so adding a value fails until handled |
| `PrivacyDecisionServiceMatrixTest` | Every privacy setting × every relationship, exhaustive |
| `VisibilityEvaluatorOrderingTest` | The evaluation order is deleted → block → state → audience → setting → mute/restrict → label, proven by the denial reason when several rules would deny |
| `VisibilityEvaluatorFailClosedTest` | An exception inside the evaluator denies, never allows |
| `BlockSemanticsMatrixTest` | Every surface, from both the blocker's and the blocked party's side |
| `NotFoundIndistinguishabilityTest` | Status, body **and p95 timing** identical for private and absent |
| `CaseBoundMessageAccessTest` | Each of the nine DM-access conditions independently blocks; `SUPER_ADMIN` is denied |
| `RoleDenyInvariantTest` | The T&S ladder's permissions have an empty intersection with `billing:*`, secrets, and staff management |
| `AuditCoverageForPrivilegedReadsTest` | Every privileged action writes a `security_audit_event` |
| `ModuleBoundaryArchTest` | Module imports, no cross-module JPA relations, no cycles |
| `SchemaOwnershipTest` | No foreign key crosses a module prefix, checked against the real migrated schema |
| `QueryCountAssertion` | A 20-item feed page executes ≤ 6 queries |
| `GuardDeclarationMatchesDocsTest` | Annotations match `docs/security/RBAC_MATRIX.md`. Doc drift is a build failure |
| Copy checks | No text implying end-to-end encryption or AI moderation |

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

> **Status: 4 of 25 implemented.** Journey 1 (register → verify → sign in → manage sessions) by
> `scripts/smoke-auth.sh`; the block-semantics and privacy-settings journeys by
> `scripts/smoke-privacy.sh`; the compose-and-audience journey by `scripts/smoke-posts.sh`. The
> remaining 21 depend on modules that do not exist yet.

25 end-to-end journeys ([§10](docs/testing/TEST_STRATEGY.md)) cover register through moderation appeal,
block semantics, offline posting, and the version floor. Journeys 1–20 run on **every pull request**;
the full set runs nightly on web and mobile.

A flaky critical journey is a **P1 bug with an owner**, not something to re-run.

## Load tests

Six stages in [`docs/testing/TEST_STRATEGY.md`](docs/testing/TEST_STRATEGY.md) §11, all currently
**not yet run**. Results are committed to `docs/operations/load-results/` with the exact topology that
produced them.

Until a stage has a committed result we do not claim that level of capacity. The honest statement is
*"designed to scale; benchmarked to [the highest completed stage]."*
