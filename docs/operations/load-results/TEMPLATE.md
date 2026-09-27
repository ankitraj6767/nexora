# Load result — <YYYY-MM-DD> · <env> · <profile>

> **This is not a capacity claim.** It records what one run of `tests/load` observed against one
> topology at one commit. It says nothing about any other topology, commit, data volume or traffic mix.

File name: `docs/operations/load-results/YYYY-MM-DD-<env>-<profile>.md`

## Run

| Field                | Value                                                                          |
| -------------------- | ------------------------------------------------------------------------------ |
| Date (UTC)           |                                                                                |
| Git SHA (tested)     | `git rev-parse HEAD` of the deployed API / realtime build                      |
| Git SHA (tests/load) | if different                                                                   |
| Environment          | local / staging / perf                                                         |
| Profile              | smoke / s1 / s2 / s3 (+ any `LOAD_*` overrides)                                |
| Scenarios            | `LOAD_SCENARIOS` or "all"                                                      |
| Command              | exact `k6 run …` line                                                          |
| k6 version           | `k6 version`                                                                   |
| Load generators      | count, instance type, region, source IPs; k6 cloud / k6-operator `parallelism` |
| Accounts             | count provisioned vs `plannedVUs`                                              |
| Duration             | ramp / hold / ramp-down actually run                                           |
| Operator             |                                                                                |

## Topology and sizes

| Component                       | Count × size                          | Notes (pool sizes, JVM heap, autoscaling min/max) |
| ------------------------------- | ------------------------------------- | ------------------------------------------------- |
| nexora-api                      |                                       |                                                   |
| nexora-realtime                 |                                       |                                                   |
| nexora-workers                  |                                       |                                                   |
| PostgreSQL (primary / replicas) |                                       |                                                   |
| Redis                           |                                       |                                                   |
| Load balancer / ingress         |                                       |                                                   |
| Dataset                         | users, posts, follows at start of run |

## Thresholds

| Threshold                                                                     | Target | Observed | Pass/Fail |
| ----------------------------------------------------------------------------- | ------ | -------- | --------- |
| `http_req_duration` p(95)                                                     |        |          |           |
| `http_req_duration` p(99)                                                     |        |          |           |
| `http_req_failed` rate                                                        |        |          |           |
| `checks` rate                                                                 |        |          |           |
| `http_req_duration{flow:feed}` p(95)                                          |        |          |           |
| `http_req_duration{flow:posts}` p(95)                                         |        |          |           |
| `http_req_duration{flow:reactions}` p(95)                                     |        |          |           |
| `http_req_duration{flow:comments}` p(95)                                      |        |          |           |
| `http_req_duration{flow:messaging}` p(95)                                     |        |          |           |
| `ws_connecting` p(95)                                                         |        |          |           |
| `nexora_ws_auth_ready` p(95) / p(99)                                          |        |          |           |
| `nexora_ws_auth_ok` / `_sub_ok` / `_pong_ok` / `_session_ok` / `_msg_echo_ok` |        |          |           |
| `nexora_ws_msg_echo` p(95)                                                    |        |          |           |

Also record: `nexora_rate_limited` (by `name`), `nexora_auth_rejected`, `nexora_ws_unexpected_close`
(by `code`/`error`), `dropped_iterations` (arrival-rate runs), and the TEST_STRATEGY §11 server-side
criteria (DB CPU, connection saturation, fan-out lag) from dashboards.

## Raw k6 summary

```text
<paste the console end-of-test summary: THRESHOLDS and TOTAL RESULTS sections>
```

`--summary-export` file: `<path or artifact link>` (in its `thresholds` maps, `true` = crossed/failed).

## Bottlenecks observed

- What saturated first (CPU, DB connections, Redis, GC, gateway sockets), with the dashboard or log that
  shows it.
- Errors by status/code and where they came from.

## Caveats

- Anything that makes this run unrepresentative (shared generator, noisy neighbour, partial dataset,
  limiter interference, tokens expiring mid-run).

## Follow-ups

- Issues filed, config changes proposed.
