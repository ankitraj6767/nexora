#!/usr/bin/env python3
"""Select the opt-in disposable-PostgreSQL tests and reject missing or skipped Surefire evidence."""

import argparse
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

# Current minimum source-declared cases by class, including nested cases. Deleting a class or tests is
# not a green run. Discover additional opt-in classes/cases from source without editing this list.
REQUIRED = {
    "com.nexora.admin.domain.AccountStateReceiptDbTest": 3,
    "com.nexora.admin.domain.AnnouncementConcurrencyDbTest": 3,
    "com.nexora.admin.domain.ApprovalCreationConcurrencyDbTest": 4,
    "com.nexora.admin.domain.DeadLetterResolutionConcurrencyDbTest": 5,
    "com.nexora.admin.domain.StaffAccountServiceDbTest": 7,
    "com.nexora.admin.infrastructure.AdminAccountExportDbTest": 1,
    "com.nexora.analytics.domain.AnalyticsSaltRotationDbTest": 11,
    "com.nexora.analytics.domain.FeedCompositionAndVideoMetricsDbTest": 2,
    "com.nexora.analytics.infrastructure.AnalyticsAccountExportDbTest": 1,
    "com.nexora.auth.domain.MfaProofLifecycleDbTest": 7,
    "com.nexora.auth.domain.OAuthConnectedReceiptDbTest": 3,
    "com.nexora.auth.infrastructure.OtpAttemptBudgetDbTest": 5,
    "com.nexora.auth.infrastructure.RecoveryProofLifecycleDbTest": 5,
    "com.nexora.auth.infrastructure.SessionStepUpReceiptDbTest": 1,
    "com.nexora.comments.domain.CommentErasureOrphanDbTest": 2,
    "com.nexora.comments.domain.CommentErasurePostCounterDbTest": 6,
    "com.nexora.comments.domain.CommentGifDbTest": 4,
    "com.nexora.comments.domain.CommentReplyCounterDbTest": 4,
    "com.nexora.comments.domain.CommentReceiptTimestampDbTest": 4,
    "com.nexora.comments.domain.CommentControlsSparseDbTest": 6,
    "com.nexora.comments.domain.HiddenCommentReceiptDbTest": 1,
    "com.nexora.communities.domain.CommunityAdmissionAuthorityDbTest": 8,
    "com.nexora.communities.domain.CommunityAnnouncementWriteDbTest": 5,
    "com.nexora.communities.domain.CommunityCreateCapDbTest": 5,
    "com.nexora.communities.domain.CommunityMinePageDbTest": 4,
    "com.nexora.communities.domain.CommunityOwnerEligibilityDbTest": 6,
    "com.nexora.communities.domain.CommunityOwnershipTransferDbTest": 9,
    "com.nexora.communities.domain.CommunityQuarantineGrowthDbTest": 2,
    "com.nexora.communities.domain.CommunityQuarantineProvenanceDbTest": 5,
    "com.nexora.communities.domain.CommunityQuarantineReadGateDbTest": 3,
    "com.nexora.communities.domain.CommunityReaderPageDbTest": 2,
    "com.nexora.communities.domain.CommunityRuleNumberDbTest": 4,
    "com.nexora.communities.domain.InviteDecisionDbTest": 1,
    "com.nexora.communities.domain.InviteInboxVisibilityDbTest": 1,
    "com.nexora.communities.domain.JoinRequestDecisionDbTest": 1,
    "com.nexora.communities.infrastructure.CommunitiesAccountExportDbTest": 1,
    "com.nexora.events.domain.EventAttendanceErasureDbTest": 6,
    "com.nexora.events.domain.EventCohostWriteDbTest": 5,
    "com.nexora.events.domain.EventCursorPrivacyDbTest": 3,
    "com.nexora.events.domain.EventDateDiscoveryDbTest": 2,
    "com.nexora.events.domain.EventCompletionWorkerDbTest": 4,
    "com.nexora.events.domain.EventManagerWriteDbTest": 6,
    "com.nexora.events.domain.EventProjectionDbTest": 6,
    "com.nexora.events.domain.EventReminderWorkerDbTest": 5,
    "com.nexora.events.domain.EventRsvpWriteDbTest": 7,
    "com.nexora.events.domain.EventTimeDbTest": 13,
    "com.nexora.events.domain.OwnEventPageDbTest": 4,
    "com.nexora.events.infrastructure.EventsAccountExportDbTest": 1,
    "com.nexora.featureflags.domain.RuntimeConfigCasDbTest": 4,
    "com.nexora.feed.domain.ChronologicalFeedPageDbTest": 11,
    "com.nexora.feed.domain.CommunityFeedPageDbTest": 10,
    "com.nexora.feed.domain.FeedConversationOutcomeDbTest": 3,
    "com.nexora.feed.domain.FeedNegativeSignalDbTest": 6,
    "com.nexora.feed.domain.RankedHomeContinuationDbTest": 17,
    "com.nexora.feed.domain.RankedHomeSnapshotDbTest": 3,
    "com.nexora.identity.domain.AccountPreferenceSparseDbTest": 10,
    "com.nexora.identity.domain.EmailVerificationStateDbTest": 4,
    "com.nexora.media.domain.HlsCodecMetadataDbTest": 2,
    "com.nexora.media.domain.MediaAttachmentLifecycleDbTest": 1,
    "com.nexora.media.domain.ReadyCommentGifDbTest": 2,
    "com.nexora.messaging.domain.ConversationInboxPageDbTest": 1,
    "com.nexora.messaging.domain.ConversationParticipantCapDbTest": 2,
    "com.nexora.messaging.domain.ConversationPreviewCollapseDbTest": 4,
    "com.nexora.messaging.domain.ConversationSearchDbTest": 6,
    "com.nexora.messaging.domain.ConversationMuteReceiptDbTest": 1,
    "com.nexora.messaging.domain.ConversationSettingsSparseDbTest": 5,
    "com.nexora.messaging.domain.ConversationProjectionPrivacyDbTest": 2,
    "com.nexora.messaging.domain.ConversationSendReceiptDbTest": 1,
    "com.nexora.messaging.domain.MessageSendTimestampDbTest": 4,
    "com.nexora.messaging.domain.GroupLifecycleReceiptDbTest": 1,
    "com.nexora.messaging.domain.MessageHistoryPageDbTest": 1,
    "com.nexora.messaging.domain.MessageMediaPageDbTest": 1,
    "com.nexora.messaging.domain.MessageRequestDecisionDbTest": 1,
    "com.nexora.messaging.domain.ReceiptBlockPrivacyDbTest": 10,
    "com.nexora.messaging.domain.ReceiptMembershipPrivacyDbTest": 9,
    "com.nexora.messaging.domain.ReceiptRealtimePrivacyDbTest": 9,
    "com.nexora.messaging.infrastructure.MessagingAccountExportDbTest": 1,
    "com.nexora.meta.KeyedMessageReplayCapabilityDbTest": 2,
    "com.nexora.moderation.infrastructure.AppealLifecycleDbTest": 2,
    "com.nexora.moderation.infrastructure.CaseClaimTransitionRaceDbTest": 1,
    "com.nexora.moderation.infrastructure.CommunityQuarantineDecisionDbTest": 8,
    "com.nexora.moderation.infrastructure.CommunityReportDbTest": 6,
    "com.nexora.moderation.infrastructure.ConfirmationReversalRaceDbTest": 1,
    "com.nexora.moderation.infrastructure.ConfirmationScopeDbTest": 5,
    "com.nexora.moderation.infrastructure.ModerationQueueOrderDbTest": 2,
    "com.nexora.moderation.infrastructure.ModifiedAppealCorrectionDbTest": 1,
    "com.nexora.moderation.infrastructure.ReviewerConflictDbTest": 1,
    "com.nexora.moderation.infrastructure.ShortVideoReportDbTest": 3,
    "com.nexora.moderation.infrastructure.TargetCaseCreationRaceDbTest": 1,
    "com.nexora.moderation.infrastructure.UnsupportedContainerEnforcementDbTest": 3,
    "com.nexora.moderation.infrastructure.WellbeingOptOutDbTest": 4,
    "com.nexora.notifications.domain.DeviceOwnershipLifecycleDbTest": 1,
    "com.nexora.notifications.domain.NotificationGroupDistinctDbTest": 16,
    "com.nexora.notifications.domain.NotificationPreferenceDeliveryDbTest": 1,
    "com.nexora.notifications.domain.NotificationVisibleBoundaryDbTest": 7,
    "com.nexora.notifications.infrastructure.NotificationCursorDbTest": 1,
    "com.nexora.notifications.infrastructure.NotificationGroupOrphanDbTest": 1,
    "com.nexora.notifications.infrastructure.NotificationUnreadBadgeDbTest": 2,
    "com.nexora.pages.domain.OwnPageListsDbTest": 12,
    "com.nexora.pages.domain.PageCreateCapDbTest": 5,
    "com.nexora.pages.domain.PageEffectiveCtaDbTest": 6,
    "com.nexora.pages.domain.PageFollowerErasureDbTest": 4,
    "com.nexora.pages.domain.PageFollowerReceiptDbTest": 5,
    "com.nexora.pages.domain.PageFollowerProjectionDbTest": 5,
    "com.nexora.pages.domain.PageFollowerReconcileDbTest": 3,
    "com.nexora.pages.domain.PageOwnerEligibilityDbTest": 7,
    "com.nexora.pages.domain.PageOwnershipRoleDbTest": 5,
    "com.nexora.pages.domain.PageVerificationConcurrencyDbTest": 1,
    "com.nexora.posts.domain.BookmarkCollectionWorkflowDbTest": 13,
    "com.nexora.posts.domain.BookmarkPreserveDbTest": 2,
    "com.nexora.posts.domain.CommunityHeldDecisionDbTest": 1,
    "com.nexora.posts.domain.CommunityPinArchiveDbTest": 5,
    "com.nexora.posts.domain.CommunityPinConcurrencyDbTest": 4,
    "com.nexora.posts.domain.CommunityPostQuarantineDbTest": 2,
    "com.nexora.posts.domain.CommunityPostRemovalDbTest": 2,
    "com.nexora.posts.domain.EventDiscussionCursorDbTest": 4,
    "com.nexora.posts.domain.EventDiscussionRemovalDbTest": 5,
    "com.nexora.posts.domain.MultilingualHashtagDbTest": 2,
    "com.nexora.posts.domain.HashtagFollowCapDbTest": 5,
    "com.nexora.posts.domain.OrdinaryPostWriteDbTest": 2,
    "com.nexora.posts.domain.PageTimelineCursorDbTest": 4,
    "com.nexora.posts.domain.CommunityTimelineCursorDbTest": 7,
    "com.nexora.posts.domain.AuthorTimelineCursorDbTest": 9,
    "com.nexora.posts.domain.PlainRepostLifecycleDbTest": 6,
    "com.nexora.posts.domain.PollCreationPrecisionDbTest": 3,
    "com.nexora.posts.domain.PollLifecycleDbTest": 8,
    "com.nexora.posts.domain.PostReceiptPrecisionDbTest": 9,
    "com.nexora.posts.domain.StandaloneAudienceDbTest": 7,
    "com.nexora.posts.domain.RepostOwnerDeleteDbTest": 4,
    "com.nexora.posts.domain.ScheduledCaptionReceiptDbTest": 1,
    "com.nexora.posts.domain.ScheduledTimingDbTest": 6,
    "com.nexora.posts.domain.TextPostCreateOnceDbTest": 3,
    "com.nexora.posts.infrastructure.DuplicateClusterStoreDbTest": 3,
    "com.nexora.privacy.domain.PrivacySettingsWriteDbTest": 2,
    "com.nexora.profiles.domain.InterestReplacementDbTest": 2,
    "com.nexora.profiles.domain.ProfileSparseEditDbTest": 5,
    "com.nexora.reactions.domain.CommentReactionVisibilityDbTest": 2,
    "com.nexora.reactions.domain.ReactionPutConsistencyDbTest": 6,
    "com.nexora.reactions.domain.ReactionStateSnapshotDbTest": 3,
    "com.nexora.recommendations.domain.RecommendationFeedbackDbTest": 5,
    "com.nexora.recommendations.domain.RecommendationPendingFollowDbTest": 2,
    "com.nexora.security.domain.AuditArchiveDbTest": 12,
    "com.nexora.security.domain.LinkReputationConcurrencyDbTest": 3,
    "com.nexora.security.domain.SecurityTriageConcurrencyDbTest": 3,
    "com.nexora.security.domain.TrustOverrideConcurrencyDbTest": 5,
    "com.nexora.shortvideo.domain.ShortVideoCreatorConsistencyDbTest": 7,
    "com.nexora.shortvideo.domain.ShortVideoDiscoveryAudienceDbTest": 6,
    "com.nexora.shortvideo.domain.ShortVideoWatchJourneyDbTest": 11,
    "com.nexora.search.domain.PeopleSearchContinuationDbTest": 11,
    "com.nexora.socialgraph.domain.MutedKeywordWriteDbTest": 2,
    "com.nexora.socialgraph.domain.OutgoingFollowReceiptDbTest": 1,
    "com.nexora.socialgraph.domain.IncomingFriendRequestPageDbTest": 6,
    "com.nexora.socialgraph.domain.OutgoingFriendRequestPageDbTest": 7,
    "com.nexora.socialgraph.domain.PendingFollowRequestPageDbTest": 7,
    "com.nexora.socialgraph.domain.OutgoingFriendRequestReceiptDbTest": 1,
    "com.nexora.socialgraph.domain.OwnBlockedPageDbTest": 2,
    "com.nexora.socialgraph.infrastructure.GraphAccountExportDbTest": 1,
    "com.nexora.socialgraph.infrastructure.SocialGraphCountersDbTest": 8,
    "com.nexora.stories.domain.StoryExpiryConsistencyDbTest": 10,
    "com.nexora.stories.domain.StoryHighlightConcurrencyDbTest": 12,
    "com.nexora.stories.domain.StoryReceiptTimestampDbTest": 5,
    "com.nexora.stories.domain.StoryInteractionConsistencyDbTest": 9,
    "com.nexora.stories.domain.StoryPollSnapshotDbTest": 4,
    "com.nexora.stories.domain.StoryViewerContinuationDbTest": 8,
    "com.nexora.testing.MigrateOnlyTaskDbTest": 2,
    "com.nexora.users.domain.AccountPreferencesAtomicDbTest": 4,
    "com.nexora.users.domain.DataExportClaimDbTest": 3,
    "com.nexora.users.domain.ExportRequestReceiptDbTest": 2,
    "com.nexora.users.domain.NotificationPreferenceWriteDbTest": 2,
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
# Expand only the explicitly supported, literal JUnit @ValueSource string/boolean lists.
# Unsupported sources fail closed rather than silently counting a parameterized
# method as one execution and accepting incomplete Surefire evidence.
PARAMETERIZED_STRING_SOURCE = re.compile(
    r'[ \t]*\r?\n[ \t]*@ValueSource\(\s*strings\s*=\s*'
    r'\{\s*(?P<values>"(?:\\.|[^"\\\r\n])*"(?:\s*,\s*'
    r'"(?:\\.|[^"\\\r\n])*")*)\s*\}\s*\)[ \t]*$',
    re.MULTILINE,
)
PARAMETERIZED_BOOLEAN_SOURCE = re.compile(
    r'[ \t]*\r?\n[ \t]*@ValueSource\(\s*booleans\s*=\s*'
    r'\{\s*(?P<values>(?:true|false)(?:\s*,\s*(?:true|false))*)\s*\}\s*\)[ \t]*$',
    re.MULTILINE,
)
# JUnit 6 retains the Java name for the XML suite but may phrase each
# testcase classname via @DisplayName. Accept only annotations on exact test
# class declarations, never arbitrary display text or method-level labels.
CLASS = re.compile(
    r'^(?P<annotations>(?:[ \t]*@[A-Za-z_][\w.]*[ \t]*(?:\([^\n]*\))?[ \t]*\n)*)'
    r'(?P<indent>[ \t]*)(?:(?:public|protected|private|static|final|abstract)\s+)*'
    r'class\s+(?P<simple>[A-Za-z_]\w*)\b',
    re.MULTILINE,
)
DISPLAY = re.compile(
    r'^[ \t]*@(?:org\.junit\.jupiter\.api\.)?DisplayName\(\s*("(?:\\.|[^"\\])*")\s*\)[ \t]*$',
    re.MULTILINE,
)
NESTED = re.compile(r'^[ \t]*@(?:org\.junit\.jupiter\.api\.)?Nested[ \t]*$', re.MULTILINE)
MAX_XML_BYTES = 20 * 1024 * 1024


class EvidenceError(ValueError):
    """Fixed failure labels, without test output or credentials."""


def require(condition, message):
    if not condition:
        raise EvidenceError(message)


def declared_aliases(text, outer):
    aliases = {}
    found_outer = False
    nested_indent = None

    def add(label, canonical):
        require(bool(label.strip()) and aliases.get(label, canonical) == canonical,
                "ambiguous PostgreSQL test class display name")
        aliases[label] = canonical

    for match in CLASS.finditer(text):
        annotations = match["annotations"]
        simple = match["simple"]
        indent = len(match["indent"].expandtabs(4))
        if simple == outer.rsplit(".", 1)[-1]:
            require(not found_outer and not NESTED.search(annotations),
                    "ambiguous outer PostgreSQL test class")
            found_outer = True
            outer_indent = indent
            canonical = outer
        elif NESTED.search(annotations):
            # Current opt-in suites use only direct @Nested classes. Reject an
            # ambiguous deeper hierarchy rather than inventing its binary name.
            require(found_outer and indent > outer_indent,
                    "unexpected nested PostgreSQL test class")
            if nested_indent is None:
                nested_indent = indent
            require(indent == nested_indent, "unsupported nested PostgreSQL test hierarchy")
            canonical = outer + "$" + simple
        else:
            continue
        add(canonical, canonical)
        if canonical != outer:
            add(canonical.replace("$", "."), canonical)
        displays = DISPLAY.findall(annotations)
        require(len(displays) <= 1, "ambiguous PostgreSQL test class display name")
        if displays:
            add(json.loads(displays[0]), canonical)
        elif "@DisplayName" in annotations or "org.junit.jupiter.api.DisplayName" in annotations:
            raise EvidenceError("unsupported PostgreSQL test class display name")
    require(found_outer, "missing outer PostgreSQL test class declaration")
    return aliases


def declared_case_count(text):
    count = 0
    for method in TEST_METHOD.finditer(text):
        if method[1] != "ParameterizedTest":
            count += 1
            continue
        source = PARAMETERIZED_STRING_SOURCE.match(text, method.end())
        expected_type = str
        if source is None:
            source = PARAMETERIZED_BOOLEAN_SOURCE.match(text, method.end())
            expected_type = bool
        require(source is not None, "unsupported PostgreSQL parameterized test source")
        try:
            values = json.loads("[" + source["values"] + "]")
        except ValueError as error:
            raise EvidenceError("malformed PostgreSQL parameterized test source") from error
        require(bool(values) and all(type(value) is expected_type for value in values)
                and len(values) == len(set(values)),
                "duplicate or empty PostgreSQL parameterized test source")
        count += len(values)
    return count


def discover(source, required=REQUIRED, class_labels=None):
    selected = {}
    for path in source.rglob("*.java"):
        text = path.read_text(encoding="utf-8")
        if not CONDITIONAL.search(text):
            continue
        package = PACKAGE.search(text)
        require(package is not None, "opt-in PostgreSQL test has no package")
        name = package[1] + "." + path.stem
        count = declared_case_count(text)
        require(count > 0 and name not in selected, "duplicate or empty opt-in PostgreSQL test")
        selected[name] = count
        if class_labels is not None:
            class_labels[name] = declared_aliases(text, name)
    require(bool(selected), "no opt-in PostgreSQL classes found")
    require(required.keys() <= selected.keys(), "required PostgreSQL test class is absent")
    for name, minimum in required.items():
        require(selected[name] >= minimum, "required PostgreSQL source test count decreased")
    return selected


def report_owner(file_label, labels):
    # A display name is not a filename identity. The outer/nested binary
    # class name (or its exact dotted equivalent) must match the actual XML file.
    matches = []
    for outer, aliases in labels.items():
        canonical = aliases.get(file_label)
        if canonical is not None and file_label in (canonical, canonical.replace("$", ".")):
            matches.append((outer, canonical))
    require(len(matches) == 1, "unexpected PostgreSQL test report filename")
    return matches[0]


def count_attribute(suite, name):
    value = suite.get(name)
    require(value is not None and bool(re.fullmatch(r"[0-9]+", value)),
            "missing or malformed Surefire count")
    return int(value)


def verify(reports, selected, class_labels=None):
    labels = class_labels if class_labels is not None else {name: {name: name} for name in selected}
    require(labels.keys() == selected.keys(), "missing PostgreSQL test class identity")
    actual = dict.fromkeys(selected, 0)
    seen = set()
    case_ids = set()
    for path in sorted(reports.glob("TEST-*.xml")):
        require(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_XML_BYTES,
                "missing, unsafe or oversized Surefire report")
        suite = ET.parse(path).getroot()
        name = suite.get("name", "")
        selected_class, suite_class = report_owner(path.name[len("TEST-"):-len(".xml")], labels)
        aliases = labels[selected_class]
        require(suite.tag == "testsuite" and aliases.get(name) == suite_class and suite_class not in seen,
                "duplicate or invalid Surefire suite")
        seen.add(suite_class)
        count = count_attribute(suite, "tests")
        require(all(count_attribute(suite, kind) == 0 for kind in ("skipped", "failures", "errors")),
                "PostgreSQL test was skipped or failed")
        cases = suite.findall("testcase")
        require(len(cases) == count, "Surefire report does not account for every test case")
        for case in cases:
            classname, case_name = case.get("classname", ""), case.get("name", "")
            case_class = aliases.get(classname)
            require(case_class is not None and (suite_class == selected_class or case_class == suite_class)
                    and all(case.find(kind) is None for kind in ("skipped", "failure", "error")),
                    "unexpected or nonpassing PostgreSQL testcase")
            identity = (case_class, case_name)
            require(bool(case_name.strip()) and identity not in case_ids,
                    "duplicate or unnamed PostgreSQL testcase")
            case_ids.add(identity)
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
        labels = {}
        selected = discover(backend / "src" / "test" / "java", class_labels=labels)
        if args.action == "select":
            print(",".join(sorted(selected)))
        else:
            cases = verify(backend / "target" / "surefire-reports", selected, labels)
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
