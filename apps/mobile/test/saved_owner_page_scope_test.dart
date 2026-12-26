import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/saved_screen.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const route = '/api/v1/bookmarks';
const collections = '$route/collections';
const rename = '$collections/rename';
const one = '11111111-1111-4111-8111-111111111111';
const two = '22222222-2222-4222-8222-222222222222';
const three = '33333333-3333-4333-8333-333333333333';
Map<String, Object?> row(String id, String body, {bool saved = true}) => {
  'id': id,
  'authorId': 'other',
  'body': body,
  'audience': 'PUBLIC',
  'viewerBookmarked': saved,
};
Map<String, Object?> page(List<Object?> rows, {String? cursor}) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
};
Map<String, Object?> collection(String? name, int count) => {
  'name': ?name,
  'isDefault': name == null,
  'count': count,
};
TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      collections,
      (_) => [collection('Alpha', 2), collection('Beta', 3)],
    )
    ..on('GET', route, (_) => page([row(one, 'Initial saved post')]));
  return h;
}

Future<void> open(WidgetTester t, TestHarness h, {bool settle = true}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(414, 896);
  addTearDown(t.view.resetDevicePixelRatio);
  addTearDown(t.view.resetPhysicalSize);
  await h.boot();
  await pumpScreen(t, h, const SavedScreen());
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
  }
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  testWidgets(
    'empty private-filtered first page follows exact raw signed default cursor and filters explicit unsaved row',
    (t) async {
      final h = fixture();
      h.backend.on('GET', collections, (_) => [collection(null, 3)]);
      h.backend.on('GET', route, (r) {
        final q = r.url.queryParameters;
        if (!q.containsKey('collection')) return page([row(one, 'All saved')]);
        expect(q['collection'], '');
        if (q['cursor'] == null) return page([], cursor: 'signed-raw-cursor');
        expect(q['cursor'], 'signed-raw-cursor');
        return page([
          row(two, 'Concurrent unsaved', saved: false),
          row(three, 'Visible retained saved'),
        ]);
      });
      await open(t, h);
      final l = await english();
      await t.tap(find.text('${l.savedDefaultCollection} (3)'));
      await t.pumpAndSettle();
      expect(find.text(l.savedCollectionEmptyTitle), findsNothing);
      expect(find.text(l.ownListLoadMore), findsOneWidget);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Visible retained saved'), findsOneWidget);
      expect(find.text('Concurrent unsaved'), findsNothing);
      expect(find.text(l.ownListLoadMore), findsNothing);
    },
  );
  testWidgets(
    'late earlier filter page cannot overwrite newer selected collection',
    (t) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on('GET', route, (r) {
        final q = r.url.queryParameters['collection'];
        if (q == 'Alpha') return held.future;
        if (q == 'Beta') return page([row(two, 'Beta saved only')]);
        return page([row(one, 'Initial saved post')]);
      });
      await open(t, h);
      await t.tap(find.text('Alpha (2)'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      await t.tap(find.text('Beta (3)'));
      await t.pumpAndSettle();
      expect(find.text('Beta saved only'), findsOneWidget);
      held.complete(page([row(three, 'Late Alpha private saved')]));
      await t.pumpAndSettle();
      expect(find.text('Late Alpha private saved'), findsNothing);
      expect(find.text('Beta saved only'), findsOneWidget);
    },
  );
  testWidgets(
    'late old account collections and page cannot show under replacement',
    (t) async {
      final h = fixture();
      final oldList = Completer<Object?>(),
          oldCollections = Completer<Object?>();
      h.backend
        ..on('GET', route, (_) => oldList.future)
        ..on('GET', collections, (_) => oldCollections.future);
      await open(t, h, settle: false);
      h.backend
        ..on('GET', route, (_) => page([row(two, 'Replacement saved')]))
        ..on(
          'GET',
          collections,
          (_) => [collection('Replacement collection', 1)],
        );
      await replace(h);
      oldList.complete(page([row(one, 'Prior owner secret saved')]));
      oldCollections.complete([
        collection('Prior owner private collection', 3),
      ]);
      await t.pumpAndSettle();
      expect(find.text('Prior owner secret saved'), findsNothing);
      expect(find.text('Prior owner private collection (3)'), findsNothing);
      expect(find.text('Replacement saved'), findsOneWidget);
      expect(find.text('Replacement collection (1)'), findsOneWidget);
    },
  );
  testWidgets(
    'already visible old saved cards and labels retire immediately on account replacement',
    (t) async {
      final h = fixture();
      await open(t, h);
      expect(find.text('Initial saved post'), findsOneWidget);
      final nextList = Completer<Object?>(),
          nextCollections = Completer<Object?>();
      h.backend
        ..on('GET', route, (_) => nextList.future)
        ..on('GET', collections, (_) => nextCollections.future);
      await replace(h);
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Initial saved post'), findsNothing);
      expect(find.text('Alpha (2)'), findsNothing);
      nextList.complete(page([row(two, 'New current saved')]));
      nextCollections.complete([collection('New current label', 1)]);
      await t.pumpAndSettle();
      expect(find.text('New current saved'), findsOneWidget);
      expect(find.text('New current label (1)'), findsOneWidget);
    },
  );
  testWidgets(
    'malformed exact page is unavailable, never an empty saved claim',
    (t) async {
      final h = fixture();
      h.backend.on('GET', route, (_) => {'items': [], 'nextCursor': null});
      await open(t, h);
      expect(find.byType(ErrorStateView), findsOneWidget);
      expect(find.text((await english()).emptySavedTitle), findsNothing);
    },
  );
  testWidgets(
    'old rename modal retires private name and typed text before new account can act',
    (t) async {
      final h = fixture();
      await open(t, h);
      final l = await english();
      await t.tap(find.text('Alpha (2)'));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.savedRenameCollection));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'Prior owner sensitive rename');
      h.backend
        ..on('GET', collections, (_) => [collection('Current owner label', 1)])
        ..on('GET', route, (_) => page([]));
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Prior owner sensitive rename'), findsNothing);
      expect(find.text(l.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(h.backend.calls('POST', rename), isEmpty);
      await t.tap(find.text(l.actionClose));
      await t.pumpAndSettle();
      expect(find.text('Current owner label (1)'), findsOneWidget);
      expect(find.text('Alpha (2)'), findsNothing);
    },
  );
  testWidgets(
    'late exact unsave receipt from previous filter cannot remove current selected row',
    (t) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on('DELETE', '/api/v1/posts/$one/bookmark', (_) => held.future);
      h.backend.on(
        'GET',
        route,
        (r) => r.url.queryParameters['collection'] == 'Beta'
            ? page([row(two, 'Beta remains saved')])
            : page([row(one, 'Initial saved post')]),
      );
      await open(t, h);
      await t.tap(find.byIcon(Icons.bookmark));
      await t.pumpAndSettle();
      expect(
        h.backend.calls('DELETE', '/api/v1/posts/$one/bookmark'),
        hasLength(1),
      );
      await t.tap(find.text('Beta (3)'));
      await t.pumpAndSettle();
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text('Beta remains saved'), findsOneWidget);
      expect(find.text('Initial saved post'), findsNothing);
    },
  );
}
