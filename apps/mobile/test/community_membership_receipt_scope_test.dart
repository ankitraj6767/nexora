import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/models/community.dart';
import 'community_shell_report_receipt_test.dart'
    show
        id,
        otherId,
        path,
        posts,
        timeline,
        timelinePage,
        shell,
        post,
        fixture,
        switchOwner;
import 'support/harness.dart';

final join = '$path/join', leave = '$path/leave';
const requestId = '00000000-0000-4000-8000-000000000971';
Map<String, Object?> joined({String target = id}) => {
  'state': 'JOINED',
  'community': shell(target: target, role: 'MEMBER'),
  'requestId': null,
};
Map<String, Object?> requested() => {
  'state': 'REQUESTED',
  'community': null,
  'requestId': requestId,
};
Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
  await t.pumpAndSettle();
}

/// Prove the prior projected row really rendered, then return to the header
/// before dispatching the existing explicit membership action.
Future<void> showCurrentPost(WidgetTester t) async {
  final row = find.text('Private synthetic post');
  final list = find
      .descendant(
        of: find.byType(CommunityDetailScreen),
        matching: find.byType(Scrollable),
      )
      .first;
  if (row.evaluate().isEmpty) {
    await t.scrollUntilVisible(row, 180, scrollable: list);
  }
  await t.ensureVisible(row);
  await t.pumpAndSettle();
  expect(row.hitTestable(), findsOneWidget);
  t.state<ScrollableState>(list).position.jumpTo(0);
  await t.pumpAndSettle();
}

Future<void> tapJoin(
  WidgetTester t, {
  bool pending = false,
  bool settle = true,
}) async {
  final l = await english(),
      button = find.widgetWithText(
        FilledButton,
        pending ? l.communityDetailAskToJoin : l.actionJoin,
      );
  await t.ensureVisible(button);
  await t.pumpAndSettle();
  expect(button.hitTestable(), findsOneWidget);
  await t.tap(button);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> leaveDialog(WidgetTester t) async {
  final l = await english(),
      button = find.widgetWithText(OutlinedButton, l.actionLeave);
  await t.ensureVisible(button);
  await t.pumpAndSettle();
  await t.tap(button);
  await t.pumpAndSettle();
  expect(find.text(l.communityDetailLeaveTitle), findsOneWidget);
}

Future<void> confirmLeave(WidgetTester t, {bool settle = true}) async {
  final l = await english(),
      confirm = find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text(l.actionLeave),
      );
  await t.tap(confirm);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  test(
    'exact native JOINED/REQUESTED state and selected nested community/UUID; no partial or wrong status',
    () async {
      final h = await fixture();
      h.backend.on('POST', join, (r) {
        expect(r.body, isEmpty);
        return joined();
      });
      final receipt = await h.services.communities.joinExact(id);
      expect(receipt.state, CommunityJoinState.joined);
      expect(receipt.community?.id, id);
      expect(receipt.community?.viewerRole, 'MEMBER');
      expect(receipt.requestId, isNull);
      h.backend.on('POST', join, (r) {
        expect(jsonDecode(r.body), {'message': 'Synthetic note'});
        return requested();
      });
      final pending = await h.services.communities.joinExact(
        id,
        message: 'Synthetic note',
      );
      expect(pending.state, CommunityJoinState.requested);
      expect(pending.community, isNull);
      expect(pending.requestId, requestId);
      for (final bad in [
        joined(target: otherId),
        {'state': 'JOINED', 'community': shell(role: 'MODERATOR')},
        {...joined(), 'requestId': requestId},
        {'state': 'REQUESTED', 'requestId': 'bad'},
        {...requested(), 'community': shell()},
        {'state': 'REQUESTED'},
        {'state': 'UNKNOWN'},
      ]) {
        h.backend.on('POST', join, (_) => bad);
        await expectLater(
          h.services.communities.joinExact(id),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on('POST', join, (_) => FakeBackend.json(joined(), 201));
      await expectLater(
        h.services.communities.joinExact(id),
        throwsA(anything),
      );
      h.backend.on(
        'POST',
        join,
        (_) => {'state': 'REQUESTED', 'requestId': requestId},
      );
      expect((await h.services.communities.joinExact(id)).requestId, requestId);
    },
  );
  test(
    'exact leave empty204 only; nonempty or200 cannot confirm private membership removal',
    () async {
      final h = await fixture();
      h.backend.on('POST', leave, (_) => http.Response('', 204));
      await h.services.communities.leaveExact(id);
      for (final bad in [
        http.Response('unexpected', 204),
        FakeBackend.json({}, 200),
        FakeBackend.json({}, 404),
      ]) {
        h.backend.on('POST', leave, (_) => bad);
        await expectLater(
          h.services.communities.leaveExact(id),
          throwsA(anything),
        );
      }
    },
  );
  testWidgets(
    'immediate exact joined receipt then fresh current member shell; old controls retire before dispatch response',
    (t) async {
      final h = await fixture();
      final l = await english(), delayed = Completer<http.Response>();
      h.backend.on('GET', timeline, (_) => timelinePage([post()]));
      h.backend.on('POST', join, (_) => delayed.future);
      await open(t, h);
      await showCurrentPost(t);
      expect(h.backend.calls('GET', timeline), hasLength(1));
      expect(h.backend.calls('GET', posts), isEmpty);
      await tapJoin(t, settle: false);
      expect(h.backend.calls('POST', join), hasLength(1));
      expect(find.text('Synthetic community'), findsNothing);
      expect(find.text('Private synthetic post'), findsNothing);
      h.backend.on('GET', path, (_) => shell(role: 'MEMBER'));
      delayed.complete(FakeBackend.json(joined()));
      await t.pumpAndSettle();
      expect(find.text(l.communityInvitesJoined), findsOneWidget);
      expect(
        find.widgetWithText(OutlinedButton, l.actionLeave),
        findsOneWidget,
      );
      expect(h.backend.calls('GET', path), hasLength(3));
      expect(h.backend.calls('GET', timeline), hasLength(2));
      expect(h.backend.calls('GET', posts), isEmpty);
    },
  );
  testWidgets(
    'exact pending request receipt renders pending, never joined, private rows not fetched',
    (t) async {
      final h = await fixture(
        current: shell(visibility: 'RESTRICTED', canRead: false),
      );
      final l = await english();
      h.backend.on('POST', join, (_) {
        h.backend.on(
          'GET',
          path,
          (_) => {
            ...shell(visibility: 'RESTRICTED', canRead: false),
            'viewerRequestPending': true,
          },
        );
        return requested();
      });
      await open(t, h);
      await tapJoin(t, pending: true);
      expect(find.text(l.communityDetailRequestSent), findsOneWidget);
      expect(find.text(l.communityInvitesJoined), findsNothing);
      final pending = t.widget<OutlinedButton>(
        find.widgetWithText(OutlinedButton, l.communitiesRequestPending),
      );
      expect(pending.onPressed, isNull);
      expect(h.backend.calls('GET', timeline), isEmpty);
      expect(h.backend.calls('GET', posts), isEmpty);
      expect(h.backend.calls('POST', join), hasLength(1));
    },
  );
  testWidgets(
    'exact pending receipt independent fresh read fails; request confirmed but no invented membership',
    (t) async {
      final h = await fixture(
        current: shell(visibility: 'RESTRICTED', canRead: false),
      );
      final l = await english();
      h.backend.on('POST', join, (_) {
        h.backend.on(
          'GET',
          path,
          (_) => FakeBackend.json({
            'error': {'code': 'UNAVAILABLE', 'message': 'Unavailable'},
          }, 503),
        );
        return requested();
      });
      await open(t, h);
      await tapJoin(t, pending: true);
      expect(find.text(l.communityDetailRequestSent), findsOneWidget);
      expect(find.text(l.communityInvitesJoined), findsNothing);
      expect(find.text('Synthetic community'), findsNothing);
      expect(find.text(l.actionRetry), findsOneWidget);
      expect(h.backend.calls('POST', join), hasLength(1));
    },
  );
  testWidgets(
    'ambiguous join receipt retires old projection, explicit read review only and no replay',
    (t) async {
      final h = await fixture();
      final l = await english();
      h.backend.on('POST', join, (_) => joined(target: otherId));
      await open(t, h);
      await tapJoin(t);
      expect(find.text(l.communityMembershipUnconfirmed), findsOneWidget);
      expect(find.text(l.communityInvitesJoined), findsNothing);
      expect(find.text('Synthetic community'), findsNothing);
      expect(h.backend.calls('GET', path), hasLength(2));
      expect(h.backend.calls('POST', join), hasLength(1));
      h.backend.on('GET', path, (_) => shell(role: 'MEMBER'));
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(
        find.widgetWithText(OutlinedButton, l.actionLeave),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', join), hasLength(1));
    },
  );
  for (final code in ['ALREADY_MEMBER', 'REQUEST_ALREADY_PENDING']) {
    testWidgets(
      'definite existing state $code does not claim new join or request',
      (t) async {
        final h = await fixture();
        final l = await english();
        h.backend.on(
          'POST',
          join,
          (_) => FakeBackend.json({
            'error': {'code': code, 'message': 'Existing'},
          }, 409),
        );
        await open(t, h);
        await tapJoin(t);
        expect(
          find.text(
            code == 'ALREADY_MEMBER'
                ? l.communityMembershipAlreadyMember
                : l.communityMembershipAlreadyRequested,
          ),
          findsOneWidget,
        );
        expect(find.text(l.communityInvitesJoined), findsNothing);
        expect(find.text(l.communityDetailRequestSent), findsNothing);
        expect(h.backend.calls('GET', path), hasLength(2));
        expect(h.backend.calls('POST', join), hasLength(1));
      },
    );
  }
  testWidgets(
    'fresh changed shell admission barred before dispatch, no membership action sent',
    (t) async {
      final h = await fixture();
      final l = await english();
      await open(t, h);
      h.backend.on('GET', path, (_) => {...shell(), 'quarantined': true});
      await tapJoin(t);
      expect(find.text(l.communityMembershipBeforeUnavailable), findsOneWidget);
      expect(find.text(l.communityMembershipNoAction), findsOneWidget);
      expect(h.backend.calls('POST', join), isEmpty);
      expect(find.text('Synthetic community'), findsNothing);
    },
  );
  testWidgets(
    'exact private leave clears old private scope at dispatch; no automatic post-leave shell probe',
    (t) async {
      final h = await fixture(
        current: shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Private former group',
        ),
      );
      final l = await english();
      final delayed = Completer<http.Response>();
      h.backend.on('GET', timeline, (_) => timelinePage([post()]));
      h.backend.on('POST', leave, (_) => delayed.future);
      await open(t, h);
      await showCurrentPost(t);
      expect(h.backend.calls('GET', timeline), hasLength(1));
      expect(h.backend.calls('GET', posts), isEmpty);
      await leaveDialog(t);
      await confirmLeave(t, settle: false);
      expect(h.backend.calls('POST', leave), hasLength(1));
      expect(find.text('Private former group'), findsNothing);
      expect(find.text('Private synthetic post'), findsNothing);
      h.backend.on('GET', path, (_) => FakeBackend.json({}, 404));
      delayed.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text(l.communityMembershipPrivateLeft), findsOneWidget);
      expect(find.text(l.communityDetailLeft), findsWidgets);
      expect(h.backend.calls('GET', path), hasLength(2));
      expect(h.backend.calls('GET', timeline), hasLength(1));
      expect(h.backend.calls('GET', posts), isEmpty);
      expect(find.text(l.actionRetry), findsNothing);
    },
  );
  testWidgets(
    'exact public leave204 then current nonmember shell, old member controls not reused',
    (t) async {
      final h = await fixture(current: shell(role: 'MEMBER'));
      final l = await english();
      h.backend.on('POST', leave, (_) {
        h.backend.on('GET', path, (_) => shell());
        return http.Response('', 204);
      });
      await open(t, h);
      await leaveDialog(t);
      await confirmLeave(t);
      expect(find.text(l.communityDetailLeft), findsOneWidget);
      expect(find.widgetWithText(FilledButton, l.actionJoin), findsOneWidget);
      expect(h.backend.calls('GET', path), hasLength(3));
      expect(h.backend.calls('POST', leave), hasLength(1));
    },
  );
  testWidgets(
    'unknown private leave wrong status never claims left, old rows gone and only deliberate shell review',
    (t) async {
      final h = await fixture(
        current: shell(
          visibility: 'PRIVATE',
          role: 'MEMBER',
          name: 'Private old shell',
        ),
      );
      final l = await english();
      h.backend.on('POST', leave, (_) => FakeBackend.json({}, 200));
      await open(t, h);
      await leaveDialog(t);
      await confirmLeave(t);
      expect(find.text(l.communityMembershipUnconfirmed), findsOneWidget);
      expect(find.text(l.communityDetailLeft), findsNothing);
      expect(find.text('Private old shell'), findsNothing);
      expect(h.backend.calls('GET', path), hasLength(2));
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
        }, 404),
      );
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', path), hasLength(3));
      expect(h.backend.calls('POST', leave), hasLength(1));
      expect(find.text(l.communityDetailLeft), findsNothing);
    },
  );
  testWidgets(
    'current owner cannot leave and quarantine does not expand admission eligibility',
    (t) async {
      final h = await fixture(
        current: shell(owner: 'u-me', role: 'OWNER'),
      );
      final l = await english();
      await open(t, h);
      expect(
        t
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, l.communityDetailYouOwn),
            )
            .onPressed,
        isNull,
      );
      h.backend.on('GET', path, (_) => {...shell(), 'quarantined': true});
      await t.fling(find.byType(ListView).first, const Offset(0, 500), 1000);
      await t.pumpAndSettle();
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.actionJoin),
            )
            .onPressed,
        isNull,
      );
      expect(h.backend.calls('POST', leave), isEmpty);
      expect(h.backend.calls('POST', join), isEmpty);
    },
  );
  testWidgets(
    'old owner preflight never dispatches under replacement credentials',
    (t) async {
      final h = await fixture();
      await open(t, h);
      final held = Completer<http.Response>();
      h.backend.on('GET', path, (_) => held.future);
      await tapJoin(t, settle: false);
      expect(h.backend.calls('GET', path), hasLength(2));
      await switchOwner(h);
      await t.pumpAndSettle();
      held.complete(FakeBackend.json(shell()));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', join), isEmpty);
      expect(find.text('Synthetic community'), findsNothing);
    },
  );
  testWidgets(
    'late previous owner exact join receipt not adopted or acknowledged in replacement scope',
    (t) async {
      final h = await fixture();
      final l = await english(), held = Completer<http.Response>();
      h.backend.on('POST', join, (_) => held.future);
      await open(t, h);
      await tapJoin(t, settle: false);
      expect(h.backend.calls('POST', join), hasLength(1));
      await switchOwner(h);
      await t.pumpAndSettle();
      held.complete(FakeBackend.json(joined()));
      await t.pumpAndSettle();
      expect(find.text(l.communityInvitesJoined), findsNothing);
      expect(find.text('Synthetic community'), findsNothing);
      expect(h.backend.calls('POST', join), hasLength(1));
    },
  );
}
