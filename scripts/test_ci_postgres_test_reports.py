"""Offline fixtures for the PostgreSQL test selection/evidence verifier."""

from pathlib import Path
import tempfile
import unittest

from ci_postgres_test_reports import EvidenceError, declared_aliases, discover, verify

CLASS = "com.nexora.FixtureDbTest"
OTHER = "com.nexora.AddedDbTest"
NESTED = CLASS + "$Nested"


def report(name, tests=1, skipped=0, failures=0, errors=0, body=None, classname=None):
    cases = body if body is not None else "".join(
        f'<testcase classname="{classname or name}" name="case{i}"/>' for i in range(tests))
    return (f'<testsuite name="{name}" tests="{tests}" skipped="{skipped}" '
            f'failures="{failures}" errors="{errors}">{cases}</testsuite>')


class PostgresEvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def source(self, name, tests=1, annotation="ThrowawayPostgres.URL_ENV"):
        simple = name.split(".")[-1]
        (self.directory / (simple + ".java")).write_text(
            'package com.nexora;\n'
            f'@EnabledIfEnvironmentVariable(named = {annotation}, matches = ".+")\n'
            f'class {simple} {{\n'
            + "\n".join(f"    @Test void check{i}() {{}}" for i in range(tests)) + "\n}",
            encoding="utf-8")

    def xml(self, classname, content):
        (self.directory / f"TEST-{classname}.xml").write_text(content, encoding="utf-8")

    def test_discovery_includes_new_classes_and_nested_source_cases(self):
        self.source(CLASS, 2)
        self.source(OTHER, annotation='"NEXORA_TEST_PG_URL"')
        labels = {}
        self.assertEqual(discover(self.directory, {CLASS: 2}, labels), {CLASS: 2, OTHER: 1})
        self.assertEqual(labels, {CLASS: {CLASS: CLASS}, OTHER: {OTHER: OTHER}})

    def test_literal_parameterized_sources_count_every_execution_and_report(self):
        self.source(CLASS, 4)
        path = self.directory / "FixtureDbTest.java"
        existing = path.read_text(encoding="utf-8")
        parameterized = (
            '    @ParameterizedTest\n'
            '    @ValueSource(strings = {"ASSIGN", "UPDATE", "CLOSE"})\n'
            '    void first(String value) {}\n'
            '    @ParameterizedTest\n'
            '    @ValueSource(strings = {"REMOVE", "BAN"})\n'
            '    void second(String value) {}\n'
        )
        path.write_text(existing[:-1] + parameterized + "}", encoding="utf-8")
        selected = discover(self.directory, {CLASS: 9})
        self.assertEqual(selected, {CLASS: 9})
        self.xml(CLASS, report(CLASS, 9))
        self.assertEqual(verify(self.directory, selected), 9)
        self.xml(CLASS, report(CLASS, 8))
        with self.assertRaises(EvidenceError):
            verify(self.directory, selected)
        path.write_text(existing[:-1] + parameterized.replace(', "CLOSE"', '') + "}",
                        encoding="utf-8")
        with self.assertRaises(EvidenceError):
            discover(self.directory, {CLASS: 9})

    def test_literal_boolean_parameterized_source_counts_both_real_executions(self):
        self.source(CLASS, 3)
        path = self.directory / "FixtureDbTest.java"
        existing = path.read_text(encoding="utf-8")
        parameterized = (
            '    @ParameterizedTest\n'
            '    @ValueSource(booleans = {false, true})\n'
            '    void check(boolean value) {}\n'
        )
        path.write_text(existing[:-1] + parameterized + "}", encoding="utf-8")
        selected = discover(self.directory, {CLASS: 5})
        self.assertEqual(selected, {CLASS: 5})
        self.xml(CLASS, report(CLASS, 5))
        self.assertEqual(verify(self.directory, selected), 5)
        self.xml(CLASS, report(CLASS, 4))
        with self.assertRaises(EvidenceError):
            verify(self.directory, selected)
        for replacement in ("false", "false, false", "false, unresolved", '"false", true'):
            with self.subTest(replacement=replacement), self.assertRaises(EvidenceError):
                path.write_text(existing[:-1] + parameterized.replace("false, true", replacement)
                                + "}", encoding="utf-8")
                discover(self.directory, {CLASS: 5})

    def test_parameterized_sources_fail_closed_on_duplicates_or_unsupported_forms(self):
        self.source(CLASS, 1)
        path = self.directory / "FixtureDbTest.java"
        existing = path.read_text(encoding="utf-8")
        unsupported = [
            '@ValueSource(strings = {"SAME", "SAME"})',
            '@ValueSource(strings = {})',
            '@ValueSource(strings = {UNRESOLVED})',
            '@ValueSource(strings = {"bad\\q"})',
            '@MethodSource("cases")',
            '@ValueSource(ints = {1, 2})',
            '@ValueSource(strings = {"one",})',
        ]
        for source in unsupported:
            with self.subTest(source=source), self.assertRaises(EvidenceError):
                path.write_text(existing[:-1] + "    @ParameterizedTest\n    " + source +
                                "\n    void check(String value) {}\n}", encoding="utf-8")
                discover(self.directory, {CLASS: 1})

    def test_missing_or_removed_required_source_fails(self):
        self.source(CLASS, 1)
        for expected in ({CLASS: 2}, {CLASS: 1, OTHER: 1}):
            with self.subTest(expected=expected), self.assertRaises(EvidenceError):
                discover(self.directory, expected)

    def test_nested_reports_count_without_requiring_nonexistent_outer_report(self):
        first, second = CLASS + "$First", CLASS + "$Second"
        aliases = {CLASS: {CLASS: CLASS, first: first, second: second}}
        self.xml(first, report(first, 1))
        self.xml(second, report(second, 2))
        self.assertEqual(verify(self.directory, {CLASS: 3}, aliases), 3)

    def test_missing_class_zero_or_short_count_fails(self):
        self.xml(CLASS, report(CLASS, 1))
        for selected in ({CLASS: 2}, {CLASS: 1, OTHER: 1}):
            with self.subTest(selected=selected), self.assertRaises(EvidenceError):
                verify(self.directory, selected)
        self.xml(CLASS, report(CLASS, 0))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 1})

    def test_declared_skips_failures_or_missing_cases_fail(self):
        for body in (report(CLASS, skipped=1), report(CLASS, failures=1),
                     report(CLASS, errors=1), report(CLASS, tests=2, body=""),
                     report(CLASS, body=f'<testcase classname="{CLASS}" name="case0"><skipped/></testcase>')):
            with self.subTest(body=body):
                self.xml(CLASS, body)
                with self.assertRaises(EvidenceError):
                    verify(self.directory, {CLASS: 1})

    def test_duplicate_or_unselected_reports_fail(self):
        self.xml(CLASS, report(CLASS))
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
                self.xml(CLASS, report(CLASS, tests=count, body=content))
                with self.assertRaises(EvidenceError):
                    verify(self.directory, {CLASS: count})
        nested_case = f'<testcase classname="{NESTED}" name="same"/>'
        self.xml(CLASS, report(CLASS, body=nested_case))
        self.xml(NESTED, report(NESTED, body=nested_case))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 2}, {CLASS: {CLASS: CLASS, NESTED: NESTED}})

    def test_case_cannot_be_attributed_to_wrong_class(self):
        self.xml(CLASS, report(CLASS, body=f'<testcase classname="{OTHER}" name="case0"/>'))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 1, OTHER: 1})

    def test_exact_source_display_names_map_to_declared_classes_only(self):
        text = """package com.nexora;
@DisplayName("outer phrased")
class FixtureDbTest {
    @DisplayName("method phrased")
    @Test void root() {}
    @Nested
    @DisplayName("nested phrased")
    class Nested {
        @Test void child() {}
    }
    @DisplayName("unrelated helper")
    class Helper {}
}
"""
        aliases = declared_aliases(text, CLASS)
        self.assertEqual(aliases, {CLASS: CLASS, "outer phrased": CLASS,
                                  NESTED: NESTED, CLASS + ".Nested": NESTED,
                                  "nested phrased": NESTED})
        body = ('<testcase classname="outer phrased" name="root"/>'
                '<testcase classname="nested phrased" name="child"/>')
        self.xml(CLASS, report(CLASS, 2, body=body))
        self.assertEqual(verify(self.directory, {CLASS: 2}, {CLASS: aliases}), 2)
        for label in ("method phrased", "unrelated helper", "unknown", CLASS + "$Unknown"):
            self.xml(CLASS, report(CLASS, classname=label))
            with self.subTest(label=label), self.assertRaises(EvidenceError):
                verify(self.directory, {CLASS: 1}, {CLASS: aliases})

    def test_displayed_nested_suite_must_match_exact_filename(self):
        aliases = {CLASS: CLASS, NESTED: NESTED, CLASS + ".Nested": NESTED,
                   "nested phrased": NESTED}
        self.xml(NESTED, report("nested phrased", classname="nested phrased"))
        self.assertEqual(verify(self.directory, {CLASS: 1}, {CLASS: aliases}), 1)
        self.xml(NESTED, report(CLASS, classname="nested phrased"))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 1}, {CLASS: aliases})

    def test_binary_and_dotted_suite_files_cannot_repeat_one_nested_class(self):
        dotted = CLASS + ".Nested"
        aliases = {CLASS: CLASS, NESTED: NESTED, dotted: NESTED}
        self.xml(NESTED, report(NESTED))
        self.xml(dotted, report(dotted, body=f'<testcase classname="{dotted}" name="otherCase"/>'))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 2}, {CLASS: aliases})

    def test_alias_and_binary_classname_cannot_duplicate_one_test(self):
        aliases = {CLASS: CLASS, "outer phrased": CLASS}
        body = (f'<testcase classname="{CLASS}" name="same"/>'
                '<testcase classname="outer phrased" name="same"/>')
        self.xml(CLASS, report(CLASS, 2, body=body))
        with self.assertRaises(EvidenceError):
            verify(self.directory, {CLASS: 2}, {CLASS: aliases})

    def test_ambiguous_class_display_names_fail(self):
        text = """@DisplayName("same")
class FixtureDbTest {
    @Nested
    @DisplayName("same")
    class Nested {}
}
"""
        with self.assertRaises(EvidenceError):
            declared_aliases(text, CLASS)


if __name__ == "__main__":
    unittest.main()
