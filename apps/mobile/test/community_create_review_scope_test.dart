import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_create_screen.dart';
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/models/community.dart';

import 'community_settings_receipt_scope_test.dart' show ownerShell;
import 'community_shell_report_receipt_test.dart'
    show id, fixture, switchOwner, shell;
import 'support/harness.dart';

const create = '/api/v1/communities',
    review = '$create/by-slug/synthetic-community';
const marker = 'nx_community_create_review';
Map<String, Object?> draft({
  String visibility = 'RESTRICTED',
  bool approval = false,
}) => {
  'name': 'Synthetic community',
  'slug': 'synthetic-community',
  'description': 'Synthetic description',
  'visibility': visibility,
  'approvalRequired': approval,
  'postApprovalRequired': false,
  'memberInviteEnabled': true,
};
Map<String, Object?> created({
  String visibility = 'RESTRICTED',
  bool approval = false,
  String owner = 'u-me',
}) => {
  ...ownerShell(
    description: 'Synthetic description',
    visibility: visibility,
    approval: approval,
  ),
  'ownerId': owner,
  'memberCount': 1,
  'postCount': 0,
};
Future<TestHarness> harness() async {
  final h = TestHarness();
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunityCreateScreen());
  await t.pumpAndSettle();
}

Future<void> fill(WidgetTester t) async {
  final fields = find.byType(TextFormField);
  await t.enterText(fields.at(0), 'Synthetic community');
  await t.enterText(fields.at(2), 'Synthetic description');
  await t.pumpAndSettle();
}

Future<void> selectRestricted(WidgetTester t) async {
  final l = await english(),
      option = find.text(
        (await english()).communitySettingsVisibilityRestricted,
      );
  await t.scrollUntilVisible(
    option,
    150,
    scrollable: find
        .byWidgetPredicate(
          (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
        )
        .first,
  );
  await t.ensureVisible(option);
  await t.pumpAndSettle();
  await t.tap(option);
  await t.pumpAndSettle();
  final toggle = find.widgetWithText(
    SwitchListTile,
    l.communitySettingsReviewJoins,
  );
  await t.scrollUntilVisible(
    toggle,
    150,
    scrollable: find
        .byWidgetPredicate(
          (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
        )
        .first,
  );
  await t.ensureVisible(toggle);
  await t.pumpAndSettle();
  final w = t.widget<SwitchListTile>(toggle);
  expect(w.value, isFalse);
  expect(w.onChanged, isNotNull);
}

Future<void> submit(WidgetTester t, {bool settle = true}) async {
  final l = await english();
  await t.tap(find.widgetWithText(FilledButton, l.communityCreateSubmit));
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
  }
}

void main() {
  test(
    'restricted join requirement uses server approval; PRIVATE forced only',
    () {
      expect(
        Community.fromJson(shell(visibility: 'RESTRICTED')).joinNeedsApproval,
        isTrue,
      );
      expect(
        Community.fromJson({
          ...shell(visibility: 'RESTRICTED'),
          'approvalRequired': false,
        }).joinNeedsApproval,
        isFalse,
      );
      expect(
        Community.fromJson({
          ...shell(visibility: 'PRIVATE', role: 'MEMBER'),
          'approvalRequired': false,
        }).joinNeedsApproval,
        isTrue,
      );
    },
  );
  test(
    'exact native201 selected current owner, draft flags and no fake success',
    () async {
      final h = await harness();
      h.backend.on('POST', create, (r) {
        expect(jsonDecode(r.body), draft());
        return FakeBackend.json(created(), 201);
      });
      final receipt = await h.services.communities.createExact('u-me', draft());
      expect(receipt.id, id);
      expect(receipt.joinNeedsApproval, isFalse);
      h.backend.on(
        'POST',
        create,
        (_) => FakeBackend.json(created(owner: 'u-other'), 201),
      );
      await expectLater(
        h.services.communities.createExact('u-me', draft()),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        create,
        (_) => FakeBackend.json(created(approval: true), 201),
      );
      await expectLater(
        h.services.communities.createExact('u-me', draft()),
        throwsFormatException,
      );
      h.backend.on('POST', create, (_) => FakeBackend.json(created(), 200));
      await expectLater(
        h.services.communities.createExact('u-me', draft()),
        throwsA(anything),
      );
      await expectLater(
        h.services.communities.createExact(
          'u-me',
          draft(visibility: 'PRIVATE'),
        ),
        throwsFormatException,
      );
    },
  );
  test(
    'encrypted review marker single own attempt and exact clearing',
    () async {
      final h = await harness(), store = h.services.store;
      final g = store.privatePageGeneration;
      expect(
        await store.reserveCommunityCreateReview(
          'attempt',
          draft(),
          viewerId: 'u-me',
          generation: g,
        ),
        isTrue,
      );
      expect(await store.readCommunityCreateReview('u-other'), isNull);
      expect(
        (await store.readCommunityCreateReview('u-me'))?['payload'],
        draft(),
      );
      expect(
        await store.reserveCommunityCreateReview(
          'other',
          draft(),
          viewerId: 'u-me',
          generation: g,
        ),
        isFalse,
      );
      expect(
        await store.clearCommunityCreateReview(
          'wrong',
          viewerId: 'u-me',
          generation: g,
        ),
        isFalse,
      );
      expect(
        await store.clearCommunityCreateReview(
          'attempt',
          viewerId: 'u-me',
          generation: g,
        ),
        isTrue,
      );
      expect(await store.readCommunityCreateReview('u-me'), isNull);
      await store.clearCachedPrivatePages();
      expect(
        await store.reserveCommunityCreateReview(
          'stale',
          draft(),
          viewerId: 'u-me',
          generation: g,
        ),
        isFalse,
      );
    },
  );
  testWidgets(
    'restricted create actual explicit receipt clears own attempt and routes',
    (t) async {
      final h = await harness();
      h.backend.on('POST', create, (r) {
        expect(jsonDecode(r.body), draft());
        return FakeBackend.json(created(), 201);
      });
      await open(t, h);
      await fill(t);
      await selectRestricted(t);
      await submit(t);
      expect(h.backend.calls('POST', create), hasLength(1));
      expect(h.storage.containsKey(marker), isFalse);
      expect(find.text('route:/c/$id'), findsOneWidget);
    },
  );
  testWidgets(
    'private forces approval; switching to restricted allows explicit false',
    (t) async {
      final h = await harness();
      await open(t, h);
      final l = await english();
      final private = find.text(l.communitySettingsVisibilityPrivate);
      await t.scrollUntilVisible(
        private,
        150,
        scrollable: find
            .byWidgetPredicate(
              (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
            )
            .first,
      );
      await t.ensureVisible(private);
      await t.pumpAndSettle();
      await t.tap(private);
      await t.pumpAndSettle();
      final joins = find.widgetWithText(
        SwitchListTile,
        l.communitySettingsReviewJoins,
      );
      await t.ensureVisible(joins);
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(joins).value, isTrue);
      expect(t.widget<SwitchListTile>(joins).onChanged, isNull);
      final restricted = find.text(l.communitySettingsVisibilityRestricted);
      await t.ensureVisible(restricted);
      await t.pumpAndSettle();
      await t.tap(restricted);
      await t.pumpAndSettle();
      await t.ensureVisible(joins);
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(joins).onChanged, isNotNull);
      await t.tap(joins);
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(joins).value, isFalse);
    },
  );
  testWidgets(
    'ambiguous creation survives reopen, slug404 not failure and no resend',
    (t) async {
      final h = await harness();
      h.backend.on('POST', create, (_) => http.Response('{}', 503));
      h.backend.on('GET', review, (_) => http.Response('{}', 404));
      await open(t, h);
      await fill(t);
      await selectRestricted(t);
      await submit(t);
      final l = await english();
      expect(h.storage.containsKey(marker), isTrue);
      expect(find.text(l.communityCreateReviewRequired), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pumpAndSettle();
      await open(t, h);
      expect(find.text(l.communityCreateReviewRequired), findsOneWidget);
      expect(find.text('Synthetic community'), findsOneWidget);
      final submitButton = t.widget<FilledButton>(
        find.widgetWithText(FilledButton, l.communityCreateSubmit),
      );
      expect(submitButton.onPressed, isNull);
      await t.tap(find.text(l.communityCreateReviewServer));
      await t.pumpAndSettle();
      expect(find.text(l.communityCreateCurrentUnknown), findsOneWidget);
      expect(h.backend.calls('POST', create), hasLength(1));
      expect(h.storage.containsKey(marker), isTrue);
    },
  );
  testWidgets(
    'old account late creation response cannot show success or draft',
    (t) async {
      final h = await harness(), result = Completer<Object?>();
      h.backend.on('POST', create, (_) => result.future);
      await open(t, h);
      await fill(t);
      await selectRestricted(t);
      await submit(t, settle: false);
      await t.pump();
      expect(h.backend.calls('POST', create), hasLength(1));
      await switchOwner(h);
      result.complete(FakeBackend.json(created(), 201));
      await t.pumpAndSettle();
      final l = await english();
      expect(find.text('Synthetic community'), findsNothing);
      expect(find.text(l.communityCreateCreated), findsNothing);
      expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
    },
  );
  testWidgets('restricted immediate membership detail shows Join not ask', (
    t,
  ) async {
    final h = await fixture(
      current: {
        ...shell(visibility: 'RESTRICTED', canRead: false),
        'approvalRequired': false,
      },
    );
    await pumpScreen(t, h, const CommunityDetailScreen(communityId: id));
    await t.pumpAndSettle();
    final l = await english();
    expect(find.text(l.actionJoin), findsOneWidget);
    expect(find.text(l.communityDetailAskToJoin), findsNothing);
  });

  testWidgets(
    'malformed encrypted marker refuses dispatch, truthful retry only',
    (t) async {
      final h = await harness();
      h.storage[marker] = '{"reviewOnly":true}';
      await open(t, h);
      final l = await english();
      expect(find.text(l.communityCreateDraftUnavailable), findsOneWidget);
      final button = t.widget<FilledButton>(
        find.widgetWithText(FilledButton, l.communityCreateSubmit),
      );
      expect(button.onPressed, isNull);
      expect(h.backend.calls('POST', create), isEmpty);
    },
  );
  testWidgets(
    'explicit discard keeps draft, does not claim or send a new create',
    (t) async {
      final h = await harness();
      await h.services.store.reserveCommunityCreateReview(
        'fixture-attempt',
        draft(),
        viewerId: 'u-me',
        generation: h.services.store.privatePageGeneration,
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.text(l.communityCreateDiscardReview));
      await t.pumpAndSettle();
      final confirm = find.descendant(
        of: find.byType(AlertDialog),
        matching: find.widgetWithText(
          TextButton,
          l.communityCreateDiscardReview,
        ),
      );
      await t.tap(confirm);
      await t.pumpAndSettle();
      expect(find.text(l.communityCreateReviewRequired), findsNothing);
      expect(h.storage.containsKey(marker), isFalse);
      expect(find.text('Synthetic community'), findsOneWidget);
      expect(h.backend.calls('POST', create), isEmpty);
    },
  );
  testWidgets(
    'current own slug review can open current community but not certify prior attempt',
    (t) async {
      final h = await harness();
      await h.services.store.reserveCommunityCreateReview(
        'fixture-attempt',
        draft(),
        viewerId: 'u-me',
        generation: h.services.store.privatePageGeneration,
      );
      h.backend.on('GET', review, (_) => created());
      await open(t, h);
      final l = await english();
      await t.tap(find.text(l.communityCreateReviewServer));
      await t.pumpAndSettle();
      expect(find.text('route:/c/$id'), findsOneWidget);
      expect(find.text(l.communityCreateCreated), findsNothing);
      expect(h.storage.containsKey(marker), isTrue);
      expect(h.backend.calls('POST', create), isEmpty);
    },
  );
}
