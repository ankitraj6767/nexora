# Contributing to Nexora

Read [`docs/architecture/CANONICAL_DECISIONS.md`](docs/architecture/CANONICAL_DECISIONS.md) first. It
is the single source of truth for names, enums, conventions and technology choices. If your change
contradicts it, change that document **first** in the same pull request, then propagate.

## The rules that matter most

1. **Never weaken an authorization or privacy test to make CI pass.** Weakening one is treated as a
   security incident, not a maintenance task. If a test blocks you, the code is wrong.
2. **Documentation changes ship in the same pull request as the code.** A `FEATURE_MATRIX.md` status
   change without code is a documentation bug; code without the status change is an undocumented
   feature. Both fail review.
3. **No fake functionality.** A control that cannot work is absent, not decorative. An unimplemented
   capability returns `501 NOT_IMPLEMENTED` or is not routed at all.
4. **Fix root causes.** Do not suppress a TypeScript error, disable a lint rule, `@Disabled` a test,
   or catch-and-ignore an exception to make a symptom go away.

## Workflow

```bash
git switch -c feat/short-description        # or fix/, chore/, docs/, refactor/, test/
# ... change things ...
pnpm verify                                 # env parity, action pinning, doc checks
cd backend && ./mvnw verify                 # unit + arch + integration
pnpm lint && pnpm typecheck && pnpm test
git commit -m "feat(posts): add per-post reply settings"
git push -u origin HEAD
gh pr create
```

Never push to `main`. Never force-push a shared branch.

## Commits

Conventional Commits. Scope is the module or app: `feat(socialgraph):`, `fix(web):`,
`refactor(platform):`, `docs(security):`.

```
feat(privacy): add friends-of-friends evaluation to the visibility gate

FRIENDS_OF_FRIENDS previously fell through to a deny. Adds a bounded
existence check (LIMIT 1) so it never becomes a graph traversal.

Extends PrivacyDecisionServiceMatrixTest with the new relationship.
Refs docs/security/PRIVACY_MODEL.md §3.2
```

`BREAKING CHANGE:` in the footer for anything that changes the API contract — and note that a breaking
change to `/api/v1` is not allowed at all (§API changes below).

## Backend code

| Rule                                                                                                | Why                                                                       |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Package shape is `com.nexora.<module>/{api,domain,infrastructure,web}`                              | Boundaries are enforced by ArchUnit, not convention                       |
| Import only `com.nexora.<other>.api..` from another module                                          | Extraction readiness (`adr/0001`)                                         |
| No JPA relationship and no foreign key crosses a module                                             | Same                                                                      |
| Controllers never touch repositories                                                                | `web` → `domain` → `infrastructure`, enforced by `LayerArchTest`          |
| Records for DTOs, entities for persistence, never the same type                                     | A JPA entity crossing an `api` boundary leaks lazy loading and mutability |
| Every controller method declares `@PermitAnonymous` or `@RequiresPermission`/`@RequiresGuard`       | Missing declarations **fail application startup**                         |
| Guards are pure predicates — no writes, no events                                                   | `GuardPurityArchTest`                                                     |
| `@Transactional` boundaries are explicit and as narrow as correctness allows                        | Long transactions exhaust the connection pool                             |
| State change + `outbox.append(event)` in **one** transaction                                        | The correctness foundation (`adr/0008`)                                   |
| Inject `Clock`; never call `Instant.now()` directly                                                 | Deterministic tests                                                       |
| `SecureRandom` for anything security-relevant; never `java.util.Random`                             | `SecureRandomArchTest`                                                    |
| No regex on user input outside `platform.text.BoundedRegex`                                         | ReDoS (`THREAT_MODEL.md` T-20)                                            |
| Outbound fetches of user-supplied URLs go through `SafeHttpClient`                                  | SSRF (T-11)                                                               |
| No `System.out`, no `printStackTrace`                                                               | `NoConsoleOutputArchTest`                                                 |
| No field named `role`, `roles`, `permissions`, `isStaff`, `verified`, `strikeCount` on a `*Request` | Privilege escalation (T-05)                                               |

## Frontend and mobile

| Rule                                                                                 | Why                                                          |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| No `any`, no `@ts-ignore`, no `!` non-null assertion without a comment justifying it | Types are the contract                                       |
| No `dangerouslySetInnerHTML` — an ESLint **error** with no allowlist                 | Stored XSS (T-12)                                            |
| Every screen implements its required states from `SCREEN_INVENTORY.md`               | `PRD.md` P7                                                  |
| Every interactive element is keyboard reachable with a visible focus ring            | Accessibility is a release gate                              |
| Every interactive element has an accessible label                                    | Same                                                         |
| Honour `prefers-reduced-motion`                                                      | Same                                                         |
| Images request the variant matching their slot                                       | Data cost on a metered connection is a product concern       |
| Optimistic updates only for safe operations, always with rollback                    | Never optimistically show a security-critical change as done |
| Brand values come from `@nexora/design-tokens`, never hardcoded                      | Rebranding must be a token change                            |
| Copy lives in locale files, never inline                                             | i18n from the first commit                                   |

## Database changes

Full rules: [`DATABASE.md`](DATABASE.md). The short version:

- Forward-only Flyway migrations, `V1NNN__snake_case.sql`. **Never edit an applied migration.**
- Must be safe on a live table while the previous application version still serves traffic.
- `ADD COLUMN` nullable or with a default. `CREATE INDEX CONCURRENTLY` in its own migration.
- Renames and drops take three releases: add → dual-write and backfill → switch reads → drop.
- Backfills are worker jobs, never migrations.
- Table name is prefixed with the owning module. Cross-module references are bare `uuid` with a
  `COMMENT` naming the logical owner, and **no** foreign key.

## API changes

`/api/v1` is **additive-only**. `oasdiff` runs in CI and fails on any breaking change.

| Allowed                          | Not allowed                           |
| -------------------------------- | ------------------------------------- |
| New endpoint                     | Removing an endpoint                  |
| New optional request field       | New required request field            |
| New response field               | Removing or renaming a response field |
| New enum value in a **response** | New enum value in a **request**       |
| Relaxing validation              | Tightening validation                 |

A shipped mobile app must keep working. Users do not upgrade on your schedule.

## Tests

| Change                             | Minimum tests                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| Bug fix                            | A test that **fails without the fix**                                                  |
| New endpoint                       | Happy path, unauthenticated, unauthorized, validation failure, not-found, rate-limited |
| New authorization rule             | Guard truth table (allow / deny-forbidden / deny-not-found) + endpoint test            |
| New audience or privacy enum value | The matrix test extension — it will not compile until you add it                       |
| New domain event                   | Consumer idempotency test + golden schema fixture                                      |
| New UI screen                      | Component tests for **every** required state + an accessibility assertion              |
| New critical journey               | An E2E test added to `TEST_STRATEGY.md` §10                                            |

No `@Disabled`, `.skip` or `.only` on `main`. A quarantined test needs a ticket, an owner and a 7-day
deadline listed in `TODO.md`.

## Pull requests

Keep them reviewable — under ~400 changed lines where possible. Split refactors from behaviour changes.

Checklist (also the PR template):

```
[ ] Consistent with docs/architecture/CANONICAL_DECISIONS.md
[ ] Authorization declared and tested
[ ] Privacy path goes through PrivacyDecisionService
[ ] All required UI states implemented and tested
[ ] Migration is safe on a live table
[ ] API change is additive (oasdiff green)
[ ] Analytics events registered in EVENT_SCHEMA.md
[ ] Logs and metrics added; alert if it can fail silently
[ ] Accessibility: keyboard, screen reader, contrast, dynamic text, reduced motion
[ ] Docs updated in this PR, including FEATURE_MATRIX.md status
[ ] No secrets, no production credentials, no hardcoded branding
[ ] Threat model updated if a new surface appeared
```

## Review

Two approvals for anything touching `platform.security`, `privacy`, `moderation`, `auth`, or a
migration. One otherwise. `CODEOWNERS` routes security, privacy and locale files to the people who own
those risks.

Reviewers should ask: _does this hold when the caller is hostile? when the dependency is down? when
the user is blocked? on a 4 GiB phone on 2G? at 200 % text scale?_

Disagree openly, decide with evidence, and record durable decisions as an ADR rather than a comment
thread that disappears.

## Adding a module

See [`docs/architecture/MODULE_BOUNDARIES.md`](docs/architecture/MODULE_BOUNDARIES.md) §7. Seven steps,
and `./mvnw test -Dtest='*ArchTest'` must pass before the PR is reviewable.

## Security issues

Do **not** open a public issue or PR. Follow [`SECURITY.md`](SECURITY.md).
