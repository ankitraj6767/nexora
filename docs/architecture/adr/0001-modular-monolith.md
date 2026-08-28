# ADR 0001 — Modular monolith before microservices

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Distributed Systems Architect, Staff Backend Engineer, Engineering Lead

## Context

Nexora needs ~26 functional domains (auth through recommendations) and must eventually serve a
large user base. The obvious-looking move is a service per domain. We are a small team with no
production traffic, no measured bottlenecks, and no operational history.

Splitting first would give us: N deployment pipelines, N sets of dashboards, distributed
transactions across the social graph, network failures between `posts` and `privacy` on every read,
and a schema migration process that requires cross-team coordination — all to solve scaling
problems we cannot yet observe and may never have in the shape we guessed.

## Decision

Build a **modular monolith**: one codebase, one database, package-per-module with strictly enforced
boundaries, deployed as three processes that share the code (`api`, `realtime`, `workers`).

Boundaries are enforced mechanically, not culturally:

- A module may import only `com.nexora.<other>.api..`.
- No JPA relationship and no foreign key crosses a module.
- No module reads another module's tables.
- Cross-module writes go through an `api` interface or a domain event.
- All four are ArchUnit/schema tests that fail the build.

## Alternatives considered

| Alternative                       | Why rejected                                                                                                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Microservices from day one        | Distributed failure modes and 26 delivery pipelines before we have a single measured bottleneck. Every cross-module read (and privacy checks are on _every_ read) becomes a network call with its own timeout, retry, and partial-failure semantics               |
| Single unstructured monolith      | Ships fastest for three months, then boundaries erode, `posts` starts joining to `messaging`, and extraction becomes a rewrite                                                                                                                                    |
| Spring Modulith                   | Genuinely good and does most of what we want. Rejected as a dependency because our rules are enforceable with ArchUnit plus one naming convention, and we did not want a framework opinion sitting between us and the module graph. Revisit if our rule set grows |
| Serverless functions per endpoint | Cold starts on a latency-sensitive feed, no connection pooling story for PostgreSQL at our query volume, and boundaries that are per-endpoint rather than per-domain                                                                                              |

## Consequences

**Positive.** One deploy, one transaction boundary, one set of dashboards. A refactor across
modules is a compiler-checked change rather than a multi-repo migration. New engineers read one
codebase. Local development is `docker compose up` plus one process.

**Negative.** A single process means a memory leak or a runaway query in one module can affect
others — mitigated by the three-process split for the genuinely different workloads, statement
timeouts, and per-module circuit breakers on outbound calls. The whole application deploys
together, so a risky change needs a feature flag rather than an independent release. Team
ownership boundaries have to be maintained socially, since the compiler does not enforce who owns
what.

**Neutral.** Extraction remains available and is pre-planned (`MODULE_BOUNDARIES.md` §6,
`adr/0010`). The boundary rules mean extraction is mechanical when it is justified.

## Revisit when

Any of `adr/0010`'s extraction criteria are met for a specific module, or the deploy-together
constraint measurably slows delivery (more than one release per week blocked by an unrelated
module's changes).
