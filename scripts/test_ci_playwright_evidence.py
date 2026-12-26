import copy
import os
import unittest
import unittest.mock

from ci_playwright_evidence import EvidenceError, verify


def spec(i, title, file="e2e/example.spec.ts", status="expected", attempts=None, reason=None):
    if attempts is None:
        attempts = ["passed"]
    return {
        "id": str(i), "title": title, "file": file, "line": i, "ok": status != "unexpected",
        "tests": [{
            "projectId": "chromium", "projectName": "chromium", "status": status,
            "expectedStatus": "skipped" if status == "skipped" else "passed",
            "annotations": [] if reason is None else [{"type": "skip", "description": reason}],
            "results": [{"retry": n, "status": value} for n, value in enumerate(attempts)],
        }],
    }


def reports(specs):
    stats = {k: 0 for k in ("expected", "flaky", "skipped", "unexpected")}
    for item in specs:
        stats[item["tests"][0]["status"]] += 1
    actual = {"errors": [], "stats": stats, "suites": [{"suites": [{"specs": specs}]}]}
    listing = copy.deepcopy(actual)
    listing["stats"] = {"expected": 0, "skipped": len(specs), "unexpected": 0, "flaky": 0}
    for item in listing["suites"][0]["suites"][0]["specs"]:
        item["tests"][0].update(status="skipped", results=[])
    return listing, actual


class EvidenceTest(unittest.TestCase):
    def test_pass_and_flake_counts(self):
        listing, actual = reports([spec(1, "one"), spec(2, "two", status="flaky", attempts=["failed", "passed"])])
        counts, optional = verify(listing, actual, "web", "chromium")
        self.assertEqual((counts["expected"], counts["flaky"], optional["provider"]), (1, 1, 0))

    def test_serial_recovered_is_explicit(self):
        listing, actual = reports([spec(1, "one", status="flaky", attempts=["failed", "passed"]),
                                    spec(2, "two", attempts=["skipped", "passed"])])
        counts, optional = verify(listing, actual, "web", "chromium")
        self.assertEqual((counts["expected"], counts["flaky"], optional["retried"]), (1, 1, 1))

    def test_video_optional(self):
        listing, actual = reports([spec(1, "one"), spec(2, "a PUBLIC reel is published from the reels page",
            "video.spec.ts", "skipped", ["skipped"], "the API has no transcoder")])
        _, optional = verify(listing, actual, "web", "chromium")
        self.assertEqual(optional["provider"], 1)

    def test_friends_reel_optional(self):
        listing, actual = reports([spec(1, "one"), spec(2, "a FRIENDS reel is published from the reels page",
            "video.spec.ts", "skipped", ["skipped"], "the API has no transcoder")])
        _, optional = verify(listing, actual, "web", "chromium")
        self.assertEqual(optional["provider"], 1)

    def test_new_video_reel_journeys_optional_only_for_missing_transcoder(self):
        titles = [
            "a visible non-own reel can be reported and own history truthfully shows its canonical post",
            "own reel edits its exact companion and media, then lost delete receipt stays locked for independent review",
        ]
        listing, actual = reports([
            spec(1, "one"),
            *[spec(i + 2, title, "video.spec.ts", "skipped", ["skipped"], "the API has no transcoder")
              for i, title in enumerate(titles)],
        ])
        _, optional = verify(listing, actual, "web", "chromium")
        self.assertEqual(optional["provider"], 2)

    def test_new_video_reel_journeys_wrong_file_or_reason_rejected(self):
        titles = [
            "a visible non-own reel can be reported and own history truthfully shows its canonical post",
            "own reel edits its exact companion and media, then lost delete receipt stays locked for independent review",
        ]
        for title in titles:
            with self.subTest(title=title, case="wrong-file"):
                with self.assertRaisesRegex(EvidenceError, "unexpected-skip"):
                    verify(*reports([spec(1, "one"), spec(2, title, "other.spec.ts",
                        "skipped", ["skipped"], "the API has no transcoder")]), "web", "chromium")
            with self.subTest(title=title, case="wrong-reason"):
                with self.assertRaisesRegex(EvidenceError, "unexpected-skip-reason"):
                    verify(*reports([spec(1, "one"), spec(2, title, "video.spec.ts",
                        "skipped", ["skipped"], "different provider reason")]), "web", "chromium")

    def test_retired_video_title_not_allowed(self):
        with self.assertRaisesRegex(EvidenceError, "unexpected-skip"):
            verify(*reports([spec(1, "one"), spec(2, "a reel is published from the reels page",
                "video.spec.ts", "skipped", ["skipped"], "the API has no transcoder")]), "web", "chromium")

    def test_gif_default_off_exact_fixture_skip_is_not_provider_proof(self):
        title = "explicit synthetic GIF opt-in enables real upload, exact GIF-only comment and manual original playback"
        reason = "Explicit opt-in disposable loopback GIF-storage fixture only; never enables the capability"
        evidence = reports([spec(1, "one"), spec(2, title, "comment-gif-opt-in.spec.ts",
            "skipped", ["skipped"], reason)])
        with unittest.mock.patch.dict(os.environ, {"NEXORA_GIF_COMMENTS_E2E": "0"}):
            counts, optional = verify(*evidence, "web", "chromium")
            self.assertEqual((counts["expected"], counts["skipped"], optional["fixture"], optional["provider"]),
                             (1, 1, 1, 0))
            for file, name, why in [
                ("other.spec.ts", title, reason),
                ("comment-gif-opt-in.spec.ts", title + " changed", reason),
                ("comment-gif-opt-in.spec.ts", title, reason + " changed"),
            ]:
                with self.subTest(file=file, name=name), self.assertRaises(EvidenceError):
                    verify(*reports([spec(1, "one"), spec(2, name, file,
                        "skipped", ["skipped"], why)]), "web", "chromium")
            with self.assertRaisesRegex(EvidenceError, "unexpected-skip"):
                verify(*evidence, "staff", "chromium")
        with unittest.mock.patch.dict(os.environ, {"NEXORA_GIF_COMMENTS_E2E": "1"}):
            with self.assertRaisesRegex(EvidenceError, "required-gif-opt-in-skipped"):
                verify(*evidence, "web", "chromium")
            counts, optional = verify(*reports([spec(1, "one"),
                spec(2, title, "comment-gif-opt-in.spec.ts")]), "web", "chromium")
            self.assertEqual((counts["expected"], counts["skipped"], optional["fixture"]), (2, 0, 0))

    def test_empty_staff_fixture(self):
        listing, actual = reports([spec(1, "one"), spec(2,
            "an operations admin sees the summary and the entries, and can open one",
            "operations.spec.ts", "skipped", ["skipped"], "the dead-letter queue is empty in this deployment")])
        _, optional = verify(listing, actual, "staff", "chromium")
        self.assertEqual(optional["fixture"], 1)

    def test_unknown_skip(self):
        with self.assertRaisesRegex(EvidenceError, "unexpected-skip"):
            verify(*reports([spec(1, "one"), spec(2, "required", status="skipped", attempts=["skipped"],
                reason="synthetic skipped")]), "web", "chromium")

    def test_wrong_skip_reason(self):
        with self.assertRaisesRegex(EvidenceError, "unexpected-skip-reason"):
            verify(*reports([spec(1, "one"), spec(2, "a PUBLIC reel is published from the reels page",
                "video.spec.ts", "skipped", ["skipped"], "wrong reason")]), "web", "chromium")

    def test_missing_case(self):
        listing, actual = reports([spec(1, "one"), spec(2, "two")])
        actual["suites"][0]["suites"][0]["specs"].pop()
        with self.assertRaisesRegex(EvidenceError, "case-inventory-mismatch"):
            verify(listing, actual, "web", "chromium")

    def test_duplicate_case(self):
        s = spec(1, "one")
        with self.assertRaisesRegex(EvidenceError, "duplicate-case"):
            verify(*reports([s, s]), "web", "chromium")

    def test_wrong_project(self):
        with self.assertRaisesRegex(EvidenceError, "project-identity"):
            verify(*reports([spec(1, "one")]), "web", "mobile")

    def test_missing_attempt(self):
        with self.assertRaisesRegex(EvidenceError, "missing-attempt"):
            verify(*reports([spec(1, "one", attempts=[])]), "web", "chromium")

    def test_wrong_retry_sequence(self):
        listing, actual = reports([spec(1, "one", status="flaky", attempts=["failed", "passed"])])
        actual["suites"][0]["suites"][0]["specs"][0]["tests"][0]["results"][1]["retry"] = 2
        with self.assertRaisesRegex(EvidenceError, "attempt-sequence"):
            verify(listing, actual, "web", "chromium")

    def test_forged_pass(self):
        with self.assertRaisesRegex(EvidenceError, "false-pass"):
            verify(*reports([spec(1, "one", attempts=["failed"])]), "web", "chromium")

    def test_inconsistent_counts(self):
        listing, actual = reports([spec(1, "one")])
        actual["stats"]["expected"] = 2
        with self.assertRaisesRegex(EvidenceError, "summary-count-mismatch"):
            verify(listing, actual, "web", "chromium")

    def test_global_errors(self):
        listing, actual = reports([spec(1, "one")])
        actual["errors"] = [{"message": "do not print arbitrary report content"}]
        with self.assertRaisesRegex(EvidenceError, "global-errors"):
            verify(listing, actual, "web", "chromium")

    def test_all_skipped_rejected(self):
        with self.assertRaisesRegex(EvidenceError, "no-passing-case"):
            verify(*reports([spec(2, "a PUBLIC reel is published from the reels page", "video.spec.ts",
                "skipped", ["skipped"], "the API has no transcoder")]), "web", "chromium")

    def test_unexpected_fails_even_with_other_pass(self):
        with self.assertRaisesRegex(EvidenceError, "unexpected-failure"):
            verify(*reports([spec(1, "one"), spec(2, "two", status="unexpected", attempts=["failed"])]),
                "web", "chromium")


if __name__ == "__main__":
    unittest.main()
