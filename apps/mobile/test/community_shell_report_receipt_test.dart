import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/services/account_service.dart';
import 'support/harness.dart';

const id = '00000000-0000-4000-8000-000000000901',
    otherId = '00000000-0000-4000-8000-000000000902';
const path = '/api/v1/communities/$id',
    posts = '/api/v1/posts/community/$id',
    timeline = '$posts/page',
    report = '/api/v1/reports';
const receipt = {
  'reportId': '00000000-0000-4000-8000-000000000911',
  'caseId': '00000000-0000-4000-8000-000000000912',
  'severity': 4,
  'escalated': true,
  'contentLimited': false,
};
Map<String, Object?> shell({
  String target = id,
  String owner = 'u-other',
  String visibility = 'PUBLIC',
  String? role,
  bool canRead = true,
  bool banned = false,
  String name = 'Synthetic community',
}) => {
  'id': target,
  'slug': 'synthetic-community',
  'name': name,
  'description': 'Synthetic shell description',
  'ownerId': owner,
  'visibility': visibility,
  'viewerRole': role,
  'viewerBanned': banned,
  'viewerRequestPending': false,
  'approvalRequired': visibility != 'PUBLIC',
  'postApprovalRequired': false,
  'memberInviteEnabled': true,
  'canRead': canRead,
  'quarantined': false,
  'memberCount': 9,
  'postCount': 3,
  'createdAt': '2026-12-01T00:00:00Z',
};
Map<String, Object?> post({String target = id}) => {
  'id': '00000000-0000-4000-8000-000000000903',
  'communityId': target,
  'authorId': 'u-other',
  'authorDisplayName': 'Synthetic author',
  'body': 'Private synthetic post',
  'audience': 'PUBLIC',
  'state': 'PUBLISHED',
  'kind': 'POST',
  'pendingApproval': false,
  'isOwn': false,
  'viewerBookmarked': false,
  'canReply': true,
  'allowReshare': true,
  'media': <Object>[],
  'createdAt': '2026-12-01T00:00:00Z',
  'reactionCount': 0,
  'commentCount': 0,
  'shareCount': 0,
};
Map<String, Object?> timelinePage(List<Object?> rows) => {
  'items': rows,
  'nextCursor': null,
  'totalCount': null,
  'empty': rows.isEmpty,
};
Future<TestHarness> fixture({Map<String, Object?>? current}) async {
  final h = TestHarness();
  h.backend
    ..on('GET', path, (_) => current ?? shell())
    ..on(
      'GET',
      '$path/rules',
      (_) => [
        {
          'id': 'rule-1',
          'sortOrder': 3,
          'title': 'Actual rule',
          'description': 'Actual rule details',
        },
      ],
    )
    ..on('GET', timeline, (_) => timelinePage([]))
    ..on('GET', '$path/pins', (_) => <Object>[])
    ..on('GET', '$path/announcements', (_) => <Object>[])
    ..on('GET', '$path/events', (_) => <Object>[])
    ..on(
      'GET',
      '$report/reasons',
      (_) => [
        {'reason': 'SPAM', 'isCatchAll': false},
        {'reason': 'OTHER', 'isCatchAll': true},
      ],
    );
  await h.boot();
  return h;
}

Future<void> switchOwner(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-community-owner'},
  );
  h.backend.on(
    'GET',
    path,
    (_) => FakeBackend.json({
      'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
    }, 404),
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-community',
      refreshToken: 'replacement-refresh',
    ),
  );
}

Future<void> openReport(
  WidgetTester t,
  TestHarness h, {
  String reason = 'Spam',
}) async {
  await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
  await t.pumpAndSettle();
  await t.tap(find.byKey(const Key('community-report')));
  await t.pumpAndSettle();
  await t.tap(find.text(reason));
  await t.pumpAndSettle();
}

Future<void> submit(WidgetTester t) async {
  final l = await english();
  final button = find.widgetWithText(FilledButton, l.reportSheetSubmit);
  await t.ensureVisible(button);
  await t.tap(button);
  await t.pumpAndSettle();
}

void main() {
  test(
    'exact shell identity and standing, actual rules fields, exact bounded posts and announcement scope',
    () async {
      final h = await fixture();
      final c = await h.services.communities.byIdExact(id);
      expect(c.ownerId, 'u-other');
      expect(c.memberCount, 9);
      final rules = await h.services.communities.rulesExact(id);
      expect(rules.single.position, 3);
      expect(rules.single.detail, 'Actual rule details');
      for (final invalid in [
        shell(target: otherId),
        {...shell()}..remove('ownerId'),
        {...shell()}..remove('viewerBanned'),
        shell(visibility: 'PRIVATE', role: null),
      ]) {
        h.backend.on('GET', path, (_) => invalid);
        await expectLater(
          h.services.communities.byIdExact(id),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on('GET', posts, (_) => [post()]);
      expect(
        (await h.services.posts.inCommunityExact(id)).single.communityId,
        id,
      );
      h.backend.on('GET', posts, (_) => [post(target: otherId)]);
      await expectLater(
        h.services.posts.inCommunityExact(id),
        throwsA(isA<FormatException>()),
      );
      h.backend.on('GET', posts, (_) => {'items': []});
      await expectLater(
        h.services.posts.inCommunityExact(id),
        throwsA(isA<FormatException>()),
      );
      h.backend.on(
        'GET',
        '$path/announcements',
        (_) => [
          {
            'id': 'announcement',
            'communityId': id,
            'body': 'Actual notice',
            'createdBy': 'u-other',
            'createdAt': '2026-12-01T00:00:00Z',
          },
        ],
      );
      expect(
        (await h.services.communities.announcementsExact(id)).single.body,
        'Actual notice',
      );
      h.backend.on(
        'GET',
        '$path/announcements',
        (_) => [
          {
            'id': 'announcement',
            'communityId': otherId,
            'body': 'Wrong',
            'createdBy': 'u-other',
            'createdAt': '2026-12-01T00:00:00Z',
          },
        ],
      );
      await expectLater(
        h.services.communities.announcementsExact(id),
        throwsA(isA<FormatException>()),
      );
      h.backend.on('GET', '$path/events', (_) => {'items': []});
      await expectLater(
        h.services.communities.eventsExact(id),
        throwsA(isA<FormatException>()),
      );
    },
  );
  testWidgets(
    'restricted visible non-owner shell reports without fetching private content and exact canonical201',
    (t) async {
      final h = await fixture(
        current: shell(visibility: 'RESTRICTED', canRead: false),
      );
      final l = await english();
      h.backend.on('POST', report, (r) {
        expect(jsonDecode(r.body), {
          'targetType': 'COMMUNITY',
          'targetId': id,
          'reason': 'SPAM',
          'sourceSurface': 'COMMUNITY_DETAIL',
        });
        return FakeBackend.json(receipt, 201);
      });
      await openReport(t, h);
      expect(h.backend.calls('GET', timeline), isEmpty);
      expect(h.backend.calls('GET', '$path/pins'), isEmpty);
      expect(h.backend.calls('GET', '$path/announcements'), isEmpty);
      expect(h.backend.calls('GET', '$path/events'), isEmpty);
      await submit(t);
      expect(h.backend.calls('POST', report), hasLength(1));
      expect(find.text(l.reportSubmitted), findsOneWidget);
      expect(h.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
    },
  );
  testWidgets(
    'owner shell has no report affordance; public banned viewer sees shell report only',
    (t) async {
      final h = await fixture(
        current: shell(owner: 'u-me', role: 'OWNER'),
      );
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('community-report')), findsNothing);
      h.backend.on('GET', path, (_) => shell(banned: true, canRead: false));
      await t.fling(find.byType(ListView).first, const Offset(0, 500), 1000);
      await t.pumpAndSettle();
      expect(find.byKey(const Key('community-report')), findsOneWidget);
      expect(h.backend.calls('POST', report), isEmpty);
    },
  );
  for (final code in ['ALREADY_REPORTED', 'CONFLICT']) {
    testWidgets(
      'exact duplicate vs generic conflict $code, no false new report',
      (t) async {
        final h = await fixture(
          current: shell(visibility: 'RESTRICTED', canRead: false),
        );
        final l = await english();
        h.backend.on(
          'POST',
          report,
          (_) => FakeBackend.json({
            'error': {'code': code, 'message': 'Not accepted'},
          }, 409),
        );
        await openReport(t, h);
        await submit(t);
        expect(
          find.text(
            code == 'ALREADY_REPORTED'
                ? l.communityReportAlreadyReported
                : l.reportSheetUnconfirmed,
          ),
          findsOneWidget,
        );
        expect(find.text(l.reportSubmitted), findsNothing);
        expect(h.backend.calls('POST', report), hasLength(1));
        expect(h.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
      },
    );
  }
  test(
    'community exact receipt rejects invented content limiting and wrong status',
    () async {
      final h = await fixture();
      for (final r in [
        FakeBackend.json({...receipt, 'contentLimited': true}, 201),
        FakeBackend.json(receipt, 200),
      ]) {
        h.backend.on('POST', report, (_) => r);
        expect(
          await h.services.moderation.reportIntake(
            targetType: 'COMMUNITY',
            targetId: id,
            reason: 'SPAM',
          ),
          ReportIntake.unconfirmed,
        );
      }
    },
  );
  testWidgets(
    'fresh target lost before report dispatch, old private shell retired and no report',
    (t) async {
      final h = await fixture(
        current: shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Private old shell',
        ),
      );
      final l = await english();
      await openReport(t, h);
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
        }, 404),
      );
      await submit(t);
      expect(find.text(l.communityReportTargetUnavailable), findsOneWidget);
      expect(h.backend.calls('POST', report), isEmpty);
      expect(find.text('Private old shell', skipOffstage: false), findsNothing);
    },
  );
  testWidgets(
    'old reporter private reason/detail retires across account, no report dispatch',
    (t) async {
      final h = await fixture(
        current: shell(visibility: 'PRIVATE', role: 'MEMBER'),
      );
      final l = await english();
      await openReport(t, h, reason: 'Other');
      await t.enterText(find.byType(TextField), 'Private report note');
      await t.pumpAndSettle();
      await switchOwner(h);
      await t.pumpAndSettle();
      expect(find.text('Private report note'), findsNothing);
      expect(find.text(l.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(h.backend.calls('POST', report), isEmpty);
    },
  );
  testWidgets(
    'late old-owner private posts cannot adopt or continue dependent reads after scope change',
    (t) async {
      final h = await fixture(
        current: shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Old private shell',
        ),
      );
      final delayed = Completer<http.Response>();
      h.backend.on('GET', timeline, (_) => delayed.future);
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', timeline), hasLength(1));
      expect(find.text('Old private shell'), findsWidgets);
      await switchOwner(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(timelinePage([post()])));
      await t.pumpAndSettle();
      expect(find.text('Old private shell'), findsNothing);
      expect(find.text('Private synthetic post'), findsNothing);
      expect(h.backend.calls('GET', '$path/pins'), isEmpty);
      expect(h.backend.calls('GET', '$path/announcements'), isEmpty);
    },
  );
  testWidgets(
    'unknown post/pin/rule/event response never masquerades as empty history',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('GET', timeline, (_) => {'items': []});
      h.backend.on('GET', '$path/pins', (_) => FakeBackend.json({}, 503));
      h.backend.on('GET', '$path/rules', (_) => {'items': []});
      h.backend.on('GET', '$path/events', (_) => {'items': []});
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pumpAndSettle();
      expect(
        find.text(l.communityDetailSectionUnavailable(l.communitiesRules)),
        findsOneWidget,
      );
      expect(
        find.text(l.communityDetailSectionUnavailable(l.profilePosts)),
        findsOneWidget,
      );
      expect(
        find.text(
          l.communityDetailSectionUnavailable(l.communityDetailPinsUnavailable),
        ),
        findsOneWidget,
      );
      expect(find.text(l.communityEventsError), findsOneWidget);
      expect(find.text(l.communityDetailEmptyWindow), findsNothing);
    },
  );
  testWidgets(
    'same actor target retires after dispatch, acknowledgement unknown not falsely unsent',
    (t) async {
      final h = await fixture(
        current: shell(visibility: 'RESTRICTED', canRead: false),
      );
      final l = await english();
      final delayed = Completer<http.Response>();
      h.backend.on('POST', report, (_) => delayed.future);
      final target = ValueNotifier(id);
      addTearDown(target.dispose);
      h.backend.on(
        'GET',
        '/api/v1/communities/$otherId',
        (_) => shell(target: otherId, visibility: 'RESTRICTED', canRead: false),
      );
      h.backend.on(
        'GET',
        '/api/v1/communities/$otherId/rules',
        (_) => <Object>[],
      );
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder(
          valueListenable: target,
          builder: (context, value, _) =>
              CommunityDetailScreen(communityId: value),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('community-report')));
      await t.pumpAndSettle();
      await t.tap(find.text('Spam'));
      await t.pumpAndSettle();
      final button = find.widgetWithText(FilledButton, l.reportSheetSubmit);
      await t.ensureVisible(button);
      await t.tap(button);
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', report), hasLength(1));
      target.value = otherId;
      await t.pumpAndSettle();
      expect(find.text(l.reportSheetUnconfirmed), findsOneWidget);
      expect(find.text(l.communityReportTargetUnavailable), findsNothing);
      delayed.complete(FakeBackend.json(receipt, 201));
      await t.pumpAndSettle();
      expect(find.text(l.reportSubmitted), findsNothing);
      expect(h.backend.calls('POST', report), hasLength(1));
    },
  );
  testWidgets(
    'definitive private content denial retires visible rows and prevents dependent reads until deliberate retry',
    (t) async {
      final h = await fixture(
        current: shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Former private shell',
        ),
      );
      final l = await english(), delayed = Completer<http.Response>();
      h.backend.on('GET', timeline, (_) => timelinePage([post()]));
      h.backend.on('GET', '$path/pins', (_) => delayed.future);
      await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      await t.scrollUntilVisible(
        find.text('Private synthetic post'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Private synthetic post'), findsOneWidget);
      expect(h.backend.calls('GET', '$path/pins'), hasLength(1));
      delayed.complete(
        FakeBackend.json({
          'error': {'code': 'FORBIDDEN', 'message': 'Now unavailable'},
        }, 403),
      );
      await t.pumpAndSettle();
      expect(find.text('Former private shell'), findsNothing);
      expect(find.text('Private synthetic post'), findsNothing);
      expect(h.backend.calls('GET', '$path/announcements'), isEmpty);
      expect(h.backend.calls('GET', path), hasLength(1));
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
        }, 404),
      );
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', path), hasLength(2));
      expect(h.backend.calls('GET', '$path/announcements'), isEmpty);
    },
  );
}
