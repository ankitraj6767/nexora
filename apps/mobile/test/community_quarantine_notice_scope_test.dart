import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/features/communities/community_quarantine_notice.dart';
import 'package:nexora_mobile/src/features/settings/standing_screen.dart';
import 'package:nexora_mobile/src/models/community.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'community_shell_report_receipt_test.dart'
    show id, path, shell, fixture, switchOwner;
import 'standing_receipt_scope_test.dart' as standing;
import 'support/harness.dart';

const explanation = 'Synthetic own owner explanation';
const remediation = 'Synthetic own owner remediation';
const internal = 'Synthetic internal reviewer only';
const reporter = 'Synthetic hidden reporter';
final noticeKey = find.byKey(const Key('community-quarantine-public-notice'));
final unavailableKey = find.byKey(
  const Key('community-quarantine-unavailable'),
);
Map<String, Object?> notice({String code = 'SPAM', DateTime? expires}) => {
  'reasonCode': code,
  'expiresAt': (expires ?? DateTime.now().toUtc().add(const Duration(days: 1)))
      .toIso8601String(),
  'internalRationale': internal,
  'reporterName': reporter,
};
Map<String, Object?> current({
  String? role = 'MEMBER',
  bool readable = true,
  bool banned = false,
  Object? details,
}) => {
  ...shell(role: role, canRead: readable, banned: banned),
  'quarantined': true,
  'quarantineNotice': details,
};
Map<String, Object?> ownNotice({
  String action = 'COMMUNITY_QUARANTINE',
  Object? community = id,
  Object? reason = explanation,
  Object? remedy = remediation,
}) => {
  'enforcementId': standing.enforcement,
  'action': action,
  'reason': 'Synthetic own standing reason',
  'policyRule': 'SYNTHETIC',
  'appealable': false,
  'createdAt': '2026-12-01T00:00:00Z',
  'expiresAt': null,
  'communityId': community,
  'ownerExplanation': reason,
  'ownerRemediation': remedy,
  'internalRationale': internal,
  'reporterName': reporter,
};
Map<String, Object?> ownStanding([Map<String, Object?>? data]) => {
  'inGoodStanding': false,
  'activeStrikes': 1,
  'activeStrikeWeight': 1,
  'restrictions': <Object>[],
  'notices': [data ?? ownNotice()],
};

void main() {
  test(
    'closed public notice parser 32 reasons only, strict scope and UTC timestamp; legacy and outsider safe',
    () async {
      final l = await english();
      expect(CommunityQuarantineNotice.reasonCodes.length, 32);
      for (final code in CommunityQuarantineNotice.reasonCodes) {
        final c = Community.fromJson(current(details: notice(code: code)));
        expect(c.quarantineNotice?.reasonCode, code);
        expect(
          communityQuarantineReasonLabel(l, code),
          isNot(l.communityQuarantineNoticeUnavailable),
        );
        expect(c.quarantineNoticeUnavailable, isFalse);
      }
      for (final raw in [
        current(role: null, details: notice()),
        current(role: null, readable: false, banned: true, details: notice()),
        current(readable: false, details: notice()),
        {...current(details: notice()), 'quarantined': false},
        {...current(details: notice())}..remove('viewerBanned'),
      ]) {
        final c = Community.fromJson(raw);
        expect(c.quarantineNotice, isNull);
        expect(c.quarantineNoticeUnavailable, isFalse);
      }
      for (final bad in [
        notice(code: 'INTERNAL_UNKNOWN'),
        {'reasonCode': 'SPAM'},
        {'reasonCode': 'SPAM', 'expiresAt': '2027-02-31T00:00:00Z'},
        {'reasonCode': 'SPAM', 'expiresAt': '2027-01-01T00:00:00+05:30'},
        {'reasonCode': 'SPAM', 'expiresAt': '2027-01-01T00:00:00Z\n'},
      ]) {
        final c = Community.fromJson(current(details: bad));
        expect(c.quarantineNotice, isNull);
        expect(c.quarantineNoticeUnavailable, isTrue);
      }
      final legacy = Community.fromJson(current());
      expect(legacy.quarantineNotice, isNull);
      expect(legacy.quarantineNoticeUnavailable, isFalse);
    },
  );
  testWidgets(
    'active readable member sees only actual localized public reason and expiry, not internal fields',
    (t) async {
      final h = await fixture(current: current(details: notice()));
      final l = await english();
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(noticeKey, findsOneWidget);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsOneWidget,
      );
      expect(find.text(internal), findsNothing);
      expect(find.text(reporter), findsNothing);
      expect(find.text(l.communityDetailQuarantined), findsOneWidget);
      expect(h.backend.requests.where((r) => r.method != 'GET'), isEmpty);
    },
  );
  testWidgets(
    'public nonmember or banned viewer never sees member reason even if payload contains it',
    (t) async {
      final h = await fixture(current: current(role: null, details: notice()));
      final l = await english();
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(noticeKey, findsNothing);
      expect(unavailableKey, findsNothing);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsNothing,
      );
      h.backend.on(
        'GET',
        path,
        (_) => current(
          role: null,
          readable: false,
          banned: true,
          details: notice(),
        ),
      );
      await t.fling(find.byType(ListView).first, const Offset(0, 500), 1000);
      await t.pumpAndSettle();
      expect(noticeKey, findsNothing);
      expect(unavailableKey, findsNothing);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsNothing,
      );
    },
  );
  testWidgets(
    'malformed member notice unavailable, legacy generic quarantine remains without invented reason',
    (t) async {
      final h = await fixture(
        current: current(details: notice(code: 'PRIVATE_REVIEWER_REASON')),
      );
      final l = await english();
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(unavailableKey, findsOneWidget);
      expect(noticeKey, findsNothing);
      expect(find.text('PRIVATE_REVIEWER_REASON'), findsNothing);
      expect(find.text(l.communityDetailQuarantined), findsOneWidget);
      h.backend.on('GET', path, (_) => current());
      final button = find.descendant(
        of: unavailableKey,
        matching: find.text(l.actionRetry),
      );
      await t.tap(button);
      await t.pumpAndSettle();
      expect(unavailableKey, findsNothing);
      expect(noticeKey, findsNothing);
      expect(find.text(l.communityDetailQuarantined), findsOneWidget);
    },
  );
  testWidgets(
    'notice expiry retires reason locally without claiming restored access or auto probe',
    (t) async {
      final expiry = DateTime.now().toUtc().add(const Duration(seconds: 10));
      final h = await fixture(
        current: current(details: notice(expires: expiry)),
      );
      final l = await english();
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(noticeKey, findsOneWidget);
      await t.pump(const Duration(seconds: 11));
      await t.pumpAndSettle();
      expect(noticeKey, findsNothing);
      expect(unavailableKey, findsOneWidget);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsNothing,
      );
      expect(find.text(l.communityDetailQuarantined), findsOneWidget);
      expect(h.backend.calls('GET', path), hasLength(1));
    },
  );
  testWidgets(
    'old member notice and pending shell response retire across account before new scope',
    (t) async {
      final h = await fixture(current: current(details: notice()));
      final l = await english();
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(noticeKey, findsOneWidget);
      await switchOwner(h);
      await t.pumpAndSettle();
      expect(noticeKey, findsNothing);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsNothing,
      );
    },
  );
  testWidgets(
    'late previous member shell cannot display its quarantined notice',
    (t) async {
      final h = await fixture();
      final l = await english(), delayed = Completer<http.Response>();
      h.backend.on('GET', path, (_) => delayed.future);
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', path), hasLength(1));
      await switchOwner(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(current(details: notice())));
      await t.pumpAndSettle();
      expect(noticeKey, findsNothing);
      expect(
        find.textContaining(l.communityQuarantineReasonSpam),
        findsNothing,
      );
    },
  );
  test(
    'own COMMUNITY_QUARANTINE all-or-none guidance strict; legacy null and historical expiry preserved',
    () async {
      final actual = AccountStatus.fromJson(ownStanding()).notices.single;
      expect(actual.ownerQuarantineGuidance?.communityId, id);
      expect(actual.ownerQuarantineGuidance?.explanation, explanation);
      expect(actual.ownerQuarantineGuidance?.remediation, remediation);
      expect(actual.expiresAt, isNull);
      expect(actual.appealable, isFalse);
      final legacy = AccountStatus.fromJson(
        ownStanding(ownNotice(community: null, reason: null, remedy: null)),
      );
      expect(legacy.notices.single.ownerQuarantineGuidance, isNull);
      for (final bad in [
        ownNotice(community: null),
        ownNotice(reason: null),
        ownNotice(remedy: null),
        ownNotice(action: 'WARN'),
        ownNotice(community: 'bad-id'),
        ownNotice(reason: ' '),
        ownNotice(remedy: 'x' * 501),
        ownNotice(reason: 'x' * 1001),
        ownNotice(reason: ' bad '),
      ]) {
        expect(
          () => AccountStatus.fromJson(ownStanding(bad)),
          throwsFormatException,
        );
      }
    },
  );
  testWidgets(
    'only current own account status shows explanation and remediation, after owner change both retire',
    (t) async {
      final h = standing.fixture();
      final l = await english();
      h.backend.on('GET', standing.status, (_) => ownStanding());
      await h.boot();
      await pumpScreen(t, h, const StandingScreen());
      await t.pumpAndSettle();
      expect(find.text(l.standingQuarantineOwnerHeading), findsOneWidget);
      expect(find.text(explanation), findsOneWidget);
      expect(find.text(remediation), findsOneWidget);
      expect(find.text(internal), findsNothing);
      expect(find.text(reporter), findsNothing);
      expect(find.text(id), findsNothing);
      expect(find.text(l.appealAction), findsNothing);
      h.backend.on('GET', standing.status, (_) => standing.good());
      await standing.replacement(h);
      await t.pumpAndSettle();
      expect(find.text(explanation), findsNothing);
      expect(find.text(remediation), findsNothing);
      expect(h.backend.calls('POST', standing.appeals), isEmpty);
    },
  );
  testWidgets(
    'malformed own owner guidance unavailable and no fake standing/appeal mutation',
    (t) async {
      final h = standing.fixture();
      final l = await english();
      h.backend.on(
        'GET',
        standing.status,
        (_) => ownStanding(ownNotice(remedy: null)),
      );
      await h.boot();
      await pumpScreen(t, h, const StandingScreen());
      await t.pumpAndSettle();
      expect(find.text(l.stateErrorTitle), findsOneWidget);
      expect(find.text(l.standingGood), findsNothing);
      expect(find.text(explanation), findsNothing);
      expect(h.backend.calls('POST', standing.appeals), isEmpty);
    },
  );
  testWidgets(
    'late previous own account guidance never adopted into replacement account',
    (t) async {
      final h = standing.fixture();
      final delayed = Completer<http.Response>();
      h.backend.on('GET', standing.status, (_) => delayed.future);
      await h.boot();
      await pumpScreen(t, h, const StandingScreen());
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', standing.status), hasLength(1));
      await standing.replacement(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(ownStanding()));
      await t.pumpAndSettle();
      expect(find.text(explanation), findsNothing);
      expect(find.text(remediation), findsNothing);
      expect(h.backend.calls('POST', standing.appeals), isEmpty);
    },
  );
}
