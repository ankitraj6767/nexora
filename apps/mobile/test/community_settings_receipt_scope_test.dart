import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_settings_screen.dart';

import 'community_shell_report_receipt_test.dart'
    show id, otherId, path, shell, fixture, switchOwner;
import 'support/harness.dart';

Map<String, Object?> ownerShell({
  String? description = 'Synthetic shell description',
  String visibility = 'PUBLIC',
  bool approval = false,
  bool postsReviewed = false,
  String target = id,
  String role = 'OWNER',
}) => {
  ...shell(owner: 'u-me', role: role, target: target, visibility: visibility),
  'description': description,
  'approvalRequired': approval,
  'postApprovalRequired': postsReviewed,
};
Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunitySettingsScreen(communityId: id));
  await t.pumpAndSettle();
}

Future<void> tapText(WidgetTester t, String text) async {
  final finder = find.text(text);
  if (find.byType(Scrollable).evaluate().isNotEmpty) {
    await t.scrollUntilVisible(finder, 200);
  }
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
  expect(finder.hitTestable(), findsOneWidget);
  await t.tap(finder);
  await t.pumpAndSettle();
}

void main() {
  test(
    'exact selected sparse owner receipt and forced private approval, strict 204 close',
    () async {
      final h = await fixture(current: ownerShell());
      final baseline = await h.services.communities.byIdExact(id);
      h.backend.on('PATCH', path, (r) {
        expect(jsonDecode(r.body), {'visibility': 'PRIVATE'});
        return ownerShell(visibility: 'PRIVATE', approval: true);
      });
      expect(
        (await h.services.communities.updateSettingsExact(baseline, 'u-me', {
          'visibility': 'PRIVATE',
        })).approvalRequired,
        isTrue,
      );
      h.backend.on(
        'PATCH',
        path,
        (_) => ownerShell(visibility: 'PRIVATE', approval: false),
      );
      await expectLater(
        h.services.communities.updateSettingsExact(baseline, 'u-me', {
          'visibility': 'PRIVATE',
        }),
        throwsFormatException,
      );
      h.backend.on('PATCH', path, (_) => ownerShell(target: otherId));
      await expectLater(
        h.services.communities.updateSettingsExact(baseline, 'u-me', {
          'postApprovalRequired': true,
        }),
        throwsFormatException,
      );
      h.backend.on(
        'PATCH',
        path,
        (_) => FakeBackend.json(ownerShell(postsReviewed: true), 201),
      );
      await expectLater(
        h.services.communities.updateSettingsExact(baseline, 'u-me', {
          'postApprovalRequired': true,
        }),
        throwsA(anything),
      );
      await expectLater(
        h.services.communities.updateSettingsExact(baseline, 'u-other', {
          'postApprovalRequired': true,
        }),
        throwsFormatException,
      );
      h.backend.on('DELETE', path, (_) => http.Response('', 204));
      await h.services.communities.deleteSettingsExact(id);
      h.backend.on('DELETE', path, (_) => http.Response('{}', 204));
      await expectLater(
        h.services.communities.deleteSettingsExact(id),
        throwsA(anything),
      );
    },
  );
  testWidgets('nonowner shell never exposes owner settings or reads rules', (
    t,
  ) async {
    final h = await fixture(current: ownerShell(role: 'MODERATOR'));
    await open(t, h);
    final l = await english();
    expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
    expect(find.text(l.communitySettingsDescription), findsNothing);
    expect(h.backend.calls('GET', '$path/rules'), isEmpty);
  });
  testWidgets('rules dependency unknown is not an empty list', (t) async {
    final h = await fixture(current: ownerShell());
    h.backend.on('GET', '$path/rules', (_) => http.Response('{}', 503));
    await open(t, h);
    final l = await english();
    await t.scrollUntilVisible(
      find.text(l.communitySettingsRulesUnavailable),
      300,
    );
    expect(find.text(l.communitySettingsRulesUnavailable), findsOneWidget);
    final tile = t.widget<ListTile>(
      find.ancestor(
        of: find.text(l.communitySettingsAddRule),
        matching: find.byType(ListTile),
      ),
    );
    expect(tile.onTap, isNull);
  });
  testWidgets(
    'explicit sparse toggle, malformed receipt locks review and does not replay',
    (t) async {
      final h = await fixture(current: ownerShell());
      h.backend.on('PATCH', path, (r) {
        expect(jsonDecode(r.body), {'postApprovalRequired': true});
        return ownerShell(postsReviewed: false);
      });
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsReviewPosts);
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(find.text(l.communitySettingsReviewPosts), findsNothing);
      expect(h.backend.calls('PATCH', path), hasLength(1));
      await tapText(t, l.actionRetry);
      expect(h.backend.calls('PATCH', path), hasLength(1));
    },
  );
  testWidgets('old owner description dialog is retired before dispatch', (
    t,
  ) async {
    final h = await fixture(current: ownerShell());
    await open(t, h);
    final l = await english();
    await tapText(t, l.communitySettingsDescription);
    expect(find.byType(TextField), findsOneWidget);
    await t.enterText(find.byType(TextField), 'Synthetic draft');
    await switchOwner(h);
    await t.pumpAndSettle();
    expect(find.byType(TextField), findsNothing);
    expect(find.text(l.actionSave), findsNothing);
    expect(h.backend.calls('PATCH', path), isEmpty);
  });
  testWidgets('changed fresh owner baseline retires before PATCH', (t) async {
    final h = await fixture(current: ownerShell());
    await open(t, h);
    h.backend.on(
      'GET',
      path,
      (_) => ownerShell(description: 'New current description'),
    );
    final l = await english();
    await tapText(t, l.communitySettingsReviewPosts);
    expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
    expect(h.backend.calls('PATCH', path), isEmpty);
  });
  testWidgets('late PATCH from previous owner cannot adopt response', (
    t,
  ) async {
    final h = await fixture(current: ownerShell());
    final pending = Completer<Object?>();
    h.backend.on('PATCH', path, (_) => pending.future);
    await open(t, h);
    final l = await english();
    final tile = find.text(l.communitySettingsReviewPosts);
    await t.scrollUntilVisible(tile, 200);
    await t.ensureVisible(tile);
    await t.pumpAndSettle();
    expect(tile.hitTestable(), findsOneWidget);
    await t.tap(tile);
    await t.pump();
    expect(h.backend.calls('PATCH', path), hasLength(1));
    await switchOwner(h);
    pending.complete(ownerShell(postsReviewed: true));
    await t.pumpAndSettle();
    expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
    expect(find.text(l.communitySettingsReviewPosts), findsNothing);
  });

  testWidgets(
    'restricted approval remains editable and confirmed 200 updates exact value',
    (t) async {
      final h = await fixture(
        current: ownerShell(visibility: 'RESTRICTED', approval: true),
      );
      h.backend.on('PATCH', path, (r) {
        expect(jsonDecode(r.body), {'approvalRequired': false});
        return ownerShell(visibility: 'RESTRICTED', approval: false);
      });
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsReviewJoins);
      final tile = t.widget<SwitchListTile>(
        find.widgetWithText(SwitchListTile, l.communitySettingsReviewJoins),
      );
      expect(tile.value, isFalse);
      expect(tile.onChanged, isNotNull);
      expect(h.backend.calls('PATCH', path), hasLength(1));
    },
  );
  testWidgets(
    'ambiguous close requires read-only review without deletion success',
    (t) async {
      final h = await fixture(current: ownerShell());
      h.backend.on('DELETE', path, (_) => http.Response('{}', 200));
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsDeleteCommunity);
      expect(find.text(l.communitySettingsDeleteTitle), findsOneWidget);
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionDelete),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(find.text(l.communitySettingsDeleted), findsNothing);
      await tapText(t, l.actionRetry);
      expect(h.backend.calls('DELETE', path), hasLength(1));
    },
  );
}
