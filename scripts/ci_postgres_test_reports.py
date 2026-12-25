#!/usr/bin/env python3
"""Select the opt-in disposable-PostgreSQL tests and reject missing or skipped Surefire evidence."""

import argparse
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

# Current minimum source-declared cases by class, including nested cases. Deleting a class or tests is
# not a green run. Discover additional opt-in classes/cases from source without editing this list.
REQUIRED = {
    "com.nexora.admin.domain.StaffAccountServiceDbTest": 7,
    "com.nexora.analytics.domain.AnalyticsSaltRotationDbTest": 11,
    "com.nexora.analytics.domain.FeedCompositionAndVideoMetricsDbTest": 2,
    "com.nexora.auth.infrastructure.OtpAttemptBudgetDbTest": 5,
    "com.nexora.communities.domain.CommunityReaderPageDbTest": 2,
    "com.nexora.events.domain.EventCursorPrivacyDbTest": 2,
    "com.nexora.feed.domain.FeedConversationOutcomeDbTest": 3,
    "com.nexora.messaging.domain.ConversationProjectionPrivacyDbTest": 2,
    "com.nexora.moderation.infrastructure.AppealLifecycleDbTest": 1,
    "com.nexora.moderation.infrastructure.ConfirmationReversalRaceDbTest": 1,
    "com.nexora.moderation.infrastructure.ModerationQueueOrderDbTest": 2,
    "com.nexora.moderation.infrastructure.ModifiedAppealCorrectionDbTest": 1,
    "com.nexora.notifications.domain.NotificationPreferenceDeliveryDbTest": 1,
    "com.nexora.notifications.infrastructure.NotificationCursorDbTest": 1,
    "com.nexora.notifications.infrastructure.NotificationGroupOrphanDbTest": 1,
    "com.nexora.notifications.infrastructure.NotificationUnreadBadgeDbTest": 2,
    "com.nexora.posts.infrastructure.DuplicateClusterStoreDbTest": 3,
    "com.nexora.reactions.domain.CommentReactionVisibilityDbTest": 2,
    "com.nexora.security.domain.AuditArchiveDbTest": 10,
    "com.nexora.socialgraph.infrastructure.SocialGraphCountersDbTest": 8,
    "com.nexora.testing.MigrateOnlyTaskDbTest": 2,
    "com.nexora.users.infrastructure.DataRequestDeletionLockDbTest": 2,
    "com.nexora.users.infrastructure.OnboardingStateDbTest": 3,
}
CONDITIONAL = re.compile(
    r'^\s*@EnabledIfEnvironmentVariable\s*\(\s*named\s*=\s*'
    r'(?:(?:com\.nexora\.testing\.)?ThrowawayPostgres\.URL_ENV|"NEXORA_TEST_PG_URL")\s*,',
    re.MULTILINE,
)
PACKAGE = re.compile(r'^package\s+([a-zA-Z_][\w.]*)\s*;', re.MULTILINE)
TEST_METHOD = re.compile(r'^\s*@(Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b',
                         re.MULTILINE)
MAX_XML_BYTES = 20 * 1024 * 1024


class EvidenceError(ValueError):
    """Fixed failure labels, without test output or credentials."""


def require(condition, message):
    if not condition:
        raise EvidenceError(message)


def discover(source, required=REQUIRED):
    selected = {}
    for path in source.rglob("*.java"):
        text = path.read_text(encoding="utf-8")
        if not CONDITIONAL.search(text):
            continue
        package = PACKAGE.search(text)
        require(package is not None, "opt-in PostgreSQL test has no package")
        name = package[1] + "." + path.stem
        count = len(TEST_METHOD.findall(text))
        require(count > 0 and name not in selected, "duplicate or empty opt-in PostgreSQL test")
        selected[name] = count
    require(bool(selected), "no opt-in PostgreSQL classes found")
    require(required.keys() <= selected.keys(), "required PostgreSQL test class is absent")
    for name, minimum in required.items():
        require(selected[name] >= minimum, "required PostgreSQL source test count decreased")
    return selected


def owner(suite_name, selected):
    # Surefire uses binary nested names ($); accept dotted nested names as well.
    matches = [name for name in selected
               if suite_name == name or suite_name.startswith(name + "$")
               or suite_name.startswith(name + ".")]
    require(len(matches) == 1, "unexpected PostgreSQL test suite or case")
    return matches[0]


def count_attribute(suite, name):
    value = suite.get(name)
    require(value is not None and bool(re.fullmatch(r"[0-9]+", value)),
            "missing or malformed Surefire count")
    return int(value)


def verify(reports, selected):
    actual = dict.fromkeys(selected, 0)
    seen = set()
    case_ids = set()
    for path in sorted(reports.glob("TEST-*.xml")):
        require(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_XML_BYTES,
                "missing, unsafe or oversized Surefire report")
        suite = ET.parse(path).getroot()
        name = suite.get("name", "")
        require(suite.tag == "testsuite" and name and name not in seen,
                "duplicate or invalid Surefire suite")
        seen.add(name)
        selected_class = owner(name, selected)
        count = count_attribute(suite, "tests")
        require(all(count_attribute(suite, kind) == 0 for kind in ("skipped", "failures", "errors")),
                "PostgreSQL test was skipped or failed")
        cases = suite.findall("testcase")
        require(len(cases) == count, "Surefire report does not account for every test case")
        for case in cases:
            classname, case_name = case.get("classname", ""), case.get("name", "")
            identity = (classname, case_name)
            require(bool(case_name.strip()) and identity not in case_ids,
                    "duplicate or unnamed PostgreSQL testcase")
            case_ids.add(identity)
            require(owner(classname, selected) == selected_class
                    and all(case.find(kind) is None for kind in ("skipped", "failure", "error")),
                    "unexpected or nonpassing PostgreSQL testcase")
        actual[selected_class] += count
    require(all(actual[name] >= minimum for name, minimum in selected.items()),
            "required PostgreSQL cases did not all run")
    return sum(actual.values())


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("select", "verify"))
    args = parser.parse_args(argv)
    backend = Path(__file__).resolve().parents[1] / "backend" / "api"
    try:
        selected = discover(backend / "src" / "test" / "java")
        if args.action == "select":
            print(",".join(sorted(selected)))
        else:
            cases = verify(backend / "target" / "surefire-reports", selected)
            print(f"Disposable PostgreSQL: {len(selected)} classes, {cases} passing cases, no skips.")
    except EvidenceError as error:
        print(f"PostgreSQL evidence blocked: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, ET.ParseError):
        print("PostgreSQL evidence blocked: unreadable or malformed source/report", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
