import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_create_screen.dart';

import 'page_detail_owner_receipt_test.dart' show id, page;
import 'community_shell_report_receipt_test.dart' show switchOwner;
import 'support/harness.dart';

const create = '/api/v1/pages', review = '$create/by-slug/synthetic-page';
const marker = 'nx_page_create_review';
Map<String, Object?> draft() => {
  'name': 'Synthetic page',
  'slug': 'synthetic-page',
  'category': 'Business',
  'description': 'Synthetic private draft',
};
Map<String, Object?> created({
  String owner = 'u-me',
  String state = 'DRAFT',
  String? role = 'ADMIN',
}) => {
  ...page(state: state, role: role, followers: 0, cta: null, phone: null),
  'ownerUserId': owner,
  'description': 'Synthetic private draft',
};
Future<TestHarness> harness() async {
  final h = TestHarness();
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const PageCreateScreen());
  await t.pumpAndSettle();
}

Future<void> fill(WidgetTester t, {bool category = true}) async {
  final fields = find.byType(TextFormField);
  await t.enterText(fields.at(0), 'Synthetic page');
  await t.enterText(fields.at(2), 'Synthetic private draft');
  await t.pumpAndSettle();
  if (category) {
    final menu = find.byType(DropdownButtonFormField<String>);
    await t.ensureVisible(menu);
    await t.pumpAndSettle();
    await t.tap(menu);
    await t.pumpAndSettle();
    final l = await english();
    await t.tap(find.text(l.pageCreateCategoryBusiness).last);
    await t.pumpAndSettle();
  }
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
    'exact own draft native201, required category, correct flags and state',
    () async {
      final h = await harness();
      h.backend.on('POST', create, (r) {
        expect(jsonDecode(r.body), draft());
        return FakeBackend.json(created(), 201);
      });
      final result = await h.services.pages.createExact('u-me', draft());
      expect(result.id, id);
      expect(result.isDraft, isTrue);
      expect(result.canPublish, isFalse);
      h.backend.on(
        'POST',
        create,
        (_) => FakeBackend.json(created(owner: 'u-other'), 201),
      );
      await expectLater(
        h.services.pages.createExact('u-me', draft()),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        create,
        (_) => FakeBackend.json(created(state: 'PUBLISHED'), 201),
      );
      await expectLater(
        h.services.pages.createExact('u-me', draft()),
        throwsFormatException,
      );
      h.backend.on(
        'POST',
        create,
        (_) => FakeBackend.json(created(role: 'EDITOR'), 201),
      );
      await expectLater(
        h.services.pages.createExact('u-me', draft()),
        throwsFormatException,
      );
      h.backend.on('POST', create, (_) => FakeBackend.json(created(), 200));
      await expectLater(
        h.services.pages.createExact('u-me', draft()),
        throwsA(anything),
      );
      await expectLater(
        h.services.pages.createExact(
          'u-me',
          ({...draft()}..remove('category')),
        ),
        throwsFormatException,
      );
    },
  );
  test(
    'encrypted page and community attempt records independent, exact owner and token clear',
    () async {
      final h = await harness(),
          store = h.services.store,
          g = h.services.store.privatePageGeneration;
      expect(
        await store.reservePageCreateReview(
          'page-attempt',
          draft(),
          viewerId: 'u-me',
          generation: g,
        ),
        isTrue,
      );
      expect(
        await store.reserveCommunityCreateReview(
          'community-attempt',
          {'slug': 'other'},
          viewerId: 'u-me',
          generation: g,
        ),
        isTrue,
      );
      expect(await store.readPageCreateReview('u-other'), isNull);
      expect((await store.readPageCreateReview('u-me'))?['payload'], draft());
      expect(
        await store.clearPageCreateReview(
          'wrong',
          viewerId: 'u-me',
          generation: g,
        ),
        isFalse,
      );
      expect(
        await store.clearPageCreateReview(
          'page-attempt',
          viewerId: 'u-me',
          generation: g,
        ),
        isTrue,
      );
      expect(await store.readPageCreateReview('u-me'), isNull);
      expect(await store.readCommunityCreateReview('u-me'), isNotNull);
      await store.clearCachedPrivatePages();
      expect(await store.readCommunityCreateReview('u-me'), isNull);
    },
  );
  testWidgets('category required, no request without selected category', (
    t,
  ) async {
    final h = await harness();
    await open(t, h);
    await fill(t, category: false);
    await submit(t);
    final l = await english();
    expect(find.text(l.pageCreateCategoryRequired), findsOneWidget);
    expect(h.backend.calls('POST', create), isEmpty);
    expect(h.storage.containsKey(marker), isFalse);
  });
  testWidgets('exact confirmed page draft clears own attempt and opens page', (
    t,
  ) async {
    final h = await harness();
    h.backend.on('POST', create, (r) {
      expect(jsonDecode(r.body), draft());
      return FakeBackend.json(created(), 201);
    });
    await open(t, h);
    await fill(t);
    await submit(t);
    expect(h.backend.calls('POST', create), hasLength(1));
    expect(h.storage.containsKey(marker), isFalse);
    expect(find.text('route:/pages/$id'), findsOneWidget);
  });
  testWidgets(
    'ambiguous create durable review survives reopen; 404 is unknown and no replay',
    (t) async {
      final h = await harness();
      h.backend.on('POST', create, (_) => http.Response('{}', 503));
      h.backend.on('GET', review, (_) => http.Response('{}', 404));
      await open(t, h);
      await fill(t);
      await submit(t);
      final l = await english();
      expect(find.text(l.pageCreateReviewRequired), findsOneWidget);
      expect(h.storage.containsKey(marker), isTrue);
      await t.pumpWidget(const SizedBox.shrink());
      await t.pumpAndSettle();
      await open(t, h);
      expect(find.text(l.pageCreateReviewRequired), findsOneWidget);
      expect(
        t
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, l.communityCreateSubmit),
            )
            .onPressed,
        isNull,
      );
      await t.tap(find.text(l.pageCreateReviewServer));
      await t.pumpAndSettle();
      expect(find.text(l.pageCreateCurrentUnknown), findsOneWidget);
      expect(h.backend.calls('POST', create), hasLength(1));
    },
  );
  testWidgets(
    'old owner late exact page receipt cannot show success or private draft',
    (t) async {
      final h = await harness(), pending = Completer<Object?>();
      h.backend.on('POST', create, (_) => pending.future);
      await open(t, h);
      await fill(t);
      await submit(t, settle: false);
      await t.pump();
      expect(h.backend.calls('POST', create), hasLength(1));
      await switchOwner(h);
      pending.complete(FakeBackend.json(created(), 201));
      await t.pumpAndSettle();
      final l = await english();
      expect(find.text(l.pageCreateCreated), findsNothing);
      expect(find.text('Synthetic private draft'), findsNothing);
    },
  );
  testWidgets('corrupt page review cannot permit new dispatch', (t) async {
    final h = await harness();
    h.storage[marker] = '{"reviewOnly":true}';
    await open(t, h);
    final l = await english();
    expect(find.text(l.pageCreateDraftUnavailable), findsOneWidget);
    expect(
      t
          .widget<FilledButton>(
            find.widgetWithText(FilledButton, l.communityCreateSubmit),
          )
          .onPressed,
      isNull,
    );
    expect(h.backend.calls('POST', create), isEmpty);
  });
  testWidgets(
    'current exact own page can be reviewed without certifying prior attempt',
    (t) async {
      final h = await harness();
      await h.services.store.reservePageCreateReview(
        'fixture-attempt',
        draft(),
        viewerId: 'u-me',
        generation: h.services.store.privatePageGeneration,
      );
      h.backend.on('GET', review, (_) => created());
      await open(t, h);
      final l = await english();
      await t.tap(find.text(l.pageCreateReviewServer));
      await t.pumpAndSettle();
      expect(find.text('route:/pages/$id'), findsOneWidget);
      expect(find.text(l.pageCreateCreated), findsNothing);
      expect(h.storage.containsKey(marker), isTrue);
      expect(h.backend.calls('POST', create), isEmpty);
    },
  );
}
