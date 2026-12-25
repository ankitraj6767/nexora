"""Offline tests. Every provider response and release fixture is fictional."""

from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from verify_staging_release_evidence import (
    CORE_TABLES, DEPLOYABLES, InvalidEvidence, REPOSITORY, read_evidence, validate,
)

COMMIT = "a" * 40
SOURCE = "nexora-fixture-staging"
DIGEST = "sha256:" + "7" * 64
NOW = datetime(2026, 12, 14, tzinfo=timezone.utc)
RUN_ID = 413
ATTEMPT = 2


def report_bytes(report):
    return json.dumps(report, sort_keys=True).encode()


def fixture():
    def run(id_, path):
        return {
            "id": id_, "run_attempt": ATTEMPT, "path": f".github/workflows/{path}",
            "event": "push", "head_branch": "main", "head_sha": COMMIT,
            "repository": {"full_name": REPOSITORY},
            "status": "completed", "conclusion": "success",
        }

    def job(id_, name):
        return {"id": id_, "name": name, "run_id": RUN_ID, "head_sha": COMMIT,
                "status": "completed", "conclusion": "success"}

    report = {
        "source": SOURCE, "executed": True, "mode": "pitr", "started": "2026-12-10T08:00:00Z",
        "restoreRequestSeconds": 3, "restoreSeconds": 120, "databaseChecksSeconds": 10,
        "achievedRpoSeconds": None, "rowCounts": {table: 1 for table in CORE_TABLES},
    }
    staging = job(200, "Deploy staging")
    staging["steps"] = [{"name": "Smoke test", "status": "completed", "conclusion": "success"}]
    browser = job(201, "Staging browser check")
    browser["steps"] = [{"name": "Run the critical journeys against staging",
                         "status": "completed", "conclusion": "success"}]
    manifest = {
        "schemaVersion": 1, "scope": "synthetic-staging", "commit": COMMIT,
        "ciRun": run(411, "ci.yml"), "apiContractRun": run(412, "api-contract-push.yml"),
        # Production approval stays outstanding and is not considered a private staging blocker.
        "deployRun": {**run(RUN_ID, "deploy.yml"), "status": "waiting", "conclusion": None},
        "deployJobs": {
            "endpoint": f"/repos/{REPOSITORY}/actions/runs/{RUN_ID}/attempts/{ATTEMPT}/jobs",
            "jobs": [
                staging, browser,
                *[job(index + 1, f"Build and push {name}") for index, name in enumerate(sorted(DEPLOYABLES))],
            ],
        },
        "images": {
            name: {"commit": COMMIT, "deployRunId": RUN_ID, "runAttempt": ATTEMPT,
                   "platform": "linux/arm64", "builtDigest": DIGEST, "stagedDigest": DIGEST}
            for name in DEPLOYABLES
        },
        "privateRestore": {
            "scope": "private-synthetic-staging", "source": SOURCE, "deletionConfirmed": True,
            "reportSha256": hashlib.sha256(report_bytes(report)).hexdigest(),
        },
    }
    return manifest, report


class StagingEvidenceTests(unittest.TestCase):
    def test_complete_metadata_does_not_require_production_or_invent_rpo(self):
        p, r = fixture()
        self.assertIsNone(validate(p, r, report_bytes(r), commit=COMMIT, staging_source=SOURCE, now=NOW))
        self.assertIsNone(r["achievedRpoSeconds"])

    def test_manually_dispatched_deploy_requires_the_same_main_and_push_gates(self):
        pack, report = fixture()
        pack["deployRun"]["event"] = "workflow_dispatch"
        raw = report_bytes(report)
        self.assertIsNone(validate(pack, report, raw, commit=COMMIT, staging_source=SOURCE, now=NOW))
        edits = (
            ("wrong manual branch", lambda p: p["deployRun"].update(head_branch="feature")),
            ("wrong manual commit", lambda p: p["deployRun"].update(head_sha="9" * 40)),
            ("unexpected deploy event", lambda p: p["deployRun"].update(event="workflow_run")),
            ("manual CI is not a push gate", lambda p: p["ciRun"].update(event="workflow_dispatch")),
            ("manual contract is not a push gate", lambda p: p["apiContractRun"].update(event="workflow_dispatch")),
        )
        for label, mutate in edits:
            with self.subTest(label=label):
                bad = deepcopy(pack)
                mutate(bad)
                with self.assertRaisesRegex(InvalidEvidence, "run identity"):
                    validate(bad, report, raw, commit=COMMIT, staging_source=SOURCE, now=NOW)

    def test_pending_skipped_failed_and_mismatched_release_evidence_fail_closed(self):
        p, r = fixture()
        edits = (
            ("skipped CI", lambda m: m["ciRun"].update(conclusion="skipped")),
            ("failed direct contract", lambda m: m["apiContractRun"].update(conclusion="failure")),
            ("not same commit", lambda m: m["ciRun"].update(head_sha="7" * 40)),
            ("wrong deploy repo", lambda m: m["deployRun"]["repository"].update(full_name="test/fork")),
            ("wrong attempt URL", lambda m: m["deployJobs"].update(endpoint="/jobs?filter=all")),
            ("skipped staging", lambda m: m["deployJobs"]["jobs"][0].update(conclusion="skipped")),
            ("missing staging browser", lambda m: m["deployJobs"]["jobs"].pop(1)),
            ("wrong job commit", lambda m: m["deployJobs"]["jobs"][0].update(head_sha="8" * 40)),
            ("wrong job attempt", lambda m: m["deployJobs"]["jobs"][0].update(run_attempt=1)),
            ("skipped staging smoke", lambda m: m["deployJobs"]["jobs"][0]["steps"][0].update(conclusion="skipped")),
            ("missing image", lambda m: m["images"].pop("workers")),
            ("wrong image commit", lambda m: m["images"]["api"].update(commit="6" * 40)),
            ("wrong platform", lambda m: m["images"]["api"].update(platform="linux/amd64")),
            ("tag pretending digest", lambda m: m["images"]["api"].update(builtDigest=COMMIT, stagedDigest=COMMIT)),
            ("wrong image digest", lambda m: m["images"]["api"].update(stagedDigest="sha256:" + "8" * 64)),
            ("missing private restore", lambda m: m.pop("privateRestore")),
            ("missing deletion proof", lambda m: m["privateRestore"].update(deletionConfirmed=False)),
            ("wrong restore hash", lambda m: m["privateRestore"].update(reportSha256="8" * 64)),
        )
        for label, mutate in edits:
            with self.subTest(label=label):
                copy = deepcopy(p)
                mutate(copy)
                with self.assertRaises(InvalidEvidence):
                    validate(copy, r, report_bytes(r), commit=COMMIT, staging_source=SOURCE, now=NOW)

    def test_staging_browser_job_needs_exactly_one_successful_journey_step(self):
        p, r = fixture()
        step = p["deployJobs"]["jobs"][1]["steps"][0]
        for steps in (None, [], [{**step, "conclusion": "skipped"}],
                      [{**step, "status": "in_progress", "conclusion": None}],
                      [{**step, "name": "Install Playwright browsers"}], [step, step]):
            with self.subTest(steps=steps):
                bad = deepcopy(p)
                browser = bad["deployJobs"]["jobs"][1]
                if steps is None:
                    browser.pop("steps")
                else:
                    browser["steps"] = steps
                with self.assertRaisesRegex(InvalidEvidence, "staging browser"):
                    validate(bad, r, report_bytes(r), commit=COMMIT, staging_source=SOURCE, now=NOW)

    def test_even_correctly_hashed_dry_run_stale_or_unsafe_restore_fails(self):
        p, r = fixture()
        changes = (
            {"executed": False}, {"source": "nexora-fixture-production"}, {"rowCounts": {}},
            {"rowCounts": {table: 0 for table in CORE_TABLES}}, {"databaseChecksSeconds": None},
            {"started": "2026-10-01T08:00:00Z"}, {"started": "2026-12-31T08:00:00Z"},
            {"started": "2026-02-31T08:00:00Z"}, {"mode": ["pitr"]},
        )
        for change in changes:
            with self.subTest(change=change):
                copy = deepcopy(p)
                bad = {**r, **change}
                raw = report_bytes(bad)
                copy["privateRestore"]["reportSha256"] = hashlib.sha256(raw).hexdigest()
                with self.assertRaises(InvalidEvidence):
                    validate(copy, bad, raw, commit=COMMIT, staging_source=SOURCE, now=NOW)

    def test_unreadable_duplicate_and_oversized_local_reports(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "report.json"
            with self.assertRaises(FileNotFoundError):
                read_evidence(path)
            for value in (b'{"executed": false, "executed": true}', b"x" * (129 * 1024)):
                with self.subTest(length=len(value)):
                    path.write_bytes(value)
                    with self.assertRaises(InvalidEvidence):
                        read_evidence(path)


if __name__ == "__main__":
    unittest.main()
