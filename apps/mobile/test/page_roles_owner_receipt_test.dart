import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_roles_screen.dart';
import 'page_detail_owner_receipt_test.dart'
    show id, path, page, fixture, replace;
import 'support/harness.dart';

final roles = '$path/roles';
const memberId = 'u-role-editor',
    ownerId = 'u-page-owner',
    newId = 'u-new-role';
Map<String, Object?> member(String user, String role, String name) => {
  'userId': user,
  'role': role,
  'displayName': name,
  'handle': user,
  'grantedBy': ownerId,
  'since': '2026-12-01T00:00:00Z',
};
List<Map<String, Object?>> roster({
  String role = 'EDITOR',
  bool include = true,
}) => [
  member('u-me', 'ADMIN', 'Current admin'),
  member(ownerId, 'ADMIN', 'Page owner'),
  if (include) member(memberId, role, 'Role editor'),
];
Future<TestHarness> roleFixture({String? role = 'ADMIN'}) async {
  final h = await fixture(
    current: {
      ...page(role: role),
      'ownerUserId': ownerId,
    },
  );
  h.backend.on('GET', roles, (_) => roster());
  return h;
}

Future<void> openManage(WidgetTester t) async {
  final l = await english();
  await t.tap(find.byTooltip(l.pageRolesManage('Role editor')));
  await t.pumpAndSettle();
}

Future<void> chooseAnalyst(WidgetTester t) async {
  final l = await english();
  await openManage(t);
  await t.tap(find.text(l.pageRolesChange));
  await t.pumpAndSettle();
  await t.tap(find.widgetWithText(RadioListTile<String>, l.pageRoleAnalyst));
  await t.pumpAndSettle();
}

void main() {
  test(
    'actual bounded roster, exact role assignment200 selected row, exact remove204 empty',
    () async {
      final h = await roleFixture();
      final list = await h.services.pages.members(id);
      expect(list.length, 3);
      expect(list.last.since, DateTime.utc(2026, 12, 1));
      for (final invalid in [
        {'items': roster()},
        [...roster(), roster().first],
        [member('other', 'UNKNOWN', 'Wrong')],
        [
          {...member('other', 'ADMIN', 'Wrong')}..remove('since'),
        ],
      ]) {
        h.backend.on('GET', roles, (_) => invalid);
        await expectLater(
          h.services.pages.members(id),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on('POST', roles, (r) {
        expect(jsonDecode(r.body), {'userId': memberId, 'role': 'ANALYST'});
        return roster(role: 'ANALYST');
      });
      expect(
        (await h.services.pages.assignRole(
          id,
          userId: memberId,
          role: 'ANALYST',
        )).last.role,
        'ANALYST',
      );
      for (final invalid in [roster(), roster(include: false)]) {
        h.backend.on('POST', roles, (_) => invalid);
        await expectLater(
          h.services.pages.assignRole(id, userId: memberId, role: 'ANALYST'),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on('DELETE', '$roles/$memberId', (_) => http.Response('', 204));
      await h.services.pages.revokeRole(id, memberId);
      h.backend.on(
        'DELETE',
        '$roles/$memberId',
        (_) => http.Response('not empty', 204),
      );
      await expectLater(
        h.services.pages.revokeRole(id, memberId),
        throwsA(anything),
      );
      h.backend.on(
        'DELETE',
        '$roles/$memberId',
        (_) => FakeBackend.json({}, 200),
      );
      await expectLater(
        h.services.pages.revokeRole(id, memberId),
        throwsA(anything),
      );
    },
  );
  testWidgets(
    'non-admin deep link no private roster read, owner and self protected on exact admin list',
    (t) async {
      final h = await roleFixture(role: 'EDITOR');
      final l = await english();
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesAdminOnly), findsOneWidget);
      expect(h.backend.calls('GET', roles), isEmpty);
      h.backend.on('GET', path, (_) => {...page(), 'ownerUserId': ownerId});
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesBounded), findsOneWidget);
      expect(find.text(l.pageRolesOwnerRow), findsOneWidget);
      for (final tip in [
        l.pageRolesCannotChangeSelf,
        l.pageRolesCannotChangeOwner,
      ]) {
        final button = t.widget<IconButton>(
          find.ancestor(
            of: find.byTooltip(tip),
            matching: find.byType(IconButton),
          ),
        );
        expect(button.onPressed, isNull);
      }
      expect(h.backend.calls('GET', roles), hasLength(1));
    },
  );
  testWidgets(
    'selected role change requires explicit confirmation and exact returned desired row',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      h.backend.on('POST', roles, (r) {
        expect(jsonDecode(r.body), {'userId': memberId, 'role': 'ANALYST'});
        return roster(role: 'ANALYST');
      });
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await chooseAnalyst(t);
      expect(h.backend.calls('POST', roles), isEmpty);
      expect(
        find.text(l.pageRolesGrantConfirm('Role editor', l.pageRoleAnalyst)),
        findsOneWidget,
      );
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', roles), hasLength(1));
      expect(
        find.text(l.pageRolesGranted('Role editor', l.pageRoleAnalyst)),
        findsOneWidget,
      );
    },
  );
  testWidgets(
    'selected role changed or disappeared before write requires current review, no write',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await chooseAnalyst(t);
      h.backend.on('GET', roles, (_) => roster(include: false));
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesReviewTitle), findsOneWidget);
      expect(find.text('Role editor'), findsNothing);
      expect(h.backend.calls('POST', roles), isEmpty);
      await t.tap(find.text(l.pageDetailRefresh));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesBounded), findsOneWidget);
      expect(find.text('Role editor'), findsNothing);
    },
  );
  testWidgets(
    'filtered target missing from role receipt stays review-only, no replay or fake grant',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      h.backend.on('POST', roles, (_) => roster(include: false));
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await chooseAnalyst(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesReviewTitle), findsOneWidget);
      expect(
        find.text(l.pageRolesGranted('Role editor', l.pageRoleAnalyst)),
        findsNothing,
      );
      h.backend.on('GET', roles, (_) => roster(role: 'ANALYST'));
      await t.tap(find.text(l.pageDetailRefresh));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', roles), hasLength(1));
      expect(find.text('Role editor'), findsOneWidget);
    },
  );
  testWidgets(
    'exact removal 204 then independent roster read fails, no guessed row or second delete',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      h.backend.on('DELETE', '$roles/$memberId', (_) {
        h.backend.on('GET', roles, (_) => FakeBackend.json({}, 503));
        return http.Response('', 204);
      });
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await openManage(t);
      await t.tap(find.text(l.pageRolesRemove));
      await t.pumpAndSettle();
      await t.tap(find.text(l.actionRemove));
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', '$roles/$memberId'), hasLength(1));
      expect(find.text('Role editor'), findsNothing);
      expect(find.text(l.pageRolesRemoved('Role editor')), findsOneWidget);
      expect(find.text(l.actionRetry), findsOneWidget);
    },
  );
  testWidgets(
    'old owner role modal selection retires name and cannot dispatch as replacement',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await chooseAnalyst(t);
      expect(
        find.text(l.pageRolesGrantConfirm('Role editor', l.pageRoleAnalyst)),
        findsOneWidget,
      );
      await replace(h);
      await t.pumpAndSettle();
      expect(
        find.text(l.pageRolesGrantConfirm('Role editor', l.pageRoleAnalyst)),
        findsNothing,
      );
      expect(find.text(l.actionConfirm), findsNothing);
      expect(h.backend.calls('POST', roles), isEmpty);
      await t.tap(find.text(l.actionCancel));
      await t.pumpAndSettle();
      expect(find.text('Role editor'), findsNothing);
      expect(h.backend.calls('POST', roles), isEmpty);
    },
  );
  testWidgets(
    'late previous owner exact grant never appears in replacement roster',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      final delayed = Completer<http.Response>();
      h.backend.on('POST', roles, (_) => delayed.future);
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await chooseAnalyst(t);
      await t.tap(find.text(l.actionConfirm));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('POST', roles), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(roster(role: 'ANALYST')));
      await t.pumpAndSettle();
      expect(find.text('Role editor'), findsNothing);
      expect(
        find.text(l.pageRolesGranted('Role editor', l.pageRoleAnalyst)),
        findsNothing,
      );
      expect(h.backend.calls('POST', roles), hasLength(1));
    },
  );
  testWidgets(
    'add picker explicit grant-or-change confirmation, not presumed new because bounded roster',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      h.backend.on(
        'GET',
        '/api/v1/search/users/suggest',
        (_) => [
          {
            'kind': 'USER',
            'id': newId,
            'title': 'New candidate',
            'handle': 'candidate',
            'verified': false,
          },
        ],
      );
      h.backend.on('POST', roles, (r) {
        expect(jsonDecode(r.body), {'userId': newId, 'role': 'EDITOR'});
        return [...roster(), member(newId, 'EDITOR', 'New candidate')];
      });
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.text(l.pageRolesAdd));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'candidate');
      await t.pump(const Duration(milliseconds: 350));
      await t.pumpAndSettle();
      await t.tap(find.text('New candidate'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(RadioListTile<String>, l.pageRoleEditor));
      await t.pumpAndSettle();
      expect(find.text(l.pageRolesGrantMayChange), findsOneWidget);
      expect(h.backend.calls('POST', roles), isEmpty);
      await t.tap(find.text(l.actionConfirm));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', roles), hasLength(1));
      expect(find.text('New candidate'), findsOneWidget);
    },
  );
  testWidgets(
    'picker previous owner search retires private suggestions and blocks selection',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      h.backend.on(
        'GET',
        '/api/v1/search/users/suggest',
        (_) => [
          {
            'kind': 'USER',
            'id': newId,
            'title': 'Previous private candidate',
            'handle': 'candidate',
            'verified': false,
          },
        ],
      );
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pumpAndSettle();
      await t.tap(find.text(l.pageRolesAdd));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'candidate');
      await t.pump(const Duration(milliseconds: 350));
      await t.pumpAndSettle();
      expect(find.text('Previous private candidate'), findsOneWidget);
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Previous private candidate'), findsNothing);
      expect(t.widget<TextField>(find.byType(TextField)).enabled, isFalse);
      expect(h.backend.calls('POST', roles), isEmpty);
    },
  );

  testWidgets(
    'late old account roster response retires and cannot show previous member names',
    (t) async {
      final h = await roleFixture();
      final l = await english();
      final delayed = Completer<http.Response>();
      h.backend.on('GET', roles, (_) => delayed.future);
      await pumpScreen(t, h, const PageRolesScreen(pageId: id));
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      expect(h.backend.calls('GET', roles), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      delayed.complete(FakeBackend.json(roster()));
      await t.pumpAndSettle();
      expect(find.text('Role editor'), findsNothing);
      expect(find.text(l.pageRolesAdminOnly), findsOneWidget);
      expect(h.backend.calls('GET', roles), hasLength(1));
    },
  );
}
