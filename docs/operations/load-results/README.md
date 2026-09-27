# Load results

Recorded runs of the k6 suite in [`tests/load/`](../../../tests/load/README.md), one file per run:
`YYYY-MM-DD-<env>-<profile>.md`, written from [`TEMPLATE.md`](TEMPLATE.md).

**No capacity result has been recorded.** No S1, S2 or S3 run exists, so no load level is claimed
(`docs/testing/TEST_STRATEGY.md` §11). A level may be claimed only for the topology and commit of a
committed result that passed its thresholds.

| Date       | Env                | Profile | Thresholds                               | File                                                                                      |
| ---------- | ------------------ | ------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| 2026-09-27 | local (dev laptop) | smoke   | errors/checks/ws pass; HTTP latency fail | [2026-09-27-local-smoke.md](2026-09-27-local-smoke.md) — harness check only, not capacity |

Rules:

- Every file states the git SHA, the full topology with instance sizes, the exact command, and the raw k6
  summary. A number without its topology is not a result.
- Failed runs are recorded too. A result that only ever shows passes cannot be trusted.
- Local laptop runs are harness checks. They may be recorded, labelled as such, and are never capacity.
