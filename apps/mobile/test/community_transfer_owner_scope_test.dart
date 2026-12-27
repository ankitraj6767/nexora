import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'community_member_roster_scope_test.dart'
    show roster, open, menu, member, page, members, userId, otherUser;
import 'community_settings_receipt_scope_test.dart' show ownerShell;
import 'community_shell_report_receipt_test.dart'
    show id, path, otherId, switchOwner;
import 'support/harness.dart';

const transfer = '$path/owner', handle = '@synthetic-member';
final action = find.byKey(const Key('community-transfer-ownership'));
final typed = find.byKey(const Key('community-transfer-handle'));
final confirm = find.byKey(const Key('community-transfer-confirm'));
Map<String, Object?> receipt({
  String owner = userId,
  String role = 'MODERATOR',
  String target = id,
}) => {...ownerShell(role: role, target: target), 'ownerId': owner};
Future<void> showTransfer(WidgetTester t, TestHarness h) async {
  await open(t, h);
  await menu(t, 'Synthetic member');
  await t.tap(action);
  await t.pumpAndSettle();
}

Future<void> type(WidgetTester t, String value) async {
  await t.enterText(typed, value);
  await t.pumpAndSettle();
}

void main() {
  test(
    'actual native200 newOwnerId and old owner moderator receipt; other states unconfirmed',
    () async {
      final h = await roster();
      final baseline = await h.services.communities.byIdExact(id);
      final target = (await h.services.communities.membersExact(
        id,
      )).items.single;
      h.backend.on('POST', transfer, (r) {
        expect(jsonDecode(r.body), {'newOwnerId': userId});
        expect(r.followRedirects, isFalse);
        return receipt();
      });
      final result = await h.services.communities.transferOwnershipExact(
        baseline,
        'u-me',
        target,
      );
      expect(result.ownerId, userId);
      expect(result.viewerRole, 'MODERATOR');
      for (final invalid in [
        receipt(owner: otherUser),
        receipt(role: 'OWNER'),
        receipt(target: otherId),
      ]) {
        h.backend.on('POST', transfer, (_) => invalid);
        await expectLater(
          h.services.communities.transferOwnershipExact(
            baseline,
            'u-me',
            target,
          ),
          throwsFormatException,
        );
      }
      h.backend.on('POST', transfer, (_) => FakeBackend.json(receipt(), 201));
      await expectLater(
        h.services.communities.transferOwnershipExact(baseline, 'u-me', target),
        throwsA(anything),
      );
      await expectLater(
        h.services.communities.transferOwnershipExact(
          baseline,
          'u-other',
          target,
        ),
        throwsFormatException,
      );
    },
  );
  testWidgets(
    'typed exact handle and current owner native receipt retire old owner controls',
    (t) async {
      final h = await roster();
      h.backend.on('POST', transfer, (r) {
        expect(jsonDecode(r.body), {'newOwnerId': userId});
        h.backend.on('GET', path, (_) => receipt());
        h.backend.on(
          'GET',
          members,
          (_) => page(items: [member(role: 'OWNER')]),
        );
        return receipt();
      });
      await showTransfer(t, h);
      final l = await english();
      expect(t.widget<FilledButton>(confirm).onPressed, isNull);
      await type(t, '$handle-extra');
      expect(t.widget<FilledButton>(confirm).onPressed, isNull);
      await type(t, '$handle ');
      expect(t.widget<FilledButton>(confirm).onPressed, isNull);
      await type(t, handle);
      expect(t.widget<FilledButton>(confirm).onPressed, isNotNull);
      expect(h.backend.calls('POST', transfer), isEmpty);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', transfer), hasLength(1));
      expect(find.text(l.communityMembersTransferConfirmed), findsOneWidget);
      expect(find.text(l.communityMembersRoleOwner), findsOneWidget);
      await menu(t, 'Synthetic member');
      expect(action, findsNothing);
    },
  );
  testWidgets(
    'generic current successor refusal no success, explicit review no replay',
    (t) async {
      final h = await roster();
      h.backend.on(
        'POST',
        transfer,
        (_) => FakeBackend.json({
          'error': {
            'code': 'VALIDATION_FAILED',
            'message': 'Choose an eligible active community member.',
            'details': [
              {
                'field': 'newOwnerId',
                'code': 'OWNER_NOT_ELIGIBLE',
                'message': 'Choose an eligible active community member.',
              },
            ],
          },
        }, 400),
      );
      await showTransfer(t, h);
      final l = await english();
      await type(t, handle);
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(find.text(l.communityMembersTransferNotEligible), findsOneWidget);
      expect(find.text(l.communityMembersTransferConfirmed), findsNothing);
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', transfer), hasLength(1));
    },
  );
  testWidgets(
    'fresh selected target membership changes before dispatch; no transfer',
    (t) async {
      final h = await roster();
      await showTransfer(t, h);
      final l = await english();
      await type(t, handle);
      h.backend.on(
        'GET',
        members,
        (_) => page(items: [member(role: 'MODERATOR')]),
      );
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(h.backend.calls('POST', transfer), isEmpty);
    },
  );
  testWidgets(
    'old owner typing modal retires immediately and no stale dispatch',
    (t) async {
      final h = await roster();
      await showTransfer(t, h);
      await type(t, handle);
      await switchOwner(h);
      await t.pumpAndSettle();
      expect(typed, findsNothing);
      expect(confirm, findsNothing);
      expect(h.backend.calls('POST', transfer), isEmpty);
    },
  );
  testWidgets(
    'quarantined current owner and nonowner do not receive transfer controls',
    (t) async {
      final h = await roster();
      h.backend.on('GET', path, (_) => {...ownerShell(), 'quarantined': true});
      await open(t, h);
      await menu(t, 'Synthetic member');
      expect(action, findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pumpAndSettle();
      final moderator = await roster(role: 'MODERATOR');
      await open(t, moderator);
      await menu(t, 'Synthetic member');
      expect(action, findsNothing);
    },
  );
  testWidgets(
    'late exact transfer response from retired scope cannot show success',
    (t) async {
      final h = await roster(), pending = Completer<Object?>();
      h.backend.on('POST', transfer, (_) => pending.future);
      await showTransfer(t, h);
      await type(t, handle);
      await t.tap(confirm);
      await t.pump();
      await t.pump(const Duration(milliseconds: 500));
      await t.pump();
      expect(h.backend.calls('POST', transfer), hasLength(1));
      await switchOwner(h);
      pending.complete(receipt());
      await t.pumpAndSettle();
      final l = await english();
      expect(find.text(l.communityMembersTransferConfirmed), findsNothing);
    },
  );

  testWidgets(
    'current visible moderator target is permitted for explicit typed review',
    (t) async {
      final h = await roster(rows: [member(role: 'MODERATOR')]);
      await showTransfer(t, h);
      await type(t, handle);
      expect(t.widget<FilledButton>(confirm).onPressed, isNotNull);
      expect(h.backend.calls('POST', transfer), isEmpty);
    },
  );
}
