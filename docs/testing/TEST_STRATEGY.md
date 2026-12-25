# Nexora — Test Strategy

> What we test, at which level, and which tests are **build-blocking gates** rather than advisory.
> Authorization defects are P0 by policy (`../ROADMAP.md`), so authorization tests are gates.

---

## 1. Shape

Not a pyramid — a pyramid with a hard floor. Some categories are small in count and absolute in
authority.

```
                    ┌──────────────────────┐
                    │  Load  (k6)          │  weekly + pre-release, staging
                    ├──────────────────────┤
                    │  E2E  (~40 journeys) │  every PR (critical) + nightly (full)
                    ├──────────────────────┤
                    │  Contract / API      │  every PR
                    ├──────────────────────┤
                    │  Integration         │  every PR — Testcontainers, real PG + Redis + MinIO
                    ├──────────────────────┤
                    │  Unit                │  every PR — pure domain logic
                    └──────────────────────┘
   ═══════════════════════════════════════════════════════════════
   HARD FLOOR — these fail the build regardless of the pyramid:
     • Authorization matrices        • Privacy visibility matrices
     • Endpoint authorization coverage (deny-by-default)
     • Module boundary + schema ownership (ArchUnit)
     • Audit coverage for privileged actions
     • Query-count assertions (N+1)
     • Copy checks (no E2EE claim, no AI-moderation claim)
   ═══════════════════════════════════════════════════════════════
```

Coverage targets, stated honestly as what they are — a smoke detector, not a quality measure:

| Scope                                                           | Line | Branch | Rationale                                     |
| --------------------------------------------------------------- | ---- | ------ | --------------------------------------------- |
| `platform` (error, security, ratelimit, pagination, text, http) | 90 % | 85 %   | Everything depends on it                      |
| Module `domain` packages                                        | 85 % | 80 %   | Where the rules live                          |
| Module `web` (controllers)                                      | 70 % | —      | Thin adapters; the real coverage is API tests |
| `infrastructure`                                                | 60 % | —      | Covered by integration tests instead          |
| Web/admin components                                            | 70 % | —      |                                               |
| Mobile widgets + providers                                      | 70 % | —      |                                               |

We do not chase a global number. **An untested authorization path fails the build at 100 % line
coverage**, and that is the property we actually care about.

---

## 2. Unit tests

`backend/*/src/test/java/**` — JUnit 5, AssertJ, Mockito for ports only, jqwik for properties.

| Target              | Examples                                                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure domain logic   | `TriageScorerTest` (golden fixtures incl. the worked example in `MODERATION_SYSTEM.md` §4.3), `StrikeDecayTest` (property over issue dates × severities), `FeedScoreCalculatorTest`, `HandleValidatorTest` |
| Guards              | One truth-table test per guard: allow, deny-forbidden, deny-not-found                                                                                                                                      |
| Platform primitives | `Uuid7Test` (monotonic within a millisecond, correct version and variant bits, 10 M-iteration uniqueness), `SignedCursorBindingTest`, `LinearScannerTest`, `RedactorTest`, `TokenBucketLimiterTest`        |
| Property-based      | `ContentEntityExtractorFuzzTest` (10 000 adversarial inputs, asserts p99 < 5 ms and no exception), `Uuid7OrderingTest`, `SimHashDistanceTest`                                                              |

Rules: no Spring context, no database, deterministic (`Clock` is injected — `platform.time.Clock`
exists precisely so no test sleeps), and a `Clock`-free time-dependent test fails review.

## 3. Integration tests

Testcontainers: PostgreSQL 16, Redis 7, MinIO. One container set per Gradle/Maven module, reused
across the class via `@Testcontainers(disabledWithoutDocker = false)` and a static container so the
suite does not pay startup per test.

| Target             | Examples                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrations         | `MigrationTest` runs every Flyway migration against an empty database and asserts the resulting schema matches a committed snapshot                                         |
| Schema ownership   | `SchemaOwnershipTest` queries `information_schema.table_constraints` and asserts **no foreign key crosses a module prefix** — the extraction-readiness guarantee            |
| Repositories       | Real SQL against real PostgreSQL. No H2, ever: H2 does not have `tsvector`, `pg_trgm`, partitioning, or `FOR UPDATE SKIP LOCKED`, which are exactly the things we depend on |
| Partitioning       | `PartitionRoutingTest` inserts across partition keys and asserts pruning appears in `EXPLAIN`                                                                               |
| Concurrency        | `CaseAssignmentConcurrencyTest` — 200 concurrent claimers, asserts **exactly one winner per case**                                                                          |
| Outbox             | `OutboxDrainTest` (crash between commit and publish loses nothing), `IdempotentConsumerTest` (duplicate delivery is a no-op)                                                |
| Redis degradation  | `RedisDownDegradationTest` stops the container mid-suite: core posting/reading still works, security-critical limiters fail **closed**, read budgets fail open              |
| Object storage     | `SignedUrlTtlAndScopeTest`, `MediaKeyEntropyTest`, `OrphanUploadReaperTest` against MinIO                                                                                   |
| Audit immutability | `AuditAppendOnlyTest` asserts `UPDATE` and `DELETE` raise; `AuditHashChainTest` asserts tampering is detected                                                               |
| N+1                | `QueryCountAssertion` (Hibernate statement inspector). **A 20-item feed page must execute ≤ 6 queries; the test fails on the 7th**                                          |

## 4. API tests

`@SpringBootTest(webEnvironment = RANDOM_PORT)` with real containers. Every endpoint in
`../api/API_SPEC.md` §2 has at least: happy path, unauthenticated, unauthorized, validation failure,
not-found, and rate-limited.

| Property asserted                     | Test                                                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Error envelope shape on every failure | `ErrorEnvelopeContractTest` — walks every `ErrorCode` and asserts the body has exactly `code`, `message`, `requestId`, optional `details`, and **no stack trace, no internal field** |
| Every code is documented              | `ErrorCodeDocumentationTest` diffs the `ErrorCode` enum against `API_SPEC.md` §4                                                                                                     |
| Cursor pagination correctness         | `CursorPaginationTest` — no duplicates and no skips across pages while rows are inserted concurrently                                                                                |
| No offset parameter exists            | `NoOffsetPaginationTest` asserts no controller accepts `page` or `offset`                                                                                                            |
| Idempotency                           | `IdempotencyScopeTest` — the same key from another actor does not collide; a changed fingerprint returns `IDEMPOTENCY_KEY_REUSED`                                                    |
| Version floor                         | `AppVersionFloorTest` — a stale client gets `426` with an upgrade URL, and can still reach `/auth/login` to be told so                                                               |
| Unknown JSON property rejected        | `StrictDeserializationTest`                                                                                                                                                          |

## 5. Authorization tests — the hard floor

Treated as P0. A failure here blocks the build and is never skipped, quarantined, or `@Disabled`.

| Test                                                                                                                                                                              | Asserts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EndpointAuthorizationCoverageTest`                                                                                                                                               | Every `@RestController` method has `@PermitAnonymous` or an authorization declaration. **Also enforced at application startup**, so an undeclared endpoint cannot even boot                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `NegativeAuthorizationTest`                                                                                                                                                       | Reflectively enumerates every `@RestController` handler under `com.nexora` and drives each through the real `AuthorizationInterceptor` (no DB, no Spring context): every handler has `@RequiresPermission` or `@PermitAnonymous`; a `USER`, `CREATOR` or `BUSINESS` principal lacking the route's permission gets `FORBIDDEN`; an anonymous caller gets `UNAUTHENTICATED` on every non-`@PermitAnonymous` handler; no product role holds any `admin:*`, `moderation:*`, `audit:*`, flags-write or config-write permission (sole, named exception: `audit:log:read:own-actions`). Own CI job, `negative-authorization` |
| `PostVisibilityAuthorizationTest`                                                                                                                                                 | Full matrix: 6 audience values × {author, close friend, friend, follower, followed-by, FoF, stranger, anonymous, blocker, blocked} × {ACTIVE, DEACTIVATED, SUSPENDED, BANNED, DELETION_PENDING, DELETED} author states. Enumerates the enums, so a new value fails until handled                                                                                                                                                                                                                                                                                                                                      |
| `PrivacyDecisionServiceMatrixTest`                                                                                                                                                | Every privacy setting × every relationship, exhaustive over both enums                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `VisibilityEvaluatorOrderingTest`                                                                                                                                                 | Denial reason is correct when several rules would deny — proves the order is deleted → block → state → audience → setting → mute/restrict → label                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `VisibilityEvaluatorFailClosedTest`                                                                                                                                               | Injects a repository exception; asserts `DENY_NOT_FOUND`, never allow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `BlockSemanticsMatrixTest`                                                                                                                                                        | Every surface in `PRIVACY_MODEL.md` §4.1, from both sides                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `NotFoundIndistinguishabilityTest`                                                                                                                                                | Status, body **and p95 timing** identical for "private" and "absent"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ConversationMembershipAuthorizationTest`                                                                                                                                         | Non-members get `404` on every messaging endpoint and on the WS subscription                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `CaseBoundMessageAccessTest`                                                                                                                                                      | Each of the nine DM-access conditions independently blocks; `SUPER_ADMIN` is denied                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `EvidenceWindowViolationTest`                                                                                                                                                     | An out-of-window message id raises a security event, not a `403`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `NoRoleInRequestPayloadArchTest`                                                                                                                                                  | No `*Request` type has `role`, `roles`, `permissions`, `isStaff`, `verified`, `strikeCount`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `ProfileUpdateIgnoresRoleTest`                                                                                                                                                    | A payload containing `role` is rejected, and the role is unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `RoleDenyInvariantTest`                                                                                                                                                           | The T&S ladder's effective permissions have an **empty intersection** with `billing:*`, `security:secret:rotate`, `admin:staff:create`, `admin:role:grant`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `AnalystAggregateOnlyTest`                                                                                                                                                        | `ANALYST` holds only aggregate permissions; no individual-level path exists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `AdminHasNoEnforcementPowerTest`                                                                                                                                                  | `ADMIN` holds no `moderation:decision:*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `SelfGrantDeniedTest`, `GrantCeilingTest`, `TwoPersonApprovalDistinctActorTest`, `NotOriginalDeciderGuardTest`, `StaffAccountHasNoProductRoleTest`, `CommunityModeratorScopeTest` | The separation-of-duties invariants in `RBAC_MATRIX.md` §5.4                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `AuditCoverageForPrivilegedReadsTest`                                                                                                                                             | Every `@Privileged` method emits a `security_audit_event`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GuardDeclarationMatchesDocsTest`                                                                                                                                                 | Parses `RBAC_MATRIX.md` §6 and compares against the annotations found by reflection. Documentation drift is a build failure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

## 6. Architecture tests

ArchUnit, in `backend/api/src/test/java/com/nexora/platform/architecture/`:

`ModuleBoundaryArchTest` (api-only imports, platform independence, no cross-module JPA relations,
no cycles) · `LayerArchTest` (web must not reach infrastructure) ·
`GuardPurityArchTest` (guards never write or publish) ·
`ApiSurfaceArchTest` (no `Stream`, lazy proxy, or entity crosses a module `api`) ·
`NoConsoleOutputArchTest` · `SecureRandomArchTest` (no `java.util.Random` for security values) ·
`NoDynamicPatternCompileArchTest`.

## 7. Contract tests

| Direction             | Mechanism                                                                                                                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server → spec         | springdoc generates `openapi.json` at build; committed to `packages/contracts/openapi/`                                                                                       |
| Breaking-change gate  | `oasdiff` compares the PR's spec against `main`; **any** breaking change to `v1` fails CI                                                                                     |
| Spec → TS client      | `openapi-typescript`; `apps/web` and `apps/admin` typecheck against it, so a server change that breaks the web build is caught in the same PR                                 |
| Spec → Dart client    | `openapi-generator` with lenient decoding; `flutter analyze` in CI                                                                                                            |
| Runtime verification  | The `api-contract` CI job exercises both generated clients against a running API                                                                                              |
| Forward compatibility | `UnknownFieldToleranceTest` feeds each client a response containing extra fields and asserts it decodes — proving an additive server change cannot break a shipped mobile app |

## 8. Web tests

| Level         | Tool                                                         | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit          | Vitest                                                       | Hooks, formatters, cursor decoding, the API client's retry and refresh logic. In CI today: `pnpm --filter @nexora/web test` (`src/**/*.test.ts`, node environment) in the `frontend` job                                                                                                                                                                                                                                                      |
| Component     | Vitest + Testing Library                                     | Every design-system component, and **every required state** from `SCREEN_INVENTORY.md`                                                                                                                                                                                                                                                                                                                                                        |
| Accessibility | `vitest-axe` per component + `@axe-core/playwright` per page | Target: no blocking accessibility defects. `e2e/accessibility.spec.ts` covers keyboard/focus behavior; `e2e/a11y.spec.ts` runs axe on five public pages, blocking serious/critical WCAG 2.0/2.1 A/AA findings (minor/moderate advisory). All five passed desktop and mobile in [CI 483](https://github.com/ankitraj6767/nexora/actions/runs/51836960173); complete application and manual assistive-technology coverage remain release gates. |
| Visual        | Playwright screenshots                                       | Design-system components and key screens, light and dark                                                                                                                                                                                                                                                                                                                                                                                      |
| E2E           | Playwright                                                   | §10                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Security      | Playwright                                                   | `xss-payloads.spec.ts` (20 payloads × 6 fields), `csrf.spec.ts`, `open-redirect.spec.ts`                                                                                                                                                                                                                                                                                                                                                      |
| Copy          | Vitest                                                       | `no-e2ee-claims.spec.ts` — scans every locale file for banned phrases                                                                                                                                                                                                                                                                                                                                                                         |
| Performance   | Lighthouse CI                                                | Budgets: LCP ≤ 2.5 s, CLS ≤ 0.1, INP ≤ 200 ms, JS ≤ 180 KB gzipped on the landing page                                                                                                                                                                                                                                                                                                                                                        |

## 9. Mobile tests

| Level         | Tool                                                 | Scope                                                                                                                                                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit          | `flutter_test`                                       | Riverpod providers, repositories against a mocked Dio, offline queue semantics, cursor handling                                                                                                                                                                                                                                       |
| Widget        | `flutter_test`                                       | Every design-system widget and every required state                                                                                                                                                                                                                                                                                   |
| Golden        | `flutter_test` golden files                          | Design system, light and dark, at 1.0× and 2.0× text scale                                                                                                                                                                                                                                                                            |
| Integration   | `integration_test`                                   | §10 journeys on an emulator                                                                                                                                                                                                                                                                                                           |
| Performance   | `integration_test` + timeline                        | Feed scroll: **no frame over 16 ms at p99** on a low-end device profile. This is a gate, and it is the reason `PERSONAS.md` P7's 4 GiB device is in the matrix. In CI today: `feed_scroll_perf_test.dart` on `flutter-tester` in the `mobile` job, with the looser host thresholds described in `apps/mobile/README.md` → Performance |
| Size          | CI                                                   | Universal release APK against `apps/mobile/tool/apk_budget.json` (`tool/check_apk_size.sh`); the build fails when exceeded. Runs only where an Android SDK is present. The universal APK bounds every per-ABI split                                                                                                                   |
| Offline       | `integration_test`                                   | Airplane mode mid-post: the post is queued, survives a process kill, and sends on reconnect                                                                                                                                                                                                                                           |
| Accessibility | `flutter_test` semantics + manual TalkBack/VoiceOver | Semantics on every interactive widget; manual pass is a release gate                                                                                                                                                                                                                                                                  |

## 10. Critical E2E journeys

Every one of these runs on **every PR** (web) and **nightly** (web + mobile). A failure blocks the
merge; there is no "flaky, re-run it" allowance for this list — a flaky critical journey is itself a
P1 bug with an owner.

| #   | Journey                                                                              | Web        | Mobile |
| --- | ------------------------------------------------------------------------------------ | ---------- | ------ |
| 1   | Register → verify → onboard → land on feed                                           | ✅         | ✅     |
| 2   | Log in → MFA → new-device verification                                               | ✅         | ✅     |
| 3   | Forgot password → reset → all sessions revoked                                       | ✅         | —      |
| 4   | Complete onboarding with every step skipped                                          | ✅         | ✅     |
| 5   | Follow a user → their post appears in Following                                      | ✅         | ✅     |
| 6   | Send friend request → accept → `FRIENDS` post becomes visible                        | ✅         | ✅     |
| 7   | Create a text post → appears in own feed and profile                                 | ✅         | ✅     |
| 8   | Upload two images → post → variants render with correct alt text                     | ✅         | ✅     |
| 9   | React → count updates → unreact → rolls back                                         | ✅         | ✅     |
| 10  | Comment → reply → sort by most-liked                                                 | ✅         | ✅     |
| 11  | Receive a notification → open it → deep-link lands correctly                         | ✅         | ✅     |
| 12  | Send a DM → delivered → read receipt                                                 | ✅         | ✅     |
| 13  | DM from a non-friend lands in Requests with no notification                          | ✅         | ✅     |
| 14  | Block a user → every surface returns not-found, both ways                            | ✅         | ✅     |
| 15  | Report content → case appears in the correct queue                                   | ✅         | ✅     |
| 16  | Moderator claims → decides → subject sees a notice citing the rule                   | ✅ (admin) | —      |
| 17  | Subject appeals → a different reviewer overturns → content restored, strike expunged | ✅ (admin) | —      |
| 18  | Change post audience `PUBLIC` → `FRIENDS` → a stranger gets `404`                    | ✅         | ✅     |
| 19  | Set profile to `NO_ONE` → anonymous visitor gets 404 and `noindex`                   | ✅         | —      |
| 20  | Create a community → set to private → a non-member gets `404` on the slug            | ✅         | ✅     |
| 21  | Request data export → download → manifest hashes verify                              | ✅         | —      |
| 22  | Request deletion → account invisible → cancel within grace → restored                | ✅         | —      |
| 23  | Offline: compose a post → reconnect → it publishes exactly once                      | —          | ✅     |
| 24  | Stale app version → `426` → forced-update screen                                     | —          | ✅     |
| 25  | Suspended account can log in, read, appeal and export                                | ✅         | ✅     |

## 11. Load tests

k6 against staging. Results committed to `docs/operations/load-results/` with the exact topology that
produced them. **Until a stage has a committed result, we do not claim that level of capacity**
(`SCALING_STRATEGY.md` §8, `PRD.md` P5).

The suite lives in `tests/load/` (profiles `smoke`, `s1`, `s2`, `s3`; S2/S3 need distributed k6). How to run it
is in [`tests/load/README.md`](../../tests/load/README.md); design and rules are in
[`LOAD_TESTING.md`](LOAD_TESTING.md).

| Stage | Concurrent VUs     | Mix                                                                                            | Pass criteria                                                                 | Status          |
| ----- | ------------------ | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | --------------- |
| S1    | 1 000              | 70 % feed read · 10 % post detail · 8 % reaction · 5 % comment · 4 % post create · 3 % message | p95 < 300 ms, error < 0.1 %, DB CPU < 50 %                                    | **Not yet run** |
| S2    | 10 000             | same                                                                                           | p95 < 500 ms, error < 0.5 %, no connection saturation, fan-out lag p95 < 30 s | **Not yet run** |
| S3    | 100 000            | same                                                                                           | p95 < 800 ms, error < 1 %, documented topology                                | **Not yet run** |
| Spike | 0 → 20 000 in 60 s | feed-read heavy                                                                                | Autoscaling stabilises < 5 min, 5xx < 1 %                                     | **Not yet run** |
| Soak  | 5 000 for 12 h     | mixed                                                                                          | No memory growth trend, no connection leak, no unbounded Redis growth         | **Not yet run** |
| Abuse | 1 000 hostile      | credential stuffing · cursor walk · DM fan-out · upload flood                                  | Limiters engage; legitimate p99 stays within SLO                              | **Not yet run** |

## 12. Security tests

Gates listed in `../security/THREAT_MODEL.md` §9.1: Semgrep + SpotBugs/find-sec-bugs, ESLint
security rules, `dart analyze`, dependency review, gitleaks over full history, Trivy on images,
tfsec + checkov on Terraform, SBOM per release, DAST (authenticated ZAP) nightly against staging,
`jazzer` fuzzing on `LinearScanner`.

Every threat in the top-25 table names the test that must fail if its mitigation is removed. That
mapping is the point: a mitigation without a test is a comment.

## 13. CI execution

| Job                                                     | Trigger              | Wall clock target | Blocking                  |
| ------------------------------------------------------- | -------------------- | ----------------- | ------------------------- |
| `format` + `lint`                                       | PR                   | 2 min             | Yes                       |
| `backend-unit`                                          | PR                   | 4 min             | Yes                       |
| `backend-arch` (ArchUnit + coverage + schema ownership) | PR                   | 3 min             | Yes                       |
| `backend-integration` (Testcontainers)                  | PR                   | 9 min             | Yes                       |
| `backend-authorization`                                 | PR                   | 4 min             | **Yes — never skippable** |
| `negative-authorization` (`NegativeAuthorizationTest`)  | PR                   | 3 min             | **Yes — never skippable** |
| `mobile` feed scroll perf (host) + APK size budget      | PR                   | +8 min            | Yes                       |
| `api-contract` + `oasdiff`                              | PR                   | 4 min             | Yes                       |
| `web-unit` + `web-a11y`                                 | PR                   | 5 min             | Yes                       |
| `mobile-analyze` + `mobile-test`                        | PR                   | 7 min             | Yes                       |
| `security-scan`                                         | PR                   | 6 min             | Yes (HIGH+)               |
| `e2e-critical` (journeys 1–20)                          | PR                   | 12 min            | Yes                       |
| `e2e-full` + `dast` + `fuzz`                            | Nightly              | 45 min            | Pages the on-call         |
| `load`                                                  | Weekly + pre-release | 60 min            | Release sign-off          |
| `restore-drill`                                         | Quarterly            | —                 | Release sign-off          |

Total PR gate target: **under 20 minutes** with parallelism. A slower gate gets bypassed, and a
bypassed gate is no gate.

## 14. Rules

1. **A bug fix ships with a test that fails without it.** No exceptions.
2. **No `@Disabled`, `.skip`, or `.only` on `main`.** A quarantined test is a ticket with an owner and
   a 7-day deadline, tracked in `../../TODO.md`.
3. **No test is weakened to make CI pass.** Weakening an authorization or privacy test is treated as
   a security incident, not a maintenance task.
4. **Deterministic or deleted.** Time via injected `Clock`, randomness via a seeded source, no
   `sleep`, no ordering dependence between tests.
5. **Real dependencies in integration tests.** PostgreSQL, Redis and MinIO in containers. No H2, no
   embedded Redis, no in-memory S3 — they diverge exactly where it matters.
6. **Test data is synthetic.** Never a copy of production data, ever, in any environment.
7. **Fixtures are builders, not SQL dumps.** `TestFixtures.user().withHandle("x").friendsWith(other)`
   so a schema change breaks compilation rather than producing a silently wrong fixture.
