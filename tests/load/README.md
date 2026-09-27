# Nexora load tests (k6)

k6 scripts for the traffic mix in [`docs/testing/TEST_STRATEGY.md` §11](../../docs/testing/TEST_STRATEGY.md).
Background, design choices and the rules for results are in
[`docs/testing/LOAD_TESTING.md`](../../docs/testing/LOAD_TESTING.md).

Nothing here states capacity. A profile describes a traffic shape. What a deployment handles is only known
from a run recorded in [`docs/operations/load-results/`](../../docs/operations/load-results/), for that
topology, on that date.

## Layout

```
tests/load/
  nexora.js                   entry script: every scenario, named, in the strategy mix
  scenarios/
    feed.js                   GET /api/v1/feed (+ next page, + GET /api/v1/posts/{id} 1 in 8)
    posts.js                  POST /api/v1/posts                              (Idempotency-Key)
    reactions.js              PUT|DELETE /api/v1/reactions/POST/{postId}
    comments.js               GET + POST /api/v1/posts/{postId}/comments      (Idempotency-Key)
    messaging.js              POST /api/v1/conversations/direct, POST|GET /api/v1/conversations/{id}/messages
    realtime.js               ws://…:8081/ws  AUTH → READY → SUB → hold with PING/PONG → MSG_SEND echo
  lib/
    config.js                 __ENV parsing (base URL, WS URL, profile, overrides)
    profiles.js               smoke / s1 / s2 / s3: executors, stages, thresholds, per-account pacing
    accounts.js               accounts file loading, VU→account mapping, in-run token refresh
    http.js                   headers, `name` tags, status checks, 429/401 counters, pacing
    metrics.js                custom metrics (nexora_*)
    setup.js                  health probe + pre-run warnings / abort
  provision-accounts.sh       creates / refreshes the test accounts (writes .accounts/accounts.json)
  clear-local-rate-limits.sh  deletes nexora:v1:rl:* in a LOCAL Redis only
  .accounts/                  gitignored: passwords and live tokens
  results/                    gitignored: raw k6 output
```

## Prerequisites

- k6 ≥ 1.0 (developed against **k6 v2.3.0**; uses `k6/http`, `k6/websockets`, `k6/execution`, `k6/data`).
- A running API (`:8080`) and, for `realtime`, the gateway (`:8081`). Locally: `scripts/dev-up.sh`,
  `scripts/run-api.sh`, `scripts/run-realtime.sh`.
- `bash`, `curl`, `python3` for the provisioning script; `redis-cli` or Docker for local bucket clearing.
- Verification-code delivery the provisioning script can read: the `log` mail provider writing to
  `LOAD_APP_LOG` (default `/tmp/boot12.log`), or SMTP into Mailpit (`NEXORA_MAILPIT_URL`, default
  `http://localhost:8025`). It tries the log first, then Mailpit — the same `nexora_verification_code`
  helper the smoke suites use.

## Accounts

k6 cannot read the API log or clear Redis, and `open()` only works in the init context, so accounts are
created **before** the run:

```bash
tests/load/provision-accounts.sh 8          # 8 new accounts, paired for messaging
tests/load/provision-accounts.sh --refresh  # re-issue tokens (refresh, falling back to password login)
```

Per account it registers, verifies the email code, reads `userId`, sets
`privacy.messaging.who_can_message=EVERYONE`, and publishes one PUBLIC seed post. Pairs (0↔1, 2↔3, …) get one
direct conversation. Output: `tests/load/.accounts/accounts.json` (mode 600, gitignored).

How many accounts: **at least one per VU** (`plannedVUs` is printed at the start of every run). Then every
VU owns its account, which is what makes in-run token refresh safe (refresh tokens rotate; two VUs
refreshing one family would revoke it) and keeps each account inside its per-account budgets. With fewer
accounts the run still works but warns: refresh is disabled, write budgets and the 5-sockets-per-account
cap are shared, and 429s follow.

Access tokens live **15 minutes**. `setup()` aborts when the file's tokens are older than 14 minutes, so run
`--refresh` immediately before `k6 run` (override with `LOAD_ALLOW_STALE_TOKENS=1`). After a run that
refreshed in-run, the file's refresh tokens are consumed; `--refresh` then falls back to password login.

## Running

```bash
cd tests/load
./provision-accounts.sh --refresh
k6 run --summary-export results/$(date +%F)-local-smoke.json nexora.js
```

| What                  | Command                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| smoke, all scenarios  | `k6 run nexora.js`                                                                               |
| one scenario          | `k6 run scenarios/feed.js` (or `LOAD_SCENARIOS=feed k6 run nexora.js`)                           |
| a subset              | `LOAD_SCENARIOS=feed,realtime k6 run nexora.js`                                                  |
| S1                    | `LOAD_PROFILE=s1 LOAD_ENV=staging K6_BASE_URL=https://… LOAD_WS_URL=wss://…/ws k6 run nexora.js` |
| open-model writes     | add `LOAD_WRITE_EXECUTOR=arrival`                                                                |
| shorter S1 shape      | `LOAD_PROFILE=s1 LOAD_VUS=200 LOAD_WS_VUS=50 LOAD_RAMP=1m LOAD_HOLD=5m LOAD_RAMP_DOWN=30s`       |
| syntax / options only | `k6 inspect -e LOAD_PROFILE=s2 nexora.js` (`inspect` needs `-e`; it does not read the shell env) |
| raw time series       | add `--out json=results/<name>.ndjson`                                                           |

`--summary-export` writes the end-of-test summary as JSON. Note the legacy format's inversion: in
`metrics.<name>.thresholds`, **`true` means the threshold was crossed (failed)**. The console summary
(✓/✗) is unambiguous; keep it too (`k6 run … | tee results/<name>.txt`).

### Profiles

HTTP VUs are split by the strategy mix: feed 80 % (70 % feed read + 10 % post detail), reactions 8 %,
comments 5 %, posts 4 %, messaging 3 %. Realtime sockets are separate (`LOAD_WS_VUS`).

| Profile | HTTP VUs                | WS VUs | Shape (ramp / hold / down) | p95 / p99 (ms) | http_req_failed | checks   |
| ------- | ----------------------- | ------ | -------------------------- | -------------- | --------------- | -------- |
| smoke   | 5 (1 per HTTP scenario) | 1      | constant 30 s              | 500 / 1500     | < 1 %           | > 99 %   |
| s1      | 1 000                   | 250    | 5 m / 15 m / 2 m           | 300 / 1000     | < 0.1 %         | > 99.9 % |
| s2      | 10 000                  | 2 500  | 10 m / 20 m / 3 m          | 500 / 1500     | < 0.5 %         | > 99.5 % |
| s3      | 100 000                 | 25 000 | 15 m / 30 m / 5 m          | 800 / 2000     | < 1 %           | > 99 %   |

Every HTTP threshold is also applied per scenario (`{flow:<name>}`). Realtime thresholds:
`ws_connecting` p95 < 1 s, `nexora_ws_auth_ready` (open → READY) p95 < 1 s / p99 < 3 s (deadline is 5 s),
`nexora_ws_auth_ok`, `nexora_ws_sub_ok`, `nexora_ws_pong_ok`, `nexora_ws_session_ok`,
`nexora_ws_msg_echo_ok` at the profile's checks rate, `nexora_ws_pong_rtt` p95 under the HTTP p95, and
`nexora_ws_msg_echo` (MSG_SEND → own MSG) p95 under max(1 s, HTTP p99).

Write scenarios are **paced per VU** to stay under the per-account budgets in `RateLimitPolicy.java`
(post 30/h → 144 s, comment 60/h → 72 s, reaction 300/h → 15 s, message 600/h → 7.2 s). Smoke uses short
pacing (10 / 5 / 3 / 2 s), which spends a few writes of each budget per run. Override with
`LOAD_PACING_POSTS`, `LOAD_PACING_COMMENTS`, `LOAD_PACING_REACTIONS`, `LOAD_PACING_MESSAGING` (seconds).
`LOAD_WRITE_EXECUTOR=arrival` swaps the four write scenarios to `constant-arrival-rate` at the same average
rate (all VUs pre-allocated so iterations spread across accounts; k6 does not guarantee an even spread, so
watch `nexora_rate_limited`).

### S2 and S3 need distributed execution

One k6 process on one machine will not generate S2 or S3: 12 500 / 125 000 VUs exceed what a single load
generator's CPU, memory, ephemeral ports and file descriptors sustain, and the realtime gateway caps
**20 sockets per client IP**, so realtime load from one address stops at 20 by design. Run S2/S3 with
**Grafana Cloud k6** (`k6 cloud run`) or the **k6-operator** on Kubernetes (`TestRun` with `parallelism`),
from many source IPs. VU→account mapping uses `exec.vu.idInTest`, which is unique across instances, so a
single accounts file of ≥ `plannedVUs` accounts works when mounted into every runner. S1 may fit on one
large generator for HTTP; its 250 sockets still need ≥ 13 source IPs.

## Environment variables

| Variable                                     | Default                      | Meaning                                                              |
| -------------------------------------------- | ---------------------------- | -------------------------------------------------------------------- |
| `K6_BASE_URL` / `LOAD_BASE_URL`              | `http://localhost:8080`      | API base URL (`K6_BASE_URL` wins)                                    |
| `LOAD_WS_URL`                                | `ws://localhost:8081/ws`     | Realtime gateway                                                     |
| `LOAD_PROFILE`                               | `smoke`                      | `smoke`, `s1`, `s2`, `s3`                                            |
| `LOAD_ENV`                                   | `local`                      | Label for tags and result naming only                                |
| `LOAD_SCENARIOS`                             | all                          | Comma list: `feed,posts,reactions,comments,messaging,realtime`       |
| `LOAD_VUS` / `LOAD_WS_VUS`                   | profile                      | Total HTTP VUs (split by mix) / realtime VUs                         |
| `LOAD_DURATION`                              | `30s`                        | Smoke duration                                                       |
| `LOAD_RAMP` / `LOAD_HOLD` / `LOAD_RAMP_DOWN` | profile                      | S-profile stages                                                     |
| `LOAD_WRITE_EXECUTOR`                        | `vus`                        | `vus` (paced ramping-vus) or `arrival` (constant-arrival-rate)       |
| `LOAD_PACING_<SCENARIO>`                     | profile                      | Seconds between writes per VU                                        |
| `LOAD_THINK_MIN` / `LOAD_THINK_MAX`          | `1` / `3`                    | Read think time, seconds                                             |
| `LOAD_WS_HOLD`                               | smoke 20, S 300              | Seconds each socket is held; keep ≥ 10 so the MSG_SEND echo can land |
| `LOAD_WS_PING_INTERVAL`                      | `10`                         | Client PING interval, seconds (gateway allows 20 frames/s)           |
| `LOAD_WS_SEND`                               | `1`                          | Send one MSG_SEND per session and time its echo                      |
| `LOAD_WS_READY_TIMEOUT_MS`                   | `4500`                       | Give up waiting for READY (gateway deadline is 5 s)                  |
| `LOAD_ACCOUNTS_FILE`                         | `../.accounts/accounts.json` | Relative to `tests/load/lib/`; prefer an absolute path               |
| `LOAD_REFRESH_TOKENS`                        | `1`                          | In-run refresh when a VU owns its account                            |
| `LOAD_ALLOW_STALE_TOKENS`                    | `0`                          | Start even when the file's tokens are > 14 min old                   |
| `LOAD_PLATFORM` / `LOAD_APP_VERSION`         | `web` / `0.1.0`              | `X-Nexora-Platform` / `X-Nexora-App-Version`                         |
| `LOAD_DEBUG`                                 | `0`                          | Log failing responses and WS ERROR frames                            |

Provisioning script: `LOAD_BASE_URL`, `LOAD_ACCOUNTS_FILE`, `LOAD_APP_LOG`, `NEXORA_MAILPIT_URL`,
`LOAD_CLEAR_RATE_LIMITS` (`auto` | `1` | `0`). See the header of `provision-accounts.sh`.

## Rate limits

The API's limiters are Redis token buckets under `nexora:v1:rl:*`. The auth ones **fail closed** (refuse
when Redis is unreachable) and are keyed per IP as well as per account:

| Limiter             | Budget             | What it means for a load run                                     |
| ------------------- | ------------------ | ---------------------------------------------------------------- |
| signup.ip           | 3 / h / IP         | Provisioning trips it at the 4th account                         |
| signup.subnet       | 10 / h / subnet    |                                                                  |
| login.ip            | 20 / 10 min / IP   | Why the k6 scripts never log in; `--refresh` falls back to login |
| login.account       | 5 / 15 min         |                                                                  |
| otp.send            | 5 / h / account    |                                                                  |
| post.create         | 30 / h / account   | Pacing 144 s                                                     |
| comment.create      | 60 / h / account   | Pacing 72 s                                                      |
| reaction.write      | 300 / h / account  | Pacing 15 s                                                      |
| message.send        | 600 / h / account  | Pacing 7.2 s (REST and MSG_SEND share it)                        |
| conversation.create | 50 / day / account | Opened once per VU per run                                       |

Every 429 is also counted in `nexora_rate_limited{name=…}` and every 401 in `nexora_auth_rejected`, so a
run that tripped a limiter says which one.

**Locally**, repeated runs exhaust these budgets. `provision-accounts.sh` clears the local buckets before each
signup/login when the target is `localhost` (as `scripts/smoke-*.sh` do), and
`./clear-local-rate-limits.sh` does the same on demand — `redis-cli --scan --pattern 'nexora:v1:rl:*' | xargs
redis-cli del`, via `nexora_clear_rate_limits` in `scripts/lib/nexora-lib.sh`. Both refuse non-local targets.

**In shared environments** (staging, perf), never clear buckets and never disable or raise limiters for a
test. Provision enough accounts that per-account budgets hold at the paced rate, and provision them through
an approved seeding path: signup is 3/h per IP by design, so thousands of accounts cannot be created through
the public API from a few runners, and that is the limiter working. Distributed runners give per-IP limits
(login, signup, the 20-socket gateway cap) realistic headroom; faking source addresses via
`X-Forwarded-For` would test the proxy-trust configuration instead of the system.

## Results

1. Run with `--summary-export results/<date>-<env>-<profile>.json` and keep the console output.
2. Copy [`docs/operations/load-results/TEMPLATE.md`](../../docs/operations/load-results/TEMPLATE.md) to
   `docs/operations/load-results/YYYY-MM-DD-<env>-<profile>.md` and fill it in: git SHA, topology and
   instance sizes, the raw summary, pass/fail per threshold, and the bottlenecks seen.
3. A local laptop run is recorded, if at all, as a harness check — never as capacity.
