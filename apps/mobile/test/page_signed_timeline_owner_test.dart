import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/page_detail_screen.dart';
import 'page_detail_owner_receipt_test.dart'
    show
        id,
        otherId,
        path,
        timeline,
        legacyTimeline,
        timelinePage,
        page,
        post,
        fixture,
        replace;
import 'support/harness.dart';

const secondId = '00000000-0000-4000-8000-000000000961',
    thirdId = '00000000-0000-4000-8000-000000000962';
const cursorA = 'opaque.A+/=', cursorB = 'opaque.B+/=', cursorC = 'opaque.C+/=';
final more = find.byKey(const Key('page-timeline-more'));
Map<String, Object?> second(String body, {String target = id}) => {
  ...post(body, target: target),
  'id': secondId,
};
Map<String, Object?> third(String body, {String target = id}) => {
  ...post(body, target: target),
  'id': thirdId,
};
Future<TestHarness> visitor() async =>
    fixture(current: {...page(role: null), 'ownerUserId': 'u-other'});
Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const PageDetailScreen(pageId: id));
  await t.pumpAndSettle();
}

Future<void> loadMore(WidgetTester t) async {
  await t.scrollUntilVisible(
    more,
    200,
    scrollable: find.byType(Scrollable).first,
  );
  await t.ensureVisible(more);
  await t.pumpAndSettle();
  for (var i = 0; i < 5 && more.hitTestable().evaluate().isEmpty; i++) {
    await t.drag(find.byType(ListView).first, const Offset(0, -200));
    await t.pumpAndSettle();
  }
  expect(more.hitTestable(), findsOneWidget);
  await t.tap(more);
  await t.pumpAndSettle();
}

void noLegacy(TestHarness h) =>
    expect(h.backend.calls('GET', legacyTimeline), isEmpty);
void main() {
  test(
    'exact current signed Page envelope and raw cursor; wrong page/standing/malformed no fallback',
    () async {
      final h = await visitor();
      h.backend.on('GET', timeline, (r) {
        expect(r.url.queryParameters, {'limit': '20', 'cursor': cursorA});
        return timelinePage([post('Current')], next: cursorB);
      });
      final response = await h.services.posts.byPagePaged(id, cursor: cursorA);
      expect(response.items.single.authorPage?.pageId, id);
      expect(response.nextCursor, cursorB);
      for (final invalid in [
        <Object>[],
        {'items': [], 'nextCursor': null},
        {'items': [], 'nextCursor': null, 'totalCount': 1},
        timelinePage([], next: cursorA),
        timelinePage([], next: ' '),
        timelinePage([post('Wrong', target: otherId)]),
        timelinePage([
          {...post('Wrong'), 'state': 'DRAFT'},
        ]),
        timelinePage([post('Same'), post('Same')]),
        timelinePage([
          {
            ...post('Wrong'),
            'authorPage': {'pageId': id},
          },
        ]),
      ]) {
        h.backend.on('GET', timeline, (_) => invalid);
        await expectLater(
          h.services.posts.byPagePaged(id, cursor: cursorA),
          throwsA(isA<FormatException>()),
        );
      }
      h.backend.on('GET', timeline, (_) => FakeBackend.json({}, 503));
      await expectLater(h.services.posts.byPagePaged(id), throwsA(anything));
      noLegacy(h);
    },
  );
  testWidgets(
    'raw continuation not inferred from short or empty page, explicit load more to actual null end',
    (t) async {
      final h = await visitor();
      final l = await english();
      h.backend.on('GET', timeline, (r) {
        final cursor = r.url.queryParameters['cursor'];
        return switch (cursor) {
          null => timelinePage([post('First visible')], next: cursorA),
          cursorA => timelinePage([second('Second visible')], next: cursorB),
          cursorB => timelinePage([], next: cursorC),
          cursorC => timelinePage([third('Third visible')]),
          _ => throw StateError('wrong cursor'),
        };
      });
      await open(t, h);
      expect(find.text(l.pageDetailTimelineWindow), findsOneWidget);
      await loadMore(t);
      await loadMore(t);
      await loadMore(t);
      expect(more, findsNothing);
      expect(
        h.backend
            .calls('GET', timeline)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, cursorA, cursorB, cursorC],
      );
      expect(find.text('Third visible'), findsOneWidget);
      noLegacy(h);
    },
  );
  testWidgets(
    'initial empty page with actual continuation is not terminal no-post state',
    (t) async {
      final h = await visitor();
      final l = await english();
      h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? timelinePage([], next: cursorA)
            : timelinePage([post('Visible after continuation')]),
      );
      await open(t, h);
      await t.scrollUntilVisible(
        more,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text(l.pageDetailEmptyContinuation), findsOneWidget);
      expect(find.text(l.pageDetailNoPostsTitle), findsNothing);
      await loadMore(t);
      expect(more, findsNothing);
      expect(find.text('Visible after continuation'), findsOneWidget);
      noLegacy(h);
    },
  );
  testWidgets(
    'append transient503 preserves current visible list and retries same raw continuation, no legacy fallback',
    (t) async {
      final h = await visitor();
      final l = await english();
      var failures = 0;
      h.backend.on('GET', timeline, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) {
          return timelinePage([post('Previously visible')], next: cursorA);
        }
        expect(cursor, cursorA);
        return failures++ == 0
            ? FakeBackend.json({}, 503)
            : timelinePage([second('After explicit retry')]);
      });
      await open(t, h);
      await loadMore(t);
      expect(find.text(l.pageDetailMoreUnavailable), findsOneWidget);
      expect(find.text('Previously visible'), findsOneWidget);
      expect(t.widget<TextButton>(more).onPressed, isNotNull);
      await loadMore(t);
      expect(more, findsNothing);
      expect(find.text('After explicit retry'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', timeline)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, cursorA, cursorA],
      );
      noLegacy(h);
    },
  );
  testWidgets(
    'repeated cursor or duplicate row rejected before append, current rows remain and explicit same retry',
    (t) async {
      final h = await visitor();
      final l = await english();
      var attempt = 0;
      h.backend.on('GET', timeline, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) {
          return timelinePage([post('Initial')], next: cursorA);
        }
        if (cursor == cursorA) {
          return timelinePage([second('Second')], next: cursorB);
        }
        expect(cursor, cursorB);
        if (attempt++ == 0) {
          return timelinePage([third('Cycle not visible')], next: cursorA);
        }
        return timelinePage([post('Duplicate not visible')]);
      });
      await open(t, h);
      await loadMore(t);
      await loadMore(t);
      expect(find.text(l.pageDetailMoreUnavailable), findsOneWidget);
      expect(find.text('Cycle not visible'), findsNothing);
      await loadMore(t);
      expect(find.text('Duplicate not visible'), findsNothing);
      expect(find.text(l.pageDetailMoreUnavailable), findsOneWidget);
      expect(
        h.backend
            .calls('GET', timeline)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, cursorA, cursorB, cursorB],
      );
      noLegacy(h);
    },
  );
  testWidgets(
    'definite 404 on formerly visible signed continuation retires all old projection and explicit read only',
    (t) async {
      final h = await visitor();
      final l = await english();
      h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? timelinePage([post('Previously visible')], next: cursorA)
            : FakeBackend.json({
                'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
              }, 404),
      );
      await open(t, h);
      await loadMore(t);
      expect(find.text('Previously visible'), findsNothing);
      expect(find.text('Synthetic page'), findsNothing);
      expect(more, findsNothing);
      expect(h.backend.calls('GET', path), hasLength(1));
      noLegacy(h);
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
        }, 404),
      );
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', path), hasLength(2));
      noLegacy(h);
    },
  );
  testWidgets(
    'late old owner append drops old rows and never uses old continuation in replacement scope',
    (t) async {
      final h = await visitor();
      final delayed = Completer<http.Response>();
      h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? timelinePage([post('Old visible')], next: cursorA)
            : delayed.future,
      );
      await open(t, h);
      await t.scrollUntilVisible(
        more,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(more);
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      h.backend.on('GET', timeline, (_) => timelinePage([]));
      await replace(h);
      await t.pumpAndSettle();
      delayed.complete(
        FakeBackend.json(timelinePage([second('Late previous account')])),
      );
      await t.pumpAndSettle();
      expect(find.text('Old visible'), findsNothing);
      expect(find.text('Late previous account'), findsNothing);
      expect(
        h.backend
            .calls('GET', timeline)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, cursorA, null],
      );
      noLegacy(h);
    },
  );
  testWidgets(
    'same actor page route changed during append drops old cursor and previous projection',
    (t) async {
      final h = await visitor();
      final delayed = Completer<http.Response>();
      h.backend.on(
        'GET',
        timeline,
        (r) => r.url.queryParameters['cursor'] == null
            ? timelinePage([post('Old target')], next: cursorA)
            : delayed.future,
      );
      final otherTimeline = '/api/v1/posts/page/$otherId/page';
      h.backend.on(
        'GET',
        '/api/v1/pages/$otherId',
        (_) => {
          ...page(target: otherId, role: null, name: 'New page'),
          'ownerUserId': 'u-other',
        },
      );
      h.backend.on('GET', otherTimeline, (r) {
        expect(r.url.queryParameters, {'limit': '20'});
        return timelinePage([third('New target', target: otherId)]);
      });
      final target = ValueNotifier(id);
      addTearDown(target.dispose);
      await pumpScreen(
        t,
        h,
        ValueListenableBuilder(
          valueListenable: target,
          builder: (context, value, _) => PageDetailScreen(pageId: value),
        ),
      );
      await t.pumpAndSettle();
      await t.scrollUntilVisible(
        more,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(more);
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      target.value = otherId;
      await t.pumpAndSettle();
      delayed.complete(
        FakeBackend.json(timelinePage([second('Late old target')])),
      );
      await t.pumpAndSettle();
      expect(find.text('Old target'), findsNothing);
      expect(find.text('Late old target'), findsNothing);
      expect(find.text('New target'), findsOneWidget);
      expect(h.backend.calls('GET', otherTimeline), hasLength(1));
      noLegacy(h);
    },
  );
  testWidgets(
    'current unpublished page keeps legitimate admin controls and no signed or legacy timeline demand',
    (t) async {
      final h = await fixture(
        current: page(state: 'UNPUBLISHED', role: 'ADMIN'),
      );
      final l = await english();
      await open(t, h);
      expect(find.byKey(const Key('page-edit-contact')), findsOneWidget);
      expect(find.byTooltip(l.pagesInsights), findsOneWidget);
      expect(find.text(l.pageDetailTimelineUnavailable), findsOneWidget);
      expect(h.backend.calls('GET', timeline), isEmpty);
      noLegacy(h);
    },
  );
}
