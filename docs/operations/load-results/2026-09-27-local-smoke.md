# Load result — 2026-09-27 · local (dev laptop) · smoke

> **This is not a capacity claim.** It is a harness check: the `tests/load` smoke profile run on one
> developer laptop that was also running the IDE, a Docker VM, Maven builds and both Java services. It
> shows the scripts talk to the real API and gateway correctly. Its latencies describe that laptop at that
> moment and nothing else.

## Run

| Field            | Value                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Date (UTC)       | 2026-09-27T04:23:42Z                                                                                                       |
| Git SHA (tested) | `ad2925b` (HEAD; working tree had uncommitted changes in other areas)                                                      |
| Environment      | local — `nexora-api` :8080 and `nexora-realtime` :8081 from `target/classes`, SMTP → Mailpit                               |
| Profile          | smoke, all scenarios, no overrides                                                                                         |
| Command          | `cd tests/load && ./provision-accounts.sh --refresh && k6 run --summary-export results/smoke-local-summary.json nexora.js` |
| k6 version       | v2.3.0 (darwin/arm64)                                                                                                      |
| Load generator   | same laptop (Apple M2, 8 cores, 8 GB, macOS 15.7.1), load average ≈ 5.7 before the run                                     |
| Accounts         | 8 provisioned, 6 planned VUs (each VU owned its account)                                                                   |
| Duration         | 30 s constant-vus, 41.2 s wall clock including graceful stop                                                               |

## Topology and sizes

| Component       | Count × size                                   |
| --------------- | ---------------------------------------------- |
| nexora-api      | 1 JVM, `-XX:TieredStopAtLevel=1`, same host    |
| nexora-realtime | 1 JVM, same host                               |
| PostgreSQL      | 1, Docker (`nexora-postgres`), same host       |
| Redis           | 1, Docker, `localhost:56379`, same host        |
| Dataset         | local dev database with prior smoke-suite data |

## Thresholds

| Threshold                                                                 | Target        | Observed                | Result |
| ------------------------------------------------------------------------- | ------------- | ----------------------- | ------ |
| `http_req_duration` p(95)                                                 | < 500 ms      | 1.76 s                  | Fail   |
| `http_req_duration` p(99)                                                 | < 1500 ms     | 2.79 s                  | Fail   |
| `http_req_failed`                                                         | < 1 %         | 0.00 % (0 / 63)         | Pass   |
| `checks`                                                                  | > 99 %        | 100 % (66 / 66)         | Pass   |
| `{flow:feed}` p(95)                                                       | < 500 ms      | 877.72 ms               | Fail   |
| `{flow:posts}` p(95)                                                      | < 500 ms      | 535.85 ms               | Fail   |
| `{flow:reactions}` p(95)                                                  | < 500 ms      | 1.78 s                  | Fail   |
| `{flow:comments}` p(95)                                                   | < 500 ms      | 1.14 s                  | Fail   |
| `{flow:messaging}` p(95)                                                  | < 500 ms      | 670.6 ms                | Fail   |
| `ws_connecting` p(95)                                                     | < 1 s         | 114.25 ms               | Pass   |
| `nexora_ws_auth_ready` p(95) / p(99)                                      | < 1 s / < 3 s | 866.2 ms / 896.44 ms    | Pass   |
| `nexora_ws_auth_ok` / `sub_ok` / `pong_ok` / `session_ok` / `msg_echo_ok` | > 99 %        | 100 % each (2 sessions) | Pass   |
| `nexora_ws_pong_rtt` p(95)                                                | < 500 ms      | 29.55 ms                | Pass   |
| `nexora_ws_msg_echo` p(95)                                                | < 1500 ms     | 407.25 ms               | Pass   |

`nexora_rate_limited`: 0. `nexora_auth_rejected`: 0. `nexora_ws_unexpected_close`: 0. k6 exit code 99
(thresholds crossed).

## Raw k6 summary

```text
  █ THRESHOLDS
    checks
    ✓ 'rate>0.99' rate=100.00%
    http_req_duration
    ✗ 'p(95)<500' p(95)=1.76s
    ✗ 'p(99)<1500' p(99)=2.79s
      {flow:comments}
      ✗ 'p(95)<500' p(95)=1.14s
      {flow:feed}
      ✗ 'p(95)<500' p(95)=877.72ms
      {flow:messaging}
      ✗ 'p(95)<500' p(95)=670.6ms
      {flow:posts}
      ✗ 'p(95)<500' p(95)=535.85ms
      {flow:reactions}
      ✗ 'p(95)<500' p(95)=1.78s
    http_req_failed
    ✓ 'rate<0.01' rate=0.00%
      {flow:comments} ✓ 'rate<0.01' rate=0.00%
      {flow:feed}     ✓ 'rate<0.01' rate=0.00%
      {flow:messaging} ✓ 'rate<0.01' rate=0.00%
      {flow:posts}    ✓ 'rate<0.01' rate=0.00%
      {flow:reactions} ✓ 'rate<0.01' rate=0.00%
    nexora_ws_auth_ok     ✓ 'rate>0.99' rate=100.00%
    nexora_ws_auth_ready  ✓ 'p(95)<1000' p(95)=866.2ms   ✓ 'p(99)<3000' p(99)=896.44ms
    nexora_ws_msg_echo    ✓ 'p(95)<1500' p(95)=407.25ms
    nexora_ws_msg_echo_ok ✓ 'rate>0.99' rate=100.00%
    nexora_ws_pong_ok     ✓ 'rate>0.99' rate=100.00%
    nexora_ws_pong_rtt    ✓ 'p(95)<500' p(95)=29.55ms
    nexora_ws_session_ok  ✓ 'rate>0.99' rate=100.00%
    nexora_ws_sub_ok      ✓ 'rate>0.99' rate=100.00%
    ws_connecting         ✓ 'p(95)<1000' p(95)=114.25ms
  █ TOTAL RESULTS
    checks_succeeded...: 100.00% 66 out of 66
    ✓ comment.list is 200        ✓ conversation.open-direct is 200   ✓ reaction.put is 200
    ✓ feed.home is 200           ✓ post.create is 201                ✓ message.send is 201
    ✓ message.list is 200        ✓ comment.create is 201             ✓ feed.home.next is 200
    ✓ reaction.remove is 200     ✓ post.detail is 200
    ✓ ws session authenticated   ✓ ws session held and closed by client
    http_req_duration..............: avg=252.21ms min=12.82ms med=62.1ms  max=2.81s    p(90)=558.83ms p(95)=1.76s    p(99)=2.79s
      { flow:comments }............: avg=253.69ms min=25.42ms med=62.82ms max=1.89s    p(90)=501.13ms p(95)=1.14s    p(99)=1.74s
      { flow:feed }................: avg=213.3ms  min=12.82ms med=68.29ms max=2.13s    p(90)=325.64ms p(95)=877.72ms p(99)=1.88s
      { flow:messaging }...........: avg=234.81ms min=14.5ms  med=63.21ms max=2.81s    p(90)=295.55ms p(95)=670.6ms  p(99)=2.38s
      { flow:posts }...............: avg=222.47ms min=29.34ms med=48.04ms max=590.05ms p(90)=481.65ms p(95)=535.85ms p(99)=579.21ms
      { flow:reactions }...........: avg=376.38ms min=19.92ms med=56.63ms max=2.79s    p(90)=782.3ms  p(95)=1.78s    p(99)=2.59s
    http_req_failed................: 0.00%   0 out of 63
    http_reqs......................: 63      1.530213/s
    iterations.....................: 46      1.117298/s
    vus............................: 1       min=1       max=6
    ws_connecting..................: avg=87.44ms  min=57.65ms med=87.44ms max=117.23ms p(90)=111.27ms p(95)=114.25ms
    ws_session_duration............: avg=20.53s   min=20.15s  med=20.53s  max=20.9s
    ws_sessions....................: 2
running (0m41.2s), 0/6 VUs, 46 complete and 0 interrupted iterations
```

## Bottlenecks observed

- None attributable to the system. Medians sit at 48–68 ms per flow; the p95/p99 tail is a handful of
  requests at 1–2.8 s out of 63, on a host at load average ≈ 5.7 with the load generator, both JVMs,
  PostgreSQL and Redis sharing 8 cores. A run three minutes earlier (before the harness fix below) had
  overall p95 = 300 ms and p99 = 619 ms with the same scripts, which is the scale of variance on this host.

## Caveats

- 63 requests and 2 sockets is too small a sample for percentiles to mean much.
- The earlier run failed `nexora_ws_session_ok` (1 / 3) because the harness answered the gateway's
  server-initiated `PING` with a `PONG` frame; `PONG` is not an inbound frame type, so the gateway closed
  4400 `UNKNOWN_FRAME_TYPE`. The script was fixed to not answer; this is the run after that fix. That run
  also started with expired tokens (the file was 26 min old) and refreshed all 6 in-run, which is why
  `setup()` now aborts on tokens older than 14 min.

## Repeat run (04:37Z, host load average ≈ 12)

Same command after the threshold keys moved to `{phase:main}` (so setup()'s health probe is excluded; in the
run above that probe was 1 of the 63 requests). Functionally identical: checks 60 / 60, `http_req_failed`
0 / 57, every WS rate metric 100 %, no 429s, no unexpected closes. Latency thresholds failed further with
the host roughly twice as loaded: `http_req_duration{phase:main}` p95 3.67 s / p99 4.31 s,
`nexora_ws_auth_ready` p95 1.68 s, `nexora_ws_msg_echo` p95 3 s, `nexora_ws_pong_rtt` p95 633.85 ms.
Tracking host load this closely is the reason laptop numbers are not results.

## Follow-ups

- Run smoke against staging from a separate generator to get a baseline that is not dominated by a
  shared laptop.
