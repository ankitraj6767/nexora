# ADR 0007 — Authorization is RBAC + ABAC, decided in the backend, deny by default

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Cybersecurity Architect, Staff Backend Engineer, Privacy Engineer

## Context

For a social product, authorization _is_ the product. "Who can see this post" is not a security
detail bolted onto a feature; it is the feature. The two most damaging bug classes in this category
are (a) an endpoint that forgot its check, and (b) a client that hides something the server would
have returned.

Role-based access control alone cannot express what we need. "Can edit a post" is not a role — every
user can edit _their own_ posts. The decision depends on the relationship between the actor and the
specific object.

## Decision

**Four layers, all mandatory, all server-side.**

```
1. AuthN     JWT (RS256) → principal { userId, sessionId, amr }
             The token carries NO role and NO permission claim.
2. RBAC      PrincipalLoader reads roles from identity_user_role on every request
             (30 s Redis cache, invalidated on grant/revoke) and expands to permissions.
             @RequiresPermission("posts:post:update:own")
3. ABAC      @RequiresGuard({ IsPostAuthor.class, WithinEditWindow.class })
             Pure predicates over the loaded target object.
4. Domain    Rate limits, trust level, enforcement state, privacy audience.
```

### The rules that make it hold

| Rule                                    | Mechanism                                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Deny by default**                     | A `@RestController` method with neither `@PermitAnonymous` nor an authorization declaration **fails application startup**. `EndpointAuthorizationCoverageTest` also fails the build. A forgotten check cannot reach production |
| **No role in the token**                | Roles are loaded per request. A revoked role stops working within 30 s without waiting for token expiry. There is no "log out to lose your permissions" window                                                                 |
| **No role from the client**             | No `*Request` type may have a field named `role`, `roles`, `permissions`, `isStaff`, `verified`, or `strikeCount`. ArchUnit-enforced, plus `FAIL_ON_UNKNOWN_PROPERTIES=true` turns an attempt into `400`                       |
| **Guards are pure**                     | A guard reads state and returns a decision. It never writes, never publishes an event. `GuardPurityArchTest` enforces it, which makes guards trivially testable and safely composable                                          |
| **404, not 403, for private resources** | Returning `403` on a private post confirms it exists. Guards return `DENY_NOT_FOUND` when existence is itself private, and `ProblemMapper` maps that to the resource's not-found code                                          |
| **One privacy evaluator**               | Every read path calls `PrivacyDecisionService`. There is exactly one `VisibilityEvaluator` and no module reimplements any part of it                                                                                           |
| **Batch-safe**                          | List reads resolve relationships once per page via `RelationshipSnapshotBatchLoader`. No N+1 authorization queries, so there is never a performance excuse to skip the check                                                   |
| **The client is a hint**                | The web and mobile apps hide affordances the user cannot use, purely as UX. The server never trusts that and every hidden action is independently rejected                                                                     |

Full catalogue: `docs/security/RBAC_MATRIX.md` (roles, ~150 permissions, ~95 guards).

## Alternatives considered

| Alternative                                       | Why rejected                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RBAC only                                         | Cannot express "own post", "conversation member", "community moderator", or "audience permits". Would force either a role per object (absurd) or checks scattered through service code (unauditable)                                                                                                              |
| Roles/permissions in the JWT claims               | Removes a per-request lookup, but a revoked role keeps working until the token expires — unacceptable for a suspension or a staff offboarding. Also makes the token grow with the permission set                                                                                                                  |
| Spring Security `@PreAuthorize` with SpEL         | The expressions become the authorization model, spread across annotations, untestable in isolation, and unenumerable. We need to _list_ every rule and diff it against a document                                                                                                                                 |
| A policy engine (OPA/Cedar) as the decision point | Genuinely good for a large organisation with many services. For a monolith it adds a network hop or a sidecar on the hottest path, and our predicates need efficient batch database access that a policy engine would have to be fed. Revisit at extraction time                                                  |
| Row-level security in PostgreSQL                  | Attractive for defence in depth, but our rules depend on request context (viewer, surface, app version) that would have to be pushed into session variables, and RLS cannot express the batch-loaded relationship snapshot without severe query-plan cost. Considered as a future _second_ layer, not the primary |
| Check in the client, trust it                     | The bug class this ADR exists to prevent                                                                                                                                                                                                                                                                          |

## Consequences

**Positive.** A missing check is a build failure, not a breach. The authorization model is a
document (`RBAC_MATRIX.md`) that a test compares against the code
(`GuardDeclarationMatchesDocsTest`), so drift is caught. Guards are small pure functions with truth-
table tests. Adding an audience value or a privacy setting breaks the matrix tests until handled.

**Negative.** Every endpoint needs two annotations, which is real ceremony — we accept it, because
the alternative is a forgotten check. The per-request role load is a Redis hit (or a PostgreSQL
query on miss); measured at under 2 ms p99. Guard composition is AND-only, so an OR condition must
be expressed inside a single guard, which we consider a feature (it forces the OR to be named and
tested).

**Neutral.** The `Guard` SPI is deliberately shaped so it could be backed by an external policy
engine later without changing any call site.

## Revisit when

Modules are extracted into services (a shared decision point becomes more attractive), or the
permission count passes ~300 and manual matrix maintenance becomes the bottleneck.
