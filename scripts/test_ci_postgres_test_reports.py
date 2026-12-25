"""Offline fixtures for the PostgreSQL test selection/evidence verifier."""

from pathlib import Path
import tempfile
import unittest

from ci_postgres_test_reports import EvidenceError, discover, verify

CLASS = "com.nexora.FixtureDbTest"
OTHER = "com.nexora.AddedDbTest"


def report(name, tests=1, skipped=0, failures=0, errors=0, body=None):
    cases = body if body is not None else "".join(
        f'<testcase classname="{name}" name="case{i}"/>' for i in range(tests))
    return (f'<testsuite name="{name}" tests="{tests}" skipped="{skipped}" '
            f'failures="{failures}" errors="{errors}">{cases}</testsuite>')


class PostgresEvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def source(self, name, tests=1, annotation="ThrowawayPostgres.URL_ENV"):
        (self.directory / (name.split(".")[-1] + ".java")).write_text(
            'package com.nexora;\n'
            f'@EnabledIfEnvironmentVariable(named = {annotation}, matches = ".+")\n'
            + "\n".join(f"    @Test void check{i}() {{}}" for i in range(tests)),
            encoding="utf-8")

    def xml(self, filename, content):
        (self.directory / f"TEST-{filename}.xml").write_text(content, encoding="utf-8")

    def test_discovery_includes_new_classes_and_nested_source_cases(self):
        self.source(CLASS, 2)
        self.source(OTHER, annotation='"NEXORA_TEST_PG_URL"')
        self.assertEqual(discover(self.directory, {CLASS: 2}), {CLASS: 2, OTHER: 1})

    def test_missing_or_removed_required_source_fails(self):
        self.source(CLASS, 1)
        for expected in ({CLASS: 2}, {CLASS: 1, OTHER: 1}):
            with self.subTest(expected=expected), self.assertRaises(EvidenceError):
                discover(self.directory, expected)

    def test_nested_reports_count_without_requiring_nonexistent_outer_report(self):
        self.xml("nested1", report(CLASS + "$First", 1))
        self.xml("nested2", report(CLASS + "$Second", 2))
        self.assertEqual(verify(self.directory, {CLASS: 3}), 3)

    def test_missing_class_zero_or_short_count_fails(self):
        self.xml("one", report(CLASS, 1))
        for selected in ({CLASS: 2}, {CLASS: 1, OTHER: 1}):
            with self.subTest(selected=selected), self.assertRaises(EvidenceError):
                verify(self.directory, selected)
        self.xml("one", report(CLASS, 0))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 1})

    def test_declared_skips_failures_or_missing_cases_fail(self):
        for body in (report(CLASS, skipped=1), report(CLASS, failures=1),
                     report(CLASS, errors=1), report(CLASS, tests=2, body=""),
                     report(CLASS, body=f'<testcase classname="{CLASS}"><skipped/></testcase>')):
            with self.subTest(body=body):
                self.xml("report", body)
                with self.assertRaises(EvidenceError):
                    verify(self.directory, {CLASS: 1})

    def test_duplicate_or_unselected_reports_fail(self):
        self.xml("valid", report(CLASS))
        for name in (CLASS, OTHER):
            with self.subTest(name=name):
                self.xml("extra", report(name))
                with self.assertRaises(EvidenceError):
                    verify(self.directory, {CLASS: 1})

    def test_duplicate_or_unnamed_testcases_fail_even_when_counts_match(self):
        duplicate = f'<testcase classname="{CLASS}" name="same"/>'
        for content, count in (
            (duplicate + duplicate, 2),
            (f'<testcase classname="{CLASS}"/>', 1),
            (f'<testcase classname="{CLASS}" name=" "/>', 1),
        ):
            with self.subTest(content=content):
                self.xml("one", report(CLASS, tests=count, body=content))
                with self.assertRaises(EvidenceError):
                    verify(self.directory, {CLASS: count})
        self.xml("one", report(CLASS, body=duplicate))
        self.xml("two", report(CLASS + "$Nested", body=duplicate))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 2})

    def test_case_cannot_be_attributed_to_wrong_class(self):
        self.xml("wrong-case", report(CLASS, body=f'<testcase classname="{OTHER}" name="case0"/>'))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 1, OTHER: 1})


if __name__ == "__main__":
    unittest.main()
