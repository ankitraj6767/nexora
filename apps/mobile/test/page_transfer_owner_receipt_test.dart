import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_roles_screen.dart';
import 'package:nexora_mobile/src/models/page_profile.dart';
import 'page_detail_owner_receipt_test.dart'
    show id, otherId, path, page, fixture, replace;
import 'support/harness.dart';

const candidateId = '00000000-0000-4000-8000-000000000951',
    otherAdmin = '00000000-0000-4000-8000-000000000952';
const candidateHandle = 'heir.admin';
final roles = '$path/roles', transfer = '$path/owner';
final transferMenu = find.byKey(const Key('page-transfer-ownership'));
final confirm = find.byKey(const Key('page-transfer-confirm'));
final typed = find.byKey(const Key('page-transfer-handle'));
Map<String, Object?> row(
  String user,
  String role,
  String name,
  String handle,
) => {
  'userId': user,
  'role': role,
  'displayName': name,
  'handle': handle,
  'since': '2026-12-01T00:00:00Z',
  'grantedBy': 'u-me',
};
List<Map<String, Object?>> roster({String candidateRole = 'ADMIN'}) => [
  row('u-me', 'ADMIN', 'Current owner', 'current'),
  row(candidateId, candidateRole, 'Selected admin', candidateHandle),
  row(otherAdmin, 'ADMIN', 'Other admin', 'other.admin'),
];
Future<TestHarness> transferFixture({
  String owner = 'u-me',
  String memberRole = 'ADMIN',
}) async {
  final h = await fixture(current: {...page(), 'ownerUserId': owner});
  h.backend.on('GET', roles, (_) => roster(candidateRole: memberRole));
  return h;
}

Future<void> menu(WidgetTester t, {String name = 'Selected admin'}) async {
  final l = await english();
  await t.tap(find.byTooltip(l.pageRolesManage(name)));
  await t.pumpAndSettle();
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const PageRolesScreen(pageId: id));
  await t.pumpAndSettle();
  await menu(t);
  await t.tap(transferMenu);
  await t.pumpAndSettle();
}

Future<void> type(WidgetTester t, {String handle = '@$candidateHandle'}) async {
  await t.enterText(typed, handle);
  await t.pumpAndSettle();
}

void main() {
  test(
    'exact native POST newOwnerId, current owner ADMIN retained and selected owner receipt only',
    () async {
      final h = await transferFixture();
      final baseline = await h.services.pages.byIdExact(id);
      final target = (await h.services.pages.members(id))[1];
      h.backend.on('POST', transfer, (r) {
        expect(jsonDecode(r.body), {'newOwnerId': candidateId});
        return {...page(), 'ownerUserId': candidateId};
      });
      final receipt = await h.services.pages.transferOwnership(
        baseline,
        currentOwner: 'u-me',
        target: target,
      );
      expect(receipt.ownerUserId, candidateId);
      expect(receipt.isAdmin, isTrue);
      for (final invalid in [
        {...page(), 'ownerUserId': otherAdmin},
        {...page(target: otherId), 'ownerUserId': candidateId},
        {...page(role: 'EDITOR'), 'ownerUserId': candidateId},
      ]) {
        h.backend.on('POST', transfer, (_) => invalid);
        await expectLater(
          h.services.pages.transferOwnership(
            baseline,
            currentOwner: 'u-me',
            target: target,
          ),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on(
        'POST',
        transfer,
        (_) => FakeBackend.json({...page(), 'ownerUserId': candidateId}, 201),
      );
      await expectLater(
        h.services.pages.transferOwnership(
          baseline,
          currentOwner: 'u-me',
          target: target,
        ),
        throwsA(anything),
      );
      final calls = h.backend.calls('POST', transfer).length;
      final demoted = PageMember(
        userId: candidateId,
        role: 'EDITOR',
        since: DateTime.utc(2026, 12, 1),
        handle: candidateHandle,
      );
      await expectLater(
        h.services.pages.transferOwnership(
          baseline,
          currentOwner: 'u-me',
          target: demoted,
        ),
        throwsA(isA<FormatException>()),
      );
      await expectLater(
        h.services.pages.transferOwnership(
          baseline,
          currentOwner: 'wrong-owner',
          target: target,
        ),
        throwsA(isA<FormatException>()),
      );
      expect(h.backend.calls('POST', transfer), hasLength(calls));
    },
  );
  testWidgets(
    'only current owner may choose a visible existing admin, non-admin no transfer action',
    (t) async {
      final h = await transferFixture(owner: otherAdmin);
      final l = await english();
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await menu(t);
      expect(transferMenu, findsNothing);
      await t.tapAt(const Offset(5, 5));
      await t.pumpAndSettle();
      h.backend.on('GET', path, (_) => page());
      h.backend.on('GET', roles, (_) => roster(candidateRole: 'EDITOR'));
      await t.fling(find.byType(ListView).first, const Offset(0, 400), 1000);
      await t.pumpAndSettle();
      await menu(t);
      expect(transferMenu, findsNothing);
      expect(find.text(l.pageRolesChange), findsOneWidget);
      expect(h.backend.calls('POST', transfer), isEmpty);
    },
  );
  testWidgets(
    'exact typed @handle and current admin receipt; former owner remains admin, cannot transfer again',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      h.backend.on('POST', transfer, (r) {
        expect(jsonDecode(r.body), {'newOwnerId': candidateId});
        h.backend.on(
          'GET',
          path,
          (_) => {...page(), 'ownerUserId': candidateId},
        );
        return {...page(), 'ownerUserId': candidateId};
      });
      await open(t, h);
      expect(t.widget<TextButton>(confirm).onPressed, isNull);
      await type(t, handle: '@other.admin');
      expect(t.widget<TextButton>(confirm).onPressed, isNull);
      await type(t, handle: candidateHandle);
      expect(t.widget<TextButton>(confirm).onPressed, isNull);
      await type(t);
      expect(t.widget<TextButton>(confirm).onPressed, isNotNull);
      expect(h.backend.calls('POST', transfer), isEmpty);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', transfer), hasLength(1));
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsOneWidget,
      );
      expect(find.text(l.pageRolesYou(l.pageRoleAdmin)), findsOneWidget);
      expect(find.text(l.pageRolesOwnerRow), findsOneWidget);
      await menu(t, name: 'Other admin');
      expect(transferMenu, findsNothing);
    },
  );
  testWidgets(
    'selected admin demoted or disappeared after typed confirmation, no transfer and review',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      await open(t, h);
      await type(t);
      h.backend.on('GET', roles, (_) => roster(candidateRole: 'EDITOR'));
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', transfer), isEmpty);
      expect(find.text(l.pageRolesReviewTitle), findsOneWidget);
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsNothing,
      );
    },
  );
  testWidgets(
    'current owner changed after typed confirmation, no transfer or extra roster probe',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      await open(t, h);
      await type(t);
      h.backend.on('GET', path, (_) => {...page(), 'ownerUserId': otherAdmin});
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', transfer), isEmpty);
      expect(h.backend.calls('GET', roles), hasLength(1));
      expect(find.text(l.pageRolesReviewTitle), findsOneWidget);
    },
  );
  testWidgets(
    'ambiguous transfer receipt read-only review, never automatic second transfer',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      h.backend.on(
        'POST',
        transfer,
        (_) => {...page(), 'ownerUserId': otherAdmin},
      );
      await open(t, h);
      await type(t);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesReviewTitle), findsOneWidget);
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsNothing,
      );
      h.backend.on('GET', path, (_) => {...page(), 'ownerUserId': candidateId});
      await t.tap(find.text(l.pageDetailRefresh));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesOwnerRow), findsOneWidget);
      expect(h.backend.calls('POST', transfer), hasLength(1));
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsNothing,
      );
    },
  );
  testWidgets(
    'exact transfer receipt separate failed roster read remains confirmed without fake roster',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      h.backend.on('POST', transfer, (_) {
        h.backend.on(
          'GET',
          path,
          (_) => {...page(), 'ownerUserId': candidateId},
        );
        h.backend.on(
          'GET',
          roles,
          (_) => FakeBackend.json({
            'error': {'code': 'UNAVAILABLE', 'message': 'Unavailable'},
          }, 503),
        );
        return {...page(), 'ownerUserId': candidateId};
      });
      await open(t, h);
      await type(t);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsOneWidget,
      );
      expect(find.text('Selected admin'), findsNothing);
      expect(find.text(l.actionRetry), findsOneWidget);
      expect(h.backend.calls('POST', transfer), hasLength(1));
    },
  );
  testWidgets(
    'old owner typed dialog retires private handle and cannot transfer under replacement',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      await open(t, h);
      await type(t);
      await replace(h);
      await t.pumpAndSettle();
      expect(typed, findsNothing);
      expect(confirm, findsNothing);
      expect(
        find.text(l.pageRolesTransferTitle('Selected admin')),
        findsNothing,
      );
      expect(h.backend.calls('POST', transfer), isEmpty);
      await t.tap(find.text(l.actionCancel));
      await t.pumpAndSettle();
      expect(find.text('Selected admin'), findsNothing);
    },
  );
  testWidgets(
    'same actor different page retires typed overlay without build-time notification error',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      final target = ValueNotifier(id);
      addTearDown(target.dispose);
      h.backend.on(
        'GET',
        '/api/v1/pages/$otherId',
        (_) => page(target: otherId, role: 'EDITOR'),
      );
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder(
          valueListenable: target,
          builder: (context, value, _) => PageRolesScreen(pageId: value),
        ),
      );
      await t.pumpAndSettle();
      await menu(t);
      await t.tap(transferMenu);
      await t.pumpAndSettle();
      await type(t);
      target.value = otherId;
      await t.pumpAndSettle();
      expect(typed, findsNothing);
      expect(confirm, findsNothing);
      expect(h.backend.calls('POST', transfer), isEmpty);
      await t.tap(find.text(l.actionCancel));
      await t.pumpAndSettle();
      expect(find.text('Selected admin'), findsNothing);
    },
  );
  testWidgets(
    'late old-owner successful transfer never adopted in replacement scope',
    (t) async {
      final h = await transferFixture();
      final l = await english();
      final delayed = Completer<http.Response>();
      h.backend.on('POST', transfer, (_) => delayed.future);
      await open(t, h);
      await type(t);
      await t.tap(confirm);
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', transfer), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      delayed.complete(
        FakeBackend.json({...page(), 'ownerUserId': candidateId}),
      );
      await t.pumpAndSettle();
      expect(
        find.text(l.pageRolesTransferConfirmed('Selected admin')),
        findsNothing,
      );
      expect(find.text('Selected admin'), findsNothing);
      expect(h.backend.calls('POST', transfer), hasLength(1));
    },
  );
}
