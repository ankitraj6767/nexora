# Nexora — Load testing

How the k6 suite in [`tests/load/`](../../tests/load/README.md) is built, and the rules for using its
output. The run instructions, environment variables and profile table are in the suite's README; the stage
definitions and pass criteria are in [`TEST_STRATEGY.md` §11](TEST_STRATEGY.md#11-load-tests).

## What it exercises

| Scenario    | Requests / frames                                                                                                                                            | Mix share    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| `feed`      | `GET /api/v1/feed?limit=20`, next page via `before=<nextCursor>`, `GET /api/v1/posts/{id}` 1 in 8                                                            | 70 % + 10 %  |
| `reactions` | `PUT /api/v1/reactions/POST/{id}` `{reactionType}`, `DELETE` 1 in 5                                                                                          | 8 %          |
| `comments`  | `GET` then `POST /api/v1/posts/{id}/comments` `{body}` with `Idempotency-Key`                                                                                | 5 %          |
| `posts`     | `POST /api/v1/posts` `{body, audience: PUBLIC}` with `Idempotency-Key`                                                                                       | 4 %          |
| `messaging` | `POST /api/v1/conversations/direct` once per VU, `POST /api/v1/conversations/{id}/messages` `{body, clientId}`, history read 1 in 4                          | 3 %          |
| `realtime`  | `AUTH` → `READY` → `SUB user:<id>` + `SUB conversation:<id>` → hold with `PING`/`PONG` → one `MSG_SEND` and its `MSG` echo by `clientId` → client close 1000 | separate VUs |

Routes and payloads come from `packages/contracts/openapi.json` and the `scripts/smoke-*.sh` suites, which
exercise the running API; where `docs/api/API_SPEC.md` §2 differs (it lists `/messaging/...` and
`/posts/{id}/reactions`), the implemented routes were used. The realtime frames follow API_SPEC §3 and
`backend/realtime/.../RealtimeGateway.java`.

## Design decisions

**Accounts are provisioned outside k6.** Registration needs an email code that only the API log or Mailpit
holds, k6 can only `open()` files in its init context, and signup is limited to 3 per hour per IP (fail
closed). `tests/load/provision-accounts.sh` uses the same `nexora_verification_code` helper as the smoke
suites and writes a gitignored accounts file with tokens, a seed post and a paired direct conversation per
account.

**Bearer auth, no BFF.** Every request carries `Authorization: Bearer`, `X-Nexora-Platform`,
`X-Nexora-App-Version` and a per-account `X-Nexora-Device-Id` (refresh tokens are device-bound). The web
BFF's cookie + `X-Nexora-Csrf` path is not load-tested here.

**One account per VU.** VU n uses account (n − 1) mod N via `exec.vu.idInTest`, unique across distributed
instances. With N ≥ VUs each VU owns its account, which makes in-run refresh safe (rotating refresh tokens
would revoke a family shared by two VUs) and keeps per-account write budgets and the per-account socket cap
unshared.

**Writes are paced below per-account budgets.** A test that trips `post.create` measures the limiter,
not the write path. Pacing is derived from `RateLimitPolicy.java` with about 20 % headroom; 429s are still
counted per request name in `nexora_rate_limited` so interference is visible.

**Bounded tags.** Every request sets a `name` tag (`post.detail`, `message.send`, …) so ids in paths never
become separate time series; every scenario sets `flow` for per-scenario thresholds.

**Server PINGs are not answered.** The gateway sends its own `PING` to find dead sockets; `PONG` is not an
inbound frame type and answering it gets the socket closed 4400. The client's own `PING` is the presence
heartbeat.

## What it cannot tell you

- Capacity of anything, unless a run is recorded in
  [`docs/operations/load-results/`](../operations/load-results/README.md) with its topology, and then only
  for that topology.
- S2 and S3 from one machine. They need k6 cloud or the k6-operator across many source IPs; the gateway's
  20-sockets-per-IP cap alone makes single-IP realtime load stop at 20.
- Fan-out lag, DB CPU and connection saturation (TEST_STRATEGY §11 criteria). Those come from server
  dashboards during the run, and go into the result file next to the k6 summary.

## Rate limits and shared environments

Locally, `provision-accounts.sh` and `tests/load/clear-local-rate-limits.sh` clear `nexora:v1:rl:*` in the
local Redis, as the smoke and e2e suites do; both refuse non-local targets. In shared environments limits are
never cleared, raised or disabled for a test. Enough accounts, provisioned through an approved seeding path,
is the answer to a per-account limit; distributed generators are the answer to per-IP limits.
