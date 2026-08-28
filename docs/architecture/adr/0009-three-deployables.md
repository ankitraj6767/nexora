# ADR 0009 — Three Java deployables from one codebase

- **Status:** Accepted
- **Date:** 2026-08-27
- **Deciders:** Distributed Systems Architect, DevOps/SRE Engineer

## Context

ADR 0001 chose a modular monolith. Taken literally, that means one process. But three workloads in
this system have genuinely incompatible operational shapes:

| Workload        | Shape                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| HTTP API        | Thousands of short requests/s, latency-sensitive, scale on request rate, restart freely                                              |
| WebSocket       | Tens of thousands of mostly-idle long-lived connections, memory-bound, **restarts are user-visible** (every client reconnects)       |
| Background work | ffmpeg needs 2 CPU and 1 GiB for two minutes; fan-out is a database write loop; both are throughput-oriented and latency-insensitive |

Running all three in one process means: an API deploy drops every WebSocket connection; an ffmpeg
transcode competes with request threads for CPU; and autoscaling has to satisfy three contradictory
signals from one metric.

## Decision

**Three deployables, one codebase, one database, one set of domain modules.**

| Deployable        | Maven module       | Entry point                 | Serves        | Scales on                  |
| ----------------- | ------------------ | --------------------------- | ------------- | -------------------------- |
| `nexora-api`      | `backend/api`      | `NexoraApiApplication`      | `/api/v1/**`  | Request rate, p95 latency  |
| `nexora-realtime` | `backend/realtime` | `NexoraRealtimeApplication` | `/ws` only    | Concurrent connections     |
| `nexora-workers`  | `backend/workers`  | `NexoraWorkersApplication`  | actuator only | Queue depth, media backlog |

All three depend on `backend/platform` and on the module JARs. This is **not** a microservice split:

- Same domain code. `messaging`'s `MessageSendService` is the same class whether the write arrives
  over REST or over a WebSocket frame. There is exactly one write path.
- Same database, same transactions, same migrations.
- Same build, same version, deployed together from one pipeline.
- No network hop between them. They coordinate through PostgreSQL (the outbox) and Redis (pub/sub).

What differs is only which Spring profiles activate which `@Configuration`: `api` enables the web
MVC layer and the filter chain, `realtime` enables the WebSocket handler and Redis subscriptions,
`workers` enables the scheduled drains and job consumers.

## Alternatives considered

| Alternative                                                           | Why rejected                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One process for everything                                            | An API deploy disconnects every WebSocket client. An ffmpeg burst adds seconds to feed p99. One autoscaling metric cannot serve three drivers                                                                                                                                                                               |
| Separate repositories/services per workload                           | Reintroduces everything ADR 0001 rejected — duplicated domain code or a shared library with its own versioning problem, plus a network hop for what is currently a method call                                                                                                                                              |
| Workers as a scheduled task inside the API, with a leader election    | Simpler to deploy, but ffmpeg CPU still lands on request-serving instances, and the leader instance behaves differently from its peers, which is a debugging trap                                                                                                                                                           |
| Workers as Lambda functions                                           | ffmpeg exceeds practical Lambda limits for our video sizes, and PostgreSQL connection management from a fan-out of concurrent invocations needs a proxy anyway                                                                                                                                                              |
| Realtime on a managed service (API Gateway WebSocket / Ably / Pusher) | Genuinely reduces operational load. Rejected because our subscription authorization is deeply tied to the privacy evaluator and the social graph — pushing that to an external service means either replicating the graph there or a callback per subscription. Reconsider if connection counts make self-hosting expensive |

## Consequences

**Positive.** Each workload scales and restarts independently. An API deploy leaves WebSocket
connections untouched. ffmpeg cannot starve a request thread. Worker containers get a different
resource profile (2 vCPU, 1 GiB, seccomp, no network for the transcode sandbox) and can run on spot
instances. Realtime containers get a long deregistration delay and a graceful-drain hook that tells
clients to reconnect elsewhere before shutdown.

**Negative.** Three images, three task definitions, three sets of dashboards and alerts. Roughly
$120/month more than a single deployable at Phase 1 scale. A developer running the full stack
locally starts three processes — mitigated by `scripts/dev.sh` and by the fact that `api` alone is
enough for most feature work.

**Neutral.** Because the split is by workload rather than by domain, it does not pre-commit us to
any particular future service extraction. When `media` is extracted (`adr/0010`), it leaves
`nexora-workers`, and the remaining workers are unaffected.

## Revisit when

A fourth workload with a distinct shape appears (a scoring service for ML ranking is the likely
candidate), or realtime connection counts make a managed provider cheaper than self-hosting.
