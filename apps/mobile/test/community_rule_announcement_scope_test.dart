import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/models/community.dart';

import 'community_settings_receipt_scope_test.dart'
    show ownerShell, open, tapText;
import 'community_shell_report_receipt_test.dart'
    show id, path, fixture, switchOwner, otherId;
import 'support/harness.dart';

const ruleId = '00000000-0000-4000-8000-000000000991',
    newId = '00000000-0000-4000-8000-000000000992';
const rules = '$path/rules', announce = '$path/announcements';
Map<String, Object?> rule({
  String target = ruleId,
  int position = 3,
  String title = 'Synthetic rule',
  String? detail = 'Synthetic description',
}) => {
  'id': target,
  'sortOrder': position,
  'title': title,
  'description': detail,
};
Map<String, Object?> announcement({
  String target = id,
  String actor = 'u-me',
  String body = 'Synthetic announcement',
}) => {
  'id': newId,
  'communityId': target,
  'createdBy': actor,
  'createdByHandle': 'synthetic',
  'body': body,
  'createdAt': '2026-12-01T00:00:00Z',
  'postId': null,
  'pinnedUntil': null,
};
Future<TestHarness> ownerFixture() async {
  final h = await fixture(current: ownerShell());
  h.backend.on('GET', rules, (_) => [rule()]);
  return h;
}

Future<void> confirm(WidgetTester t, String label) async {
  final button = find.descendant(
    of: find.byType(AlertDialog),
    matching: find.text(label),
  );
  await t.tap(button);
  await t.pumpAndSettle();
}

void main() {
  test(
    'native rule create201 actual description/monotonic order, sparse edit200 clear, exact remove204',
    () async {
      final h = await ownerFixture();
      final current = await h.services.communities.rulesExact(id);
      h.backend.on('POST', rules, (r) {
        expect(jsonDecode(r.body), {
          'title': 'New rule',
          'description': 'New meaning',
        });
        return FakeBackend.json(
          rule(
            target: newId,
            position: 9,
            title: 'New rule',
            detail: 'New meaning',
          ),
          201,
        );
      });
      final created = await h.services.communities.addRuleExact(
        id,
        current,
        title: ' New rule ',
        description: ' New meaning ',
      );
      expect(created.position, 9);
      expect(created.detail, 'New meaning');
      h.backend.on(
        'POST',
        rules,
        (_) => FakeBackend.json(
          rule(
            target: newId,
            position: 2,
            title: 'New rule',
            detail: 'New meaning',
          ),
          201,
        ),
      );
      await expectLater(
        h.services.communities.addRuleExact(
          id,
          current,
          title: 'New rule',
          description: 'New meaning',
        ),
        throwsFormatException,
      );
      h.backend.on('PATCH', '$rules/$ruleId', (r) {
        expect(jsonDecode(r.body), {'description': ''});
        return rule(detail: null);
      });
      final edited = await h.services.communities.editRuleExact(
        id,
        current.single,
        title: 'Synthetic rule',
        description: '',
      );
      expect(edited.id, ruleId);
      expect(edited.position, 3);
      expect(edited.detail, isNull);
      h.backend.on(
        'PATCH',
        '$rules/$ruleId',
        (_) => rule(position: 4, detail: null),
      );
      await expectLater(
        h.services.communities.editRuleExact(
          id,
          current.single,
          title: 'Synthetic rule',
          description: '',
        ),
        throwsFormatException,
      );
      h.backend.on('DELETE', '$rules/$ruleId', (_) => http.Response('', 204));
      await h.services.communities.removeRuleExact(id, ruleId);
      h.backend.on('DELETE', '$rules/$ruleId', (_) => http.Response('{}', 204));
      await expectLater(
        h.services.communities.removeRuleExact(id, ruleId),
        throwsA(anything),
      );
      expect(CommunityRule.fromJson(rule()).position, 3);
      expect(CommunityRule.fromJson(rule()).detail, 'Synthetic description');
    },
  );
  test(
    'announcement native201 exact current target/author/body and no invented post/pin',
    () async {
      final h = await ownerFixture();
      h.backend.on('POST', announce, (r) {
        expect(jsonDecode(r.body), {'body': 'Synthetic announcement'});
        return FakeBackend.json(announcement(), 201);
      });
      final created = await h.services.communities.postAnnouncementExact(
        id,
        'u-me',
        ' Synthetic announcement ',
      );
      expect(created.id, newId);
      expect(created.authorId, 'u-me');
      h.backend.on(
        'POST',
        announce,
        (_) => FakeBackend.json(announcement(target: otherId), 201),
      );
      await expectLater(
        h.services.communities.postAnnouncementExact(
          id,
          'u-me',
          'Synthetic announcement',
        ),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        announce,
        (_) => FakeBackend.json(announcement(actor: 'u-other'), 201),
      );
      await expectLater(
        h.services.communities.postAnnouncementExact(
          id,
          'u-me',
          'Synthetic announcement',
        ),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        announce,
        (_) => FakeBackend.json({...announcement(), 'postId': ruleId}, 201),
      );
      await expectLater(
        h.services.communities.postAnnouncementExact(
          id,
          'u-me',
          'Synthetic announcement',
        ),
        throwsFormatException,
      );
    },
  );
  testWidgets(
    'actual add rule sends description, exact selected reload on receipt',
    (t) async {
      final h = await ownerFixture();
      h.backend.on('POST', rules, (r) {
        expect(jsonDecode(r.body), {
          'title': 'New rule',
          'description': 'New description',
        });
        final added = rule(
          target: newId,
          position: 5,
          title: 'New rule',
          detail: 'New description',
        );
        h.backend.on('GET', rules, (_) => [rule(), added]);
        return FakeBackend.json(added, 201);
      });
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsAddRule);
      await t.enterText(find.byType(TextField).at(0), 'New rule');
      await t.enterText(find.byType(TextField).at(1), 'New description');
      await confirm(t, l.communitySettingsAdd);
      await t.scrollUntilVisible(find.text('New rule'), 200);
      expect(find.text('New description'), findsOneWidget);
      expect(h.backend.calls('POST', rules), hasLength(1));
    },
  );
  testWidgets(
    'current rule edit clears description; new current stable order shown',
    (t) async {
      final h = await ownerFixture();
      h.backend.on('PATCH', '$rules/$ruleId', (r) {
        expect(jsonDecode(r.body), {'description': ''});
        h.backend.on('GET', rules, (_) => [rule(detail: null)]);
        return rule(detail: null);
      });
      await open(t, h);
      final l = await english();
      await tapText(t, 'Synthetic rule');
      expect(find.text(l.communitySettingsEditRule), findsOneWidget);
      await t.enterText(find.byType(TextField).at(1), '');
      await confirm(t, l.actionSave);
      await t.scrollUntilVisible(find.text('Synthetic rule'), 200);
      expect(find.text('Synthetic description'), findsNothing);
      expect(h.backend.calls('PATCH', '$rules/$ruleId'), hasLength(1));
    },
  );
  testWidgets('replacement rule list blocks stale edit before dispatch', (
    t,
  ) async {
    final h = await ownerFixture();
    await open(t, h);
    final l = await english();
    await tapText(t, 'Synthetic rule');
    await t.enterText(find.byType(TextField).at(0), 'Changed title');
    h.backend.on('GET', rules, (_) => [rule(title: 'Other current title')]);
    await confirm(t, l.actionSave);
    expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
    expect(h.backend.calls('PATCH', '$rules/$ruleId'), isEmpty);
  });
  testWidgets(
    'announcement mismatch requires review, never success or resend',
    (t) async {
      final h = await ownerFixture();
      h.backend.on(
        'POST',
        announce,
        (_) => FakeBackend.json(announcement(actor: 'u-other'), 201),
      );
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsPostAnnouncement);
      await t.enterText(find.byType(TextField), 'Synthetic announcement');
      await confirm(t, l.actionPost);
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(find.text(l.communitySettingsAnnouncementPosted), findsNothing);
      await tapText(t, l.actionRetry);
      expect(h.backend.calls('POST', announce), hasLength(1));
    },
  );
  testWidgets('old owner announcement dialog retires and dispatches nothing', (
    t,
  ) async {
    final h = await ownerFixture();
    await open(t, h);
    final l = await english();
    await tapText(t, l.communitySettingsPostAnnouncement);
    await t.enterText(find.byType(TextField), 'Private synthetic draft');
    await switchOwner(h);
    await t.pumpAndSettle();
    expect(find.byType(TextField), findsNothing);
    expect(find.text(l.actionPost), findsNothing);
    expect(h.backend.calls('POST', announce), isEmpty);
  });

  testWidgets(
    'confirmed description input survives dialog exit and exact sparse owner receipt',
    (t) async {
      final h = await ownerFixture();
      h.backend.on('PATCH', path, (r) {
        expect(jsonDecode(r.body), {'description': 'New description'});
        return ownerShell(description: 'New description');
      });
      await open(t, h);
      final l = await english();
      await tapText(t, l.communitySettingsDescription);
      await t.enterText(find.byType(TextField), 'New description');
      await confirm(t, l.actionSave);
      expect(find.text('New description'), findsOneWidget);
      expect(h.backend.calls('PATCH', path), hasLength(1));
    },
  );
  testWidgets(
    'exact owner rule removal204, remaining rule numbers are unchanged',
    (t) async {
      final h = await ownerFixture();
      h.backend.on(
        'GET',
        rules,
        (_) => [
          rule(),
          rule(target: newId, position: 9, title: 'Remaining rule'),
        ],
      );
      h.backend.on('DELETE', '$rules/$ruleId', (_) {
        h.backend.on(
          'GET',
          rules,
          (_) => [rule(target: newId, position: 9, title: 'Remaining rule')],
        );
        return http.Response('', 204);
      });
      await open(t, h);
      final l = await english();
      final row = find.ancestor(
        of: find.text('Synthetic rule'),
        matching: find.byType(ListTile),
      );
      await t.scrollUntilVisible(row, 200);
      await t.ensureVisible(row);
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(of: row, matching: find.byTooltip(l.actionRemove)),
      );
      await t.pumpAndSettle();
      await confirm(t, l.actionRemove);
      await t.scrollUntilVisible(find.text('Remaining rule'), 200);
      expect(find.text('Synthetic rule'), findsNothing);
      expect(find.text('9'), findsOneWidget);
      expect(h.backend.calls('DELETE', '$rules/$ruleId'), hasLength(1));
    },
  );
}
