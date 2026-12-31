import 'dart:async';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'support/harness.dart';

Map<String, Object?> row(String id, String actor) => {
  'id': id,
  'category': 'MENTION',
  'actorId': actor,
  'targetType': 'POST',
  'targetId': 'post-$id',
  'createdAt': '2026-12-01T00:00:00Z',
  'read': false,
};
Map<String, Object?> page(List<Object> items, String? next) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
  'empty': items.isEmpty,
};
http.Response refused(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Fixture Activity read unavailable'},
}, status);

void actors(TestHarness h) => h.backend.on(
  'GET',
  '/api/v1/users/summaries',
  (request) => [
    for (final id in request.url.queryParametersAll['ids'] ?? const [])
      {'userId': id, 'displayName': id, 'verified': false},
  ],
);

void main() {
  testWidgets(
    'empty cursor page continues, duplicate rows suppressed, null ends',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      h.backend
        ..on('GET', '/api/v1/notifications/page', (request) {
          switch (request.url.queryParameters['cursor']) {
            case null:
              return page([], 'first opaque/+');
            case 'first opaque/+':
              return page([row('one', 'Actor One')], 'next');
            case 'next':
              return page([
                row('one', 'Actor One'),
                row('two', 'Actor Two'),
              ], null);
            default:
              throw StateError('Unexpected cursor');
          }
        })
        ..on(
          'GET',
          '/api/v1/users/summaries',
          (request) => [
            for (final id in request.url.queryParametersAll['ids'] ?? const [])
              {'userId': id, 'displayName': id, 'verified': false},
          ],
        );
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      final more = find.byKey(const Key('activity-load-more'));
      expect(more, findsOneWidget);
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(find.text(words.notificationMention('Actor One')), findsOneWidget);
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(find.text(words.notificationMention('Actor One')), findsOneWidget);
      expect(find.text(words.notificationMention('Actor Two')), findsOneWidget);
      expect(more, findsNothing);
      expect(
        h.backend.calls('GET', '/api/v1/notifications/page'),
        hasLength(3),
      );
      expect(h.backend.calls('GET', '/api/v1/notifications'), isEmpty);
    },
  );

  testWidgets(
    'late continuation cannot populate a newly selected Activity tab',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      final latePage = Completer<Map<String, Object?>>();
      h.backend
        ..on('GET', '/api/v1/notifications/page', (request) {
          final query = request.url.queryParameters;
          if (query['tab'] == 'MENTIONS') {
            return page([row('mention', 'Current actor')], null);
          }
          if (query['cursor'] != null) return latePage.future;
          return page([row('initial', 'Initial actor')], 'older');
        })
        ..on(
          'GET',
          '/api/v1/users/summaries',
          (request) => [
            for (final id in request.url.queryParametersAll['ids'] ?? const [])
              {'userId': id, 'displayName': id, 'verified': false},
          ],
        );
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pump();
      await tester.tap(
        find.widgetWithText(ChoiceChip, words.notificationsTabMentions),
      );
      await tester.pumpAndSettle();
      latePage.complete(page([row('retired', 'Old actor')], null));
      await tester.pumpAndSettle();
      expect(
        find.text(words.notificationMention('Current actor')),
        findsOneWidget,
      );
      expect(find.text(words.notificationMention('Old actor')), findsNothing);
      expect(find.byKey(const Key('activity-load-more')), findsNothing);
    },
  );

  testWidgets(
    'expired current Mentions cursor retains prior rows and explicitly reloads same tab from start',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      var reads = 0;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        final q = request.url.queryParameters;
        if (q['tab'] == null) return page([], null);
        expect(q['tab'], 'MENTIONS');
        switch (q['cursor']) {
          case 'expired/+':
            return refused(400, 'INVALID_CURSOR');
          case 'fresh/+':
            return page([row('next', 'Fresh next actor')], null);
          case null:
            reads++;
            if (reads == 1) {
              return page([row('previous', 'Earlier actor')], 'expired/+');
            }
            if (reads == 2) return refused(503, 'DEPENDENCY_UNAVAILABLE');
            return page([row('fresh', 'Fresh actor')], 'fresh/+');
          default:
            throw StateError('Unexpected cursor');
        }
      });
      actors(h);
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(
        find.widgetWithText(ChoiceChip, words.notificationsTabMentions),
      );
      await tester.pumpAndSettle();
      final more = find.byKey(const Key('activity-load-more'));
      final reload = find.byKey(const Key('activity-reload-first'));
      final old = tester.widget<OutlinedButton>(more).onPressed!;
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(
        find.text(words.notificationMention('Earlier actor')),
        findsOneWidget,
      );
      expect(find.text(words.notificationsContinuationExpired), findsOneWidget);
      expect(more, findsNothing);
      expect(reload, findsOneWidget);
      old();
      await tester.pumpAndSettle();
      expect(
        h.backend
            .calls('GET', '/api/v1/notifications/page')
            .where((r) => r.url.queryParameters['cursor'] == 'expired/+'),
        hasLength(1),
      );
      await tester.tap(reload);
      await tester.pumpAndSettle();
      expect(reload, findsOneWidget);
      expect(
        find.text(words.notificationMention('Earlier actor')),
        findsOneWidget,
      );
      await tester.tap(reload);
      await tester.pumpAndSettle();
      expect(
        find.text(words.notificationMention('Earlier actor')),
        findsNothing,
      );
      expect(
        find.text(words.notificationMention('Fresh actor')),
        findsOneWidget,
      );
      expect(reload, findsNothing);
      expect(more, findsOneWidget);
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(
        find.text(words.notificationMention('Fresh next actor')),
        findsOneWidget,
      );
      expect(more, findsNothing);
      expect(h.backend.calls('GET', '/api/v1/notifications'), isEmpty);
      final mention = h.backend
          .calls('GET', '/api/v1/notifications/page')
          .where((r) => r.url.queryParameters['tab'] == 'MENTIONS')
          .toList();
      expect(mention.map((r) => r.url.queryParameters['cursor']).toList(), [
        null,
        'expired/+',
        null,
        null,
        'fresh/+',
      ]);
    },
  );

  testWidgets(
    'empty continued page retires invalid cursor without saying no notifications',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      var first = 0;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        if (request.url.queryParameters['cursor'] != null) {
          return refused(400, 'INVALID_CURSOR');
        }
        first++;
        return first == 1 ? page([], 'expired') : page([], null);
      });
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pumpAndSettle();
      expect(find.text(words.emptyNotificationsTitle), findsNothing);
      expect(find.byKey(const Key('activity-reload-first')), findsOneWidget);
      await tester.tap(find.byKey(const Key('activity-reload-first')));
      await tester.pumpAndSettle();
      expect(find.text(words.emptyNotificationsTitle), findsOneWidget);
      expect(find.byKey(const Key('activity-reload-first')), findsNothing);
    },
  );

  testWidgets(
    'transient 503 and 429 and nonmatching 400 retain exact same cursor for explicit retry',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      var attempts = 0;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        final cursor = request.url.queryParameters['cursor'];
        if (cursor == null) return page([], 'still/+');
        expect(cursor, 'still/+');
        attempts++;
        return switch (attempts) {
          1 => refused(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => refused(429, 'RATE_LIMITED'),
          3 => refused(400, 'VALIDATION_FAILED'),
          _ => page([row('one', 'Current actor')], null),
        };
      });
      actors(h);
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final more = find.byKey(const Key('activity-load-more'));
      final reload = find.byKey(const Key('activity-reload-first'));
      for (var i = 0; i < 3; i++) {
        await tester.tap(more);
        await tester.pumpAndSettle();
        expect(more, findsOneWidget);
        expect(reload, findsNothing);
      }
      await tester.tap(more);
      await tester.pumpAndSettle();
      expect(more, findsNothing);
      expect(attempts, 4);
    },
  );

  testWidgets(
    'late invalid receipt and stale reload callback cannot affect newly selected tab',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      final held = Completer<http.Response>();
      var oldMore = 0;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        final q = request.url.queryParameters;
        if (q['tab'] == 'MENTIONS') {
          return page([row('m', 'Current actor')], null);
        }
        if (q['cursor'] == null) return page([], 'older');
        return ++oldMore == 1 ? held.future : refused(400, 'INVALID_CURSOR');
      });
      actors(h);
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pump();
      await tester.tap(
        find.widgetWithText(ChoiceChip, words.notificationsTabMentions),
      );
      await tester.pumpAndSettle();
      held.complete(refused(400, 'INVALID_CURSOR'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('activity-reload-first')), findsNothing);
      await tester.tap(find.widgetWithText(ChoiceChip, words.reactionsAll));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pumpAndSettle();
      final stale = tester
          .widget<OutlinedButton>(
            find.byKey(const Key('activity-reload-first')),
          )
          .onPressed!;
      await tester.tap(
        find.widgetWithText(ChoiceChip, words.notificationsTabMentions),
      );
      await tester.pumpAndSettle();
      final before = h.backend
          .calls('GET', '/api/v1/notifications/page')
          .length;
      stale();
      await tester.pumpAndSettle();
      expect(
        h.backend.calls('GET', '/api/v1/notifications/page'),
        hasLength(before),
      );
      expect(
        find.text(words.notificationMention('Current actor')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('activity-reload-first')), findsNothing);
    },
  );

  testWidgets(
    'owner replacement clears old reload latch before current ALL read',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      var replaced = false;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        if (replaced) return page([row('fresh', 'New actor')], null);
        return request.url.queryParameters['cursor'] == null
            ? page([], 'expired')
            : refused(400, 'INVALID_CURSOR');
      });
      actors(h);
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('activity-reload-first')), findsOneWidget);
      final stale = tester
          .widget<OutlinedButton>(
            find.byKey(const Key('activity-reload-first')),
          )
          .onPressed!;
      replaced = true;
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'new-fixture-owner'},
      );
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'fixture-access',
          refreshToken: 'fixture-refresh',
        ),
      );
      await h.services.session.refreshProfile();
      await tester.pumpAndSettle();
      final before = h.backend
          .calls('GET', '/api/v1/notifications/page')
          .length;
      stale();
      await tester.pumpAndSettle();
      expect(
        h.backend.calls('GET', '/api/v1/notifications/page'),
        hasLength(before),
      );
      expect(find.byKey(const Key('activity-reload-first')), findsNothing);
      expect(find.text(words.notificationMention('New actor')), findsOneWidget);
    },
  );

  testWidgets(
    'explicit restart never downgrades to legacy when native page returns 404',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      var first = 0;
      h.backend.on('GET', '/api/v1/notifications/page', (request) {
        if (request.url.queryParameters['cursor'] != null) {
          return refused(400, 'INVALID_CURSOR');
        }
        return ++first == 1 ? page([], 'expired') : refused(404, 'NOT_FOUND');
      });
      h.backend.on(
        'GET',
        '/api/v1/notifications',
        (_) => throw StateError('Unexpected legacy fallback'),
      );
      await h.boot();
      await pumpScreen(tester, h, const NotificationsScreen());
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('activity-load-more')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('activity-reload-first')));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', '/api/v1/notifications'), isEmpty);
      expect(
        h.backend.calls('GET', '/api/v1/notifications/page'),
        hasLength(3),
      );
      expect(find.byKey(const Key('activity-load-more')), findsNothing);
    },
  );
}
