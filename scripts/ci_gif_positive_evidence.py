#!/usr/bin/env python3
"""Require precisely one first-attempt positive GIF browser witness, never a skip."""

import argparse
import os
import pathlib
import sys

from ci_playwright_evidence import (EvidenceError, GIF_OPT_IN, flatten, read_report,
                                    require, verify)


def verify_inventory(inventory):
    require(os.environ.get("NEXORA_GIF_COMMENTS_E2E") == "1", "gif-opt-in-not-explicit")
    discovered = flatten(inventory, "chromium", True)
    require(len(discovered) == 1, "gif-positive-single-discovery")
    (_, file, title, _), (test, _) = next(iter(discovered.items()))
    require((file, title) == GIF_OPT_IN, "gif-positive-case-identity")
    require(test.get("expectedStatus") == "passed", "gif-positive-case-not-enabled")


def verify_positive(inventory, execution):
    verify_inventory(inventory)
    counts, optional = verify(inventory, execution, "web", "chromium")
    require(counts["expected"] == 1 and all(counts[key] == 0 for key in
            ("unexpected", "skipped", "flaky")) and all(optional[key] == 0 for key in
            ("provider", "fixture", "retried")), "gif-positive-not-first-attempt-pass")


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("inventory", type=pathlib.Path)
    parser.add_argument("execution", type=pathlib.Path, nargs="?")
    args = parser.parse_args(argv)
    try:
        inventory = read_report(args.inventory)
        if args.execution is None:
            verify_inventory(inventory)
        else:
            verify_positive(inventory, read_report(args.execution))
    except EvidenceError as error:
        print(f"GIF positive evidence rejected: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, RecursionError):
        print("GIF positive evidence rejected: unreadable-or-malformed-report", file=sys.stderr)
        return 1
    if args.execution is None:
        print("GIF positive evidence: one exact Chromium case discovered")
    else:
        print("GIF positive evidence: passed=1 flaky=0 retried=0 skipped=0 failed=0")
    return 0


if __name__ == "__main__":
    sys.exit(main())
