import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_moderation_screen.dart';

import 'community_settings_receipt_scope_test.dart' show ownerShell;
import 'community_shell_report_receipt_test.dart'
    show id, otherId, path, fixture, switchOwner, post;
import 'support/harness.dart';

const heldPath = '/api/v1/posts/community/$id/pending',
    joins = '$path/join-requests',
    bans = '$path/bans',
    log = '$path/moderation-log';
const requestId = '00000000-0000-4000-8000-000000000981',
    userId = '00000000-0000-4000-8000-000000000982',
    otherUser = '00000000-0000-4000-8000-000000000983',
    logId = '00000000-0000-4000-8000-000000000984';
Map<String, Object?> joinRow({String target = id}) => {
  'id': requestId,
  'communityId': target,
  'userId': userId,
  'handle': 'synthetic-applicant',
  'displayName': 'Synthetic applicant',
  'message': 'Synthetic join note',
  'state': 'PENDING',
  'createdAt': '2026-12-01T00:00:00Z',
};
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': 1234,
};
Map<String, Object?> held({String target = id}) => {
  ...post(target: target),
  'authorId': userId,
  'state': 'PENDING_APPROVAL',
  'pendingApproval': true,
};
Map<String, Object?> ban({
  String actor = userId,
  bool active = true,
  String date = '2026-12-01T00:00:00Z',
}) => {
  'userId': actor,
  'reason': 'Synthetic ban reason',
  'createdAt': date,
  'expiresAt': active ? null : '2026-12-02T00:00:00Z',
  'active': active,
  'bannedBy': otherUser,
};
Map<String, Object?> record() => {
  'id': logId,
  'action': 'RULE_ADDED',
  'actorId': userId,
  'targetType': 'RULE',
  'targetId': otherUser,
  'createdAt': '2026-12-01T00:00:00Z',
  'reason': 'Synthetic log reason',
};
Future<TestHarness> moderator({String role = 'MODERATOR'}) async {
  final h = await fixture(current: ownerShell(role: role));
  h.backend
    ..on('GET', heldPath, (_) => <Object>[])
    ..on('GET', joins, (_) => page())
    ..on('GET', bans, (_) => <Object>[])
    ..on('GET', log, (_) => <Object>[]);
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunityModerationScreen(communityId: id));
  await t.pumpAndSettle();
}

Future<void> tab(WidgetTester t, String label) async {
  await t.tap(find.widgetWithText(Tab, label));
  await t.pumpAndSettle();
}

void main() {
  test(
    'exact scoped pending post/joins Page and decisions; hidden total not projected',
    () async {
      final h = await moderator();
      h.backend.on('GET', heldPath, (_) => [held()]);
      final p = await h.services.posts.communityPendingExact(id);
      expect(p.single.pendingApproval, isTrue);
      h.backend.on('GET', heldPath, (_) => [held(target: otherId)]);
      await expectLater(
        h.services.posts.communityPendingExact(id),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        joins,
        (_) => page(items: [joinRow()], next: 'opaque'),
      );
      final requests = await h.services.communities.joinRequestsExact(id);
      expect(requests.items.single.requestId, requestId);
      expect(requests.nextCursor, 'opaque');
      expect(requests.totalCount, isNull);
      h.backend.on(
        'GET',
        joins,
        (_) => page(items: [joinRow(target: otherId)]),
      );
      await expectLater(
        h.services.communities.joinRequestsExact(id),
        throwsFormatException,
      );
      h.backend.on('GET', joins, (_) => [joinRow()]);
      await expectLater(
        h.services.communities.joinRequestsExact(id),
        throwsFormatException,
      );
      h.backend.on('POST', '$joins/$requestId/approve', (r) {
        expect(r.body, isEmpty);
        return http.Response('', 204);
      });
      await h.services.communities.decideJoinRequestExact(
        id,
        requestId,
        approve: true,
      );
      h.backend.on(
        'POST',
        '$joins/$requestId/deny',
        (_) => http.Response('{}', 200),
      );
      await expectLater(
        h.services.communities.decideJoinRequestExact(
          id,
          requestId,
          approve: false,
        ),
        throwsA(anything),
      );
      h.backend.on(
        'POST',
        '$heldPath/${p.single.id}/approve',
        (_) => http.Response('', 204),
      );
      await h.services.posts.decideCommunityPostExact(
        id,
        p.single.id,
        approve: true,
      );
      h.backend.on(
        'POST',
        '$heldPath/${p.single.id}/reject',
        (_) => http.Response('{}', 204),
      );
      await expectLater(
        h.services.posts.decideCommunityPostExact(
          id,
          p.single.id,
          approve: false,
        ),
        throwsA(anything),
      );
    },
  );
  test(
    'ban and log exact projection strips raw actor/target IDs, strict empty204',
    () async {
      final h = await moderator();
      h.backend.on('GET', bans, (_) => [ban()]);
      final rows = await h.services.communities.bansExact(id);
      expect(rows.single['active'], isTrue);
      expect(rows.single.containsKey('bannedBy'), isFalse);
      h.backend.on('GET', log, (_) => [record()]);
      final history = await h.services.communities.moderationLogExact(id);
      expect(history.single, {
        'action': 'RULE_ADDED',
        'createdAt': '2026-12-01T00:00:00Z',
        'reason': 'Synthetic log reason',
      });
      h.backend.on('DELETE', '$bans/$userId', (_) => http.Response('', 204));
      await h.services.communities.unbanExact(id, userId);
      h.backend.on('DELETE', '$bans/$userId', (_) => http.Response('{}', 204));
      await expectLater(
        h.services.communities.unbanExact(id, userId),
        throwsA(anything),
      );
    },
  );
  testWidgets('nonmoderator never reads protected queues', (t) async {
    final h = await moderator(role: 'MEMBER');
    await open(t, h);
    final l = await english();
    expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
    expect(h.backend.calls('GET', heldPath), isEmpty);
    expect(h.backend.calls('GET', joins), isEmpty);
  });
  testWidgets(
    'definite denied queue retires scope and stops later protected reads',
    (t) async {
      final h = await moderator();
      h.backend.on('GET', heldPath, (_) => http.Response('{}', 403));
      await open(t, h);
      final l = await english();
      expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
      expect(h.backend.calls('GET', joins), isEmpty);
      expect(h.backend.calls('GET', bans), isEmpty);
    },
  );
  testWidgets(
    'transient queue error stays unavailable while signed join continuation works',
    (t) async {
      final h = await moderator();
      h.backend.on('GET', heldPath, (_) => http.Response('{}', 503));
      h.backend.on(
        'GET',
        joins,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque-token')
            : page(items: [joinRow()]),
      );
      await open(t, h);
      final l = await english();
      expect(find.text(l.communityModerationPostsEmptyTitle), findsNothing);
      expect(find.text(l.stateErrorTitle), findsOneWidget);
      await tab(t, l.requestsTitle);
      expect(find.text(l.communityModerationRequestsEmptyTitle), findsNothing);
      await t.tap(find.text(l.communityModerationMoreRequests));
      await t.pumpAndSettle();
      expect(find.text('Synthetic applicant'), findsOneWidget);
      expect(find.textContaining('1234'), findsNothing);
      expect(
        h.backend.calls('GET', joins).last.url.queryParameters['cursor'],
        'opaque-token',
      );
      expect(find.text(l.communityModerationMoreRequests), findsNothing);
    },
  );
  testWidgets(
    'selected signed later-page request preflight and ambiguous receipt requires review, no replay',
    (t) async {
      final h = await moderator();
      h.backend.on(
        'GET',
        joins,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'next')
            : page(items: [joinRow()]),
      );
      h.backend.on(
        'POST',
        '$joins/$requestId/approve',
        (_) => http.Response('{}', 200),
      );
      await open(t, h);
      final l = await english();
      await tab(t, l.requestsTitle);
      await t.tap(find.text(l.communityModerationMoreRequests));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.communityModerationApprove));
      await t.pumpAndSettle();
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(find.text(l.communityModerationApproved), findsNothing);
      expect(
        h.backend.calls('GET', joins).last.url.queryParameters['cursor'],
        'next',
      );
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(
        h.backend.calls('POST', '$joins/$requestId/approve'),
        hasLength(1),
      );
    },
  );
  testWidgets(
    'late old owner private queue cannot adopt or dispatch dependent reads',
    (t) async {
      final h = await moderator();
      final pending = Completer<Object?>();
      h.backend.on('GET', heldPath, (_) => pending.future);
      await pumpScreen(t, h, const CommunityModerationScreen(communityId: id));
      await t.pump();
      expect(h.backend.calls('GET', heldPath), hasLength(1));
      await switchOwner(h);
      pending.complete([held()]);
      await t.pumpAndSettle();
      final l = await english();
      expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
      expect(find.text('Private synthetic post'), findsNothing);
      expect(h.backend.calls('GET', joins), isEmpty);
    },
  );
  testWidgets(
    'ambiguous visually indistinguishable ban rows cannot be mutated; no raw IDs',
    (t) async {
      final h = await moderator();
      h.backend.on('GET', bans, (_) => [ban(), ban(actor: otherUser)]);
      await open(t, h);
      final l = await english();
      await tab(t, l.communityModerationTabBans);
      expect(
        find.textContaining(l.communityModerationBanAmbiguous),
        findsNWidgets(2),
      );
      final controls = t.widgetList<TextButton>(
        find.widgetWithText(TextButton, l.communityModerationUnban),
      );
      expect(controls, hasLength(2));
      expect(controls.every((b) => b.onPressed == null), isTrue);
      expect(find.textContaining(userId), findsNothing);
      expect(find.textContaining(otherUser), findsNothing);
    },
  );
  testWidgets(
    'current expired ban explicit removal does not claim membership, exact204',
    (t) async {
      final h = await moderator();
      h.backend.on('GET', bans, (_) => [ban(active: false)]);
      h.backend.on('DELETE', '$bans/$userId', (_) {
        h.backend.on('GET', bans, (_) => <Object>[]);
        return http.Response('', 204);
      });
      await open(t, h);
      final l = await english();
      await tab(t, l.communityModerationTabBans);
      await t.tap(find.text(l.communityModerationRemoveExpiredBan));
      await t.pumpAndSettle();
      expect(
        find.textContaining(l.communityModerationUnbanConfirm),
        findsOneWidget,
      );
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', '$bans/$userId'), hasLength(1));
      expect(find.text(l.communityModerationBanRemoved), findsOneWidget);
    },
  );

  testWidgets(
    'confirmed current held post approval exact204 then fresh queue; no duplicate decision',
    (t) async {
      final h = await moderator();
      h.backend.on('GET', heldPath, (_) => [held()]);
      final postId = held()['id'];
      h.backend.on('POST', '$heldPath/$postId/approve', (_) {
        h.backend.on('GET', heldPath, (_) => <Object>[]);
        return http.Response('', 204);
      });
      await open(t, h);
      final l = await english();
      final button = find.widgetWithText(
        FilledButton,
        l.communityModerationApprove,
      );
      await t.scrollUntilVisible(
        button,
        200,
        scrollable: find.byWidgetPredicate(
          (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
        ),
      );
      await t.ensureVisible(button);
      await t.pumpAndSettle();
      expect(button.hitTestable(), findsOneWidget);
      await t.tap(button);
      await t.pumpAndSettle();
      expect(
        h.backend.calls('POST', '$heldPath/$postId/approve'),
        hasLength(1),
      );
      expect(find.text(l.communityModerationPostsEmptyTitle), findsOneWidget);
      expect(find.text(l.communityModerationApproved), findsOneWidget);
    },
  );
  testWidgets('closed log token localized with no raw actor/target IDs', (
    t,
  ) async {
    final h = await moderator();
    h.backend.on('GET', log, (_) => [record()]);
    await open(t, h);
    final l = await english();
    await tab(t, l.communityModerationTabLog);
    expect(find.text(l.communityLogRuleAdded), findsOneWidget);
    expect(find.text('RULE_ADDED'), findsNothing);
    expect(find.textContaining(userId), findsNothing);
    expect(find.textContaining(otherUser), findsNothing);
  });
}
