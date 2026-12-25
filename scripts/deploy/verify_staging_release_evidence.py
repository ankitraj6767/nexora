#!/usr/bin/env python3
"""Check local, private evidence for a synthetic staging release; never deploy or authenticate evidence."""

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import re
import sys

DEPLOYABLES = {"api", "realtime", "workers", "web", "admin", "creator-studio"}
CORE_TABLES = {"flyway_schema_history", "identity_user", "posts_post", "security_audit_event"}
MAX_BYTES = 128 * 1024
COMMIT = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
SOURCE = re.compile(r"[a-z][a-z0-9-]{0,62}")
REPOSITORY = "ankitraj6767/nexora"


class InvalidEvidence(ValueError):
    """Contains a fixed diagnostic label, not input or private identifiers."""


def require(ok, label):
    if not ok:
        raise InvalidEvidence(label)


def member(value, label):
    require(type(value) is dict, label)
    return value


def unique_object(pairs):
    result = {}
    for name, value in pairs:
        require(name not in result, "duplicate JSON key")
        result[name] = value
    return result


def reject_constant(_value):
    raise InvalidEvidence("invalid JSON constant")


def read_evidence(path):
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    require(len(data) <= MAX_BYTES, "oversized evidence")
    return json.loads(data, object_pairs_hook=unique_object, parse_constant=reject_constant), data


def success(entry):
    return entry.get("status") == "completed" and entry.get("conclusion") == "success"


def run_metadata(value, path, commit, *, events=("push",)):
    require(type(value) is dict and type(value.get("repository")) is dict, "missing run metadata")
    require(value["repository"].get("full_name") == REPOSITORY and value.get("path") == path
            and value.get("event") in events and value.get("head_branch") == "main"
            and value.get("head_sha") == commit and type(value.get("id")) is int and value["id"] > 0
            and type(value.get("run_attempt")) is int and value["run_attempt"] > 0,
            "run identity or expected commit does not match")
    return value


def utc_time(value):
    require(isinstance(value, str) and bool(re.fullmatch(
        r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", value)), "missing UTC restore timestamp")
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise InvalidEvidence("invalid UTC restore timestamp") from error


def validate(pack, report, report_bytes, *, commit, staging_source, now):
    require(bool(COMMIT.fullmatch(commit)) and bool(SOURCE.fullmatch(staging_source)),
            "invalid expected commit or staging source")
    pack = member(pack, "invalid evidence manifest")
    require(type(pack.get("schemaVersion")) is int and pack["schemaVersion"] == 1
            and pack.get("scope") == "synthetic-staging" and pack.get("commit") == commit,
            "manifest scope or commit does not match")
    ci = run_metadata(pack.get("ciRun"), ".github/workflows/ci.yml", commit)
    api = run_metadata(pack.get("apiContractRun"), ".github/workflows/api-contract-push.yml", commit)
    require(success(ci) and success(api), "CI or direct-push API contract is not successful")
    # A release operator may manually dispatch Deploy after confirming the main-push gates.
    # CI and the direct-push API contract above must still be successful push runs.
    deploy = run_metadata(pack.get("deployRun"), ".github/workflows/deploy.yml", commit,
                          events=("push", "workflow_dispatch"))

    # GitHub's job records do not always include run_attempt. Supply the exact attempt's
    # jobs response with its independently captured endpoint, never the /jobs?filter=all list.
    job_evidence = member(pack.get("deployJobs"), "missing deployment jobs")
    endpoint = f"/repos/{REPOSITORY}/actions/runs/{deploy['id']}/attempts/{deploy['run_attempt']}/jobs"
    require(job_evidence.get("endpoint") == endpoint, "deployment jobs are not from the expected attempt")
    jobs = job_evidence.get("jobs")
    wanted = {"Build and push " + name for name in DEPLOYABLES} | {
        "Deploy staging", "Staging browser check",
    }
    require(type(jobs) is list, "missing deployment jobs")
    matched = {}
    for job in jobs:
        job = member(job, "invalid deployment job")
        name = job.get("name")
        if not isinstance(name, str) or name not in wanted:
            continue
        require(name not in matched and type(job.get("id")) is int and job["id"] > 0
                and type(job.get("run_id")) is int and job["run_id"] == deploy["id"]
                and job.get("head_sha") == commit
                and ("run_attempt" not in job or (type(job["run_attempt"]) is int
                                                  and job["run_attempt"] == deploy["run_attempt"])),
                "deployment job attempt or commit does not match")
        require(success(job), "required build or staging job was not successful")
        matched[name] = job
    require(matched.keys() == wanted, "required build or staging job evidence is missing")
    steps = matched["Deploy staging"].get("steps")
    require(type(steps) is list, "missing staging smoke step")
    smoke = [step for step in steps if type(step) is dict and step.get("name") == "Smoke test"]
    require(len(smoke) == 1 and success(smoke[0]), "staging smoke was not successful")
    steps = matched["Staging browser check"].get("steps")
    require(type(steps) is list, "missing staging browser journey step")
    journeys = [step for step in steps if type(step) is dict
                and step.get("name") == "Run the critical journeys against staging"]
    require(len(journeys) == 1 and success(journeys[0]), "staging browser journeys were not successful")

    images = member(pack.get("images"), "missing image evidence")
    require(images.keys() == DEPLOYABLES, "missing or unexpected deployable")
    for image in images.values():
        image = member(image, "invalid image evidence")
        require(image.get("commit") == commit and type(image.get("deployRunId")) is int
                and image["deployRunId"] == deploy["id"] and type(image.get("runAttempt")) is int
                and image["runAttempt"] == deploy["run_attempt"]
                and image.get("platform") == "linux/arm64",
                "image commit or deployment attempt does not match")
        built, staged = image.get("builtDigest"), image.get("stagedDigest")
        require(isinstance(built, str) and bool(DIGEST.fullmatch(built)) and built == staged,
                "built and staged image digests do not match")

    restore = member(pack.get("privateRestore"), "missing private restore evidence")
    require(restore.get("scope") == "private-synthetic-staging"
            and restore.get("deletionConfirmed") is True and restore.get("source") == staging_source
            and restore.get("reportSha256") == hashlib.sha256(report_bytes).hexdigest(),
            "private restore report, source, or deletion confirmation is missing")
    report = member(report, "invalid restore report")
    require(report.get("executed") is True and report.get("source") == staging_source
            and report.get("mode") in ("snapshot", "pitr"),
            "restore was not executed for the expected staging source")
    counts = member(report.get("rowCounts"), "missing restore SQL checks")
    require(CORE_TABLES <= counts.keys() and
            all(type(counts[table]) is int and counts[table] > 0 for table in CORE_TABLES),
            "restore SQL checks are empty or incomplete")
    require(all(type(report.get(field)) is int and report[field] >= 0 for field in (
        "restoreRequestSeconds", "restoreSeconds", "databaseChecksSeconds")),
        "restore measurements are missing")
    started = utc_time(report.get("started"))
    require(now - timedelta(days=31) <= started <= now, "restore evidence is stale or from the future")
    # This deliberately does not calculate or claim achieved RPO, application RTO, or launch approval.


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True, help="Independently selected full Git commit")
    parser.add_argument("--staging-source", required=True, help="Independently selected synthetic staging DB")
    parser.add_argument("--manifest", type=Path, required=True, help="Private staging evidence manifest")
    parser.add_argument("--restore-report", type=Path, required=True, help="Existing private restore-drill JSON")
    args = parser.parse_args(argv)
    try:
        pack, _ = read_evidence(args.manifest)
        report, raw = read_evidence(args.restore_report)
        validate(pack, report, raw, commit=args.commit, staging_source=args.staging_source,
                 now=datetime.now(timezone.utc))
    except InvalidEvidence as error:
        print(f"STAGING EVIDENCE BLOCKED: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, UnicodeError, RecursionError):
        print("STAGING EVIDENCE BLOCKED: missing or unreadable evidence file", file=sys.stderr)
        return 1
    print("STAGING EVIDENCE COMPLETE (metadata only; not a launch or deployment approval)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
