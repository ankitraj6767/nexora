#!/usr/bin/env python3
"""Verify same-invocation Playwright discovery and run JSON evidence, without printing payloads."""

import argparse
import collections
import json
import os
import pathlib
import sys


MAX_REPORT_BYTES = 64 * 1024 * 1024
COUNTS = ("expected", "skipped", "unexpected", "flaky")
# Optional providers and empty isolated fixtures are not evidence of successful execution.
VIDEO_SKIPS = {
    ("video.spec.ts", "a video post uploads, processes and plays"),
    ("video.spec.ts", "a PUBLIC reel is published from the reels page"),
    ("video.spec.ts", "a FRIENDS reel is published from the reels page"),
    ("video.spec.ts", "a video story plays in the viewer"),
    ("video.spec.ts", "a visible non-own reel can be reported and own history truthfully shows its canonical post"),
    ("video.spec.ts", "own reel edits its exact companion and media, then lost delete receipt stays locked for independent review"),
}
GIF_OPT_IN = (
    "comment-gif-opt-in.spec.ts",
    "explicit synthetic GIF opt-in enables real upload, exact GIF-only comment and manual original playback",
)
GIF_OPT_IN_REASON = "Explicit opt-in disposable loopback GIF-storage fixture only; never enables the capability"
STAFF_EMPTY = (
    "operations.spec.ts",
    "an operations admin sees the summary and the entries, and can open one",
)


class EvidenceError(ValueError):
    """Only fixed diagnostic identifiers are printed (never raw report content)."""


def require(condition, code):
    if not condition:
        raise EvidenceError(code)


def no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate-json-key")
        result[key] = value
    return result


def read_report(path):
    with pathlib.Path(path).open("rb") as handle:
        data = handle.read(MAX_REPORT_BYTES + 1)
    require(len(data) <= MAX_REPORT_BYTES, "report-too-large")
    return json.loads(data, object_pairs_hook=no_duplicate_keys)


def flatten(report, project, discovery):
    require(isinstance(report, dict), "report-shape")
    require(report.get("errors") == [], "global-errors")
    records = {}
    ids = set()
    def walk(suites):
        require(isinstance(suites, list), "suite-shape")
        for suite in suites:
            require(isinstance(suite, dict), "suite-shape")
            specs = suite.get("specs", [])
            require(isinstance(specs, list), "spec-shape")
            for spec in specs:
                require(isinstance(spec, dict), "spec-shape")
                sid, file, title = (spec.get(k) for k in ("id", "file", "title"))
                require(all(isinstance(x, str) and x for x in (sid, file, title)), "spec-identity")
                line = spec.get("line")
                require(type(line) is int and line > 0, "spec-line")
                tests = spec.get("tests")
                require(isinstance(tests, list) and len(tests) == 1, "project-selection")
                test = tests[0]
                require(isinstance(test, dict), "test-shape")
                require(test.get("projectName") == project and test.get("projectId") == project,
                        "project-identity")
                key = (sid, file, title, line)
                require(key not in records and sid not in ids, "duplicate-case")
                ids.add(sid)
                results = test.get("results")
                require(isinstance(results, list), "attempt-shape")
                if discovery:
                    require(not results and test.get("status") == "skipped", "inventory-not-discovery")
                else:
                    require(isinstance(spec.get("ok"), bool), "spec-verdict")
                records[key] = (test, spec.get("ok"))
            walk(suite.get("suites", []))
    walk(report.get("suites"))
    require(records, "empty-inventory")
    if discovery:
        stats = report.get("stats")
        require(isinstance(stats, dict) and stats.get("skipped") == len(records)
                and all(type(stats.get(k)) is int and stats[k] == 0
                        for k in ("expected", "unexpected", "flaky")), "inventory-count-mismatch")
    return records


def allowed_skip(surface, key, test):
    _, file, title, _ = key
    if surface == "web" and (file, title) in VIDEO_SKIPS:
        reason, category = "the API has no transcoder", "provider"
    elif surface == "web" and (file, title) == GIF_OPT_IN:
        # The standard CI profile leaves this explicitly opt-in fixture disabled.
        # Once the operator selects the synthetic profile, a skip is a failed gate.
        require(os.environ.get("NEXORA_GIF_COMMENTS_E2E") != "1", "required-gif-opt-in-skipped")
        reason, category = GIF_OPT_IN_REASON, "fixture"
    elif surface == "staff" and (file, title) == STAFF_EMPTY:
        reason, category = "the dead-letter queue is empty in this deployment", "fixture"
    else:
        raise EvidenceError("unexpected-skip")
    annotations = test.get("annotations")
    require(isinstance(annotations, list), "skip-annotation")
    skips = [x for x in annotations if isinstance(x, dict) and x.get("type") == "skip"]
    require(len(skips) == 1 and skips[0].get("description") == reason, "unexpected-skip-reason")
    return category


def verify(inventory, execution, surface, project):
    require(surface in ("web", "staff", "creator"), "surface")
    require(project in (("chromium", "mobile") if surface == "web" else ("chromium",)), "project")
    discovered = flatten(inventory, project, True)
    actual = flatten(execution, project, False)
    require(set(discovered) == set(actual), "case-inventory-mismatch")
    counts = collections.Counter({k: 0 for k in COUNTS})
    optional = collections.Counter(provider=0, fixture=0, retried=0)
    for key, (test, ok) in actual.items():
        status = test.get("status")
        expected = test.get("expectedStatus")
        results = test["results"]
        require(status in COUNTS and bool(results), "missing-attempt")
        attempts = []
        for index, attempt in enumerate(results):
            require(isinstance(attempt, dict) and type(attempt.get("retry")) is int
                    and attempt["retry"] == index, "attempt-sequence")
            attempt_status = attempt.get("status")
            require(attempt_status in ("passed", "failed", "timedOut", "skipped", "interrupted"),
                    "attempt-status")
            attempts.append(attempt_status)
        if status == "expected":
            require(expected == "passed" and attempts[-1] == "passed"
                    and all(x in ("passed", "skipped") for x in attempts[:-1]) and ok, "false-pass")
            if len(attempts) > 1:
                optional["retried"] += 1
        elif status == "flaky":
            require(expected == "passed" and len(attempts) >= 2 and attempts[-1] == "passed"
                    and any(x in ("failed", "timedOut", "interrupted") for x in attempts[:-1])
                    and all(x in ("passed", "skipped", "failed", "timedOut", "interrupted") for x in attempts[:-1])
                    and ok, "false-flake")
        elif status == "skipped":
            require(expected == "skipped" and attempts == ["skipped"] and ok, "unexecuted-case")
            optional[allowed_skip(surface, key, test)] += 1
        else:
            require(not ok, "false-failure")
        counts[status] += 1
    stats = execution.get("stats")
    require(isinstance(stats, dict) and all(type(stats.get(k)) is int and stats[k] == counts[k]
                                          for k in COUNTS), "summary-count-mismatch")
    require(counts["expected"] + counts["flaky"] > 0, "no-passing-case")
    require(counts["unexpected"] == 0, "unexpected-failure")
    return counts, optional


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("inventory", type=pathlib.Path)
    parser.add_argument("execution", type=pathlib.Path)
    parser.add_argument("--surface", required=True, choices=("web", "staff", "creator"))
    parser.add_argument("--project", required=True, choices=("chromium", "mobile"))
    args = parser.parse_args(argv)
    try:
        counts, optional = verify(read_report(args.inventory), read_report(args.execution),
                                  args.surface, args.project)
    except EvidenceError as error:
        print(f"Playwright evidence rejected: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, RecursionError):
        print("Playwright evidence rejected: unreadable-or-malformed-report", file=sys.stderr)
        return 1
    print(f"Playwright evidence: {args.surface}/{args.project}: "
          f"passed={counts['expected']} flaky={counts['flaky']} "
          f"retried-expected={optional['retried']} "
          f"provider-skipped={optional['provider']} fixture-skipped={optional['fixture']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
