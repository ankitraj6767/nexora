import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import 'saved_owner_page_scope_test.dart' as saved;
import 'support/harness.dart';

const rejected = 'old-version-signed-cursor';
const fresh = 'new-version-signed-cursor';

http.Response invalid() => FakeBackend.json({
  'error': {
    'code': 'INVALID_CURSOR',
    'message': 'This page link is no longer valid. Please reload.',
  },
}, 400);

Future<void> action(WidgetTester t, String label) async {
  final finder = find.text(label);
  if (finder.evaluate().isEmpty) {
    await t.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).last,
    );
  }
  await t.ensureVisible(finder);
  await t.tap(finder);
  await t.pump();
}

List<String?> cursors(TestHarness h, String? collection) => [
  for (final r in h.backend.calls('GET', saved.route))
    if ((collection == null &&
            !r.url.queryParameters.containsKey('collection')) ||
        (collection != null &&
            r.url.queryParameters['collection'] == collection))
      r.url.queryParameters['cursor'],
];

void main() {
  testWidgets(
    'exact INVALID_CURSOR400 default scope reload first page; no fake end or old cursor replay',
    (t) async {
      final h = saved.fixture(), l = await english();
      h.backend.on(
        'GET',
        saved.collections,
        (_) => [saved.collection(null, 3)],
      );
      var defaults = 0;
      h.backend.on('GET', saved.route, (r) {
        final q = r.url.queryParameters;
        if (!q.containsKey('collection')) {
          return saved.page([saved.row(saved.one, 'All saved')]);
        }
        expect(q['collection'], '');
        if (q['cursor'] == rejected) return invalid();
        if (q['cursor'] == null) {
          return ++defaults == 1
              ? saved.page([], cursor: rejected)
              : saved.page([
                  saved.row(saved.two, 'Fresh default saved'),
                ], cursor: fresh);
        }
        expect(q['cursor'], fresh);
        return saved.page([saved.row(saved.three, 'Fresh continuation')]);
      });
      await saved.open(t, h);
      await t.tap(find.text('${l.savedDefaultCollection} (3)'));
      await t.pumpAndSettle();
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      expect(find.text(l.savedReloadPosts), findsOneWidget);
      expect(find.text(l.savedCollectionEmptyTitle), findsNothing);
      expect(cursors(h, ''), [null, rejected]);
      await action(t, l.savedReloadPosts);
      await t.pumpAndSettle();
      expect(find.text('Fresh default saved'), findsOneWidget);
      expect(cursors(h, ''), [null, rejected, null]);
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      expect(find.text('Fresh continuation'), findsOneWidget);
      expect(cursors(h, ''), [null, rejected, null, fresh]);
    },
  );

  testWidgets(
    'failed explicit first-page reload retains current rows/latch; later retry still first page',
    (t) async {
      final h = saved.fixture(), l = await english();
      var first = 0;
      h.backend.on('GET', saved.route, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == rejected) return invalid();
        expect(cursor, isNull);
        if (++first == 1) {
          return saved.page([
            saved.row(saved.one, 'Current visible saved'),
          ], cursor: rejected);
        }
        if (first == 2) return http.Response('{}', 503);
        return saved.page([saved.row(saved.two, 'New current saved')]);
      });
      await saved.open(t, h);
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      await action(t, l.savedReloadPosts);
      await t.pumpAndSettle();
      expect(find.text('Current visible saved'), findsOneWidget);
      expect(find.text(l.savedReloadPosts), findsOneWidget);
      expect(cursors(h, null), [null, rejected, null]);
      await action(t, l.savedReloadPosts);
      await t.pumpAndSettle();
      expect(find.text('New current saved'), findsOneWidget);
      expect(find.text('Current visible saved'), findsNothing);
      expect(cursors(h, null), [null, rejected, null, null]);
    },
  );

  testWidgets(
    'ordinary dependency continuation failure preserves same cursor retry, not invalid restart',
    (t) async {
      final h = saved.fixture(), l = await english();
      var more = 0;
      h.backend.on('GET', saved.route, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) return saved.page([], cursor: fresh);
        expect(cursor, fresh);
        if (++more == 1) return http.Response('{}', 503);
        return saved.page([saved.row(saved.two, 'Recovered same cursor')]);
      });
      await saved.open(t, h);
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      expect(find.text(l.savedReloadPosts), findsNothing);
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      await action(t, l.stateLoadMoreFailed);
      await t.pumpAndSettle();
      expect(find.text('Recovered same cursor'), findsOneWidget);
      expect(cursors(h, null), [null, fresh, fresh]);
    },
  );

  testWidgets(
    'late invalid-cursor reload from earlier named filter never populates newer filter',
    (t) async {
      final h = saved.fixture(),
          held = Completer<Object?>(),
          l = await english();
      var alphaFirst = 0;
      h.backend.on('GET', saved.route, (r) {
        final q = r.url.queryParameters,
            c = r.url.queryParameters['collection'];
        if (c == 'Beta') {
          return saved.page([saved.row(saved.two, 'Current Beta saved')]);
        }
        if (c == 'Alpha') {
          if (q['cursor'] == rejected) return invalid();
          expect(q['cursor'], isNull);
          return ++alphaFirst == 1
              ? saved.page([], cursor: rejected)
              : held.future;
        }
        return saved.page([saved.row(saved.one, 'All saved')]);
      });
      await saved.open(t, h);
      await t.tap(find.text('Alpha (2)'));
      await t.pumpAndSettle();
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      await action(t, l.savedReloadPosts);
      await t.pump(const Duration(milliseconds: 100));
      expect(cursors(h, 'Alpha'), [null, rejected, null]);
      await t.tap(find.text('Beta (3)'));
      await t.pumpAndSettle();
      held.complete(saved.page([saved.row(saved.three, 'Old Alpha reload')]));
      await t.pumpAndSettle();
      expect(find.text('Current Beta saved'), findsOneWidget);
      expect(find.text('Old Alpha reload'), findsNothing);
      expect(find.text(l.savedReloadPosts), findsNothing);
    },
  );

  testWidgets(
    'old owner late restarter never renders into replacement owner saved list',
    (t) async {
      final h = saved.fixture(),
          held = Completer<Object?>(),
          l = await english();
      var first = 0;
      h.backend.on('GET', saved.route, (r) {
        if (r.url.queryParameters['cursor'] == rejected) return invalid();
        return ++first == 1 ? saved.page([], cursor: rejected) : held.future;
      });
      await saved.open(t, h);
      await action(t, l.ownListLoadMore);
      await t.pumpAndSettle();
      await action(t, l.savedReloadPosts);
      await t.pump(const Duration(milliseconds: 100));
      h.backend.on(
        'GET',
        saved.route,
        (_) => saved.page([saved.row(saved.two, 'Replacement saved')]),
      );
      await saved.replace(h);
      held.complete(saved.page([saved.row(saved.three, 'Old owner reload')]));
      await t.pumpAndSettle();
      expect(find.text('Old owner reload'), findsNothing);
      expect(find.text('Replacement saved'), findsOneWidget);
      expect(find.text(l.savedReloadPosts), findsNothing);
    },
  );
}
