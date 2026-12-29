import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';

import 'support/harness.dart';

const route = '/api/v1/conversations/page';
const legacy = '/api/v1/conversations';
const first = 'opaque+/=first';
const second = 'opaque+/=second';
const moreKey = Key('inbox-load-more');
const target = '12345678-1234-1234-1234-000000000001';

Map<String, Object?> row(String id, String title, {bool held = false}) => {
  'id': id,
  'type': 'GROUP',
  'title': title,
  'participants': <Object>[],
  'createdAt': '2026-12-12T09:07:06Z',
  'lastMessageAt': '2026-12-12T09:07:06Z',
  if (held)
    'request': {'requestId': target, 'state': 'PENDING', 'incoming': true},
};
Map<String, Object?> page(List<Map<String, Object?>> rows, String? next) => {
  'items': rows,
  'nextCursor': next,
  'totalCount': null,
};

Future<void> open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await pumpScreen(tester, h, const MessagesScreen());
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'signed inbox continues behind withheld and empty pages, then stops at null',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', '/api/v1/message-requests/count', (_) => {'pending': 1})
        ..on('GET', route, (request) {
          switch (request.url.queryParameters['cursor']) {
            case null:
              return page([row('held', 'Synthetic held', held: true)], first);
            case first:
              return page([], second);
            case second:
              return page([row('normal', 'Synthetic ordinary')], null);
            default:
              throw StateError('Unexpected opaque cursor');
          }
        });
      await open(tester, h);
      expect(find.text('Synthetic held'), findsNothing);
      expect(find.byKey(moreKey), findsOneWidget);
      expect(find.text((await english()).emptyMessagesTitle), findsNothing);
      await tester.tap(find.byKey(moreKey));
      await tester.pumpAndSettle();
      expect(find.byKey(moreKey), findsOneWidget);
      await tester.tap(find.byKey(moreKey));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic ordinary'), findsOneWidget);
      expect(find.byKey(moreKey), findsNothing);
      expect(h.backend.calls('GET', legacy), isEmpty);
      expect(h.backend.calls('GET', route), hasLength(3));
      final cached = await h.services.messages.cachedInbox();
      expect(
        cached,
        isEmpty,
        reason:
            'first-page incoming request must never enter ordinary offline cache',
      );
    },
  );

  testWidgets(
    'loaded Unread filter preserves request entry and exact next page',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on('GET', '/api/v1/message-requests/count', (_) => {'pending': 1})
        ..on('GET', route, (r) {
          final params = r.url.queryParameters;
          expect(params.containsKey('unread'), isFalse);
          if (params['cursor'] == null) {
            return page([
              {...row('read', 'Synthetic read'), 'unreadCount': 0},
              {...row('held', 'Synthetic held', held: true), 'unreadCount': 4},
            ], first);
          }
          expect(params['cursor'], first);
          return page([
            {...row('unread', 'Synthetic unread'), 'unreadCount': 2},
          ], null);
        });
      await open(t, h);
      final l = await english();
      expect(find.text('Synthetic read'), findsOneWidget);
      await t.tap(find.widgetWithText(ChoiceChip, l.messagesInboxUnreadLoaded));
      await t.pumpAndSettle();
      expect(find.text('Synthetic read'), findsNothing);
      expect(find.text('Synthetic held'), findsNothing);
      expect(find.text(l.messagesInboxNoLoadedUnread), findsOneWidget);
      expect(find.byKey(const Key('message-requests-row')), findsOneWidget);
      expect(find.byKey(moreKey), findsOneWidget);
      expect(h.backend.calls('GET', route), hasLength(1));
      await t.tap(find.byKey(moreKey));
      await t.pumpAndSettle();
      expect(find.text('Synthetic unread'), findsOneWidget);
      expect(find.text(l.messagesInboxNoLoadedUnread), findsNothing);
      expect(find.text('Synthetic read'), findsNothing);
      await t.tap(find.widgetWithText(ChoiceChip, l.messagesInboxAllLoaded));
      await t.pumpAndSettle();
      expect(find.text('Synthetic read'), findsOneWidget);
      expect(find.text('Synthetic unread'), findsOneWidget);
      expect(find.text('Synthetic held'), findsNothing);
      expect(h.backend.calls('GET', route), hasLength(2));
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'same-time signed rows deduplicate across pages, cursor cycle fails without legacy replay',
    (tester) async {
      final h = TestHarness();
      var continuation = 0;
      h.backend.on('GET', route, (request) {
        if (request.url.queryParameters['cursor'] == null) {
          return page([row('a', 'Synthetic A')], first);
        }
        if (++continuation == 1) {
          return page([
            row('a', 'Synthetic A'),
            row('b', 'Synthetic B'),
          ], second);
        }
        return page([row('c', 'Synthetic C')], first);
      });
      await open(tester, h);
      await tester.tap(find.byKey(moreKey));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic A'), findsOneWidget);
      expect(find.text('Synthetic B'), findsOneWidget);
      await tester.tap(find.byKey(moreKey));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic C'), findsNothing);
      expect(find.byKey(moreKey), findsOneWidget);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'late signed inbox receipt cannot overwrite replacement owner cached first page',
    () async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      final started = Completer<void>();
      final held = Completer<Object?>();
      h.backend.on('GET', route, (_) {
        started.complete();
        return held.future;
      });
      await h.boot();
      final old = expectLater(
        h.services.messages.inboxPage(),
        throwsA(isA<ApiException>()),
      );
      await started.future;
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-signed-inbox'},
      );
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-signed-access',
          refreshToken: 'replacement-signed-refresh',
        ),
      );
      h.backend.on(
        'GET',
        route,
        (_) => page([row('new', 'Synthetic replacement')], null),
      );
      await h.services.messages.inboxPage();
      held.complete(page([row('old', 'Synthetic old account')], null));
      await old;
      expect((await h.services.messages.cachedInbox())!.single.id, 'new');
      expect(
        h.storage['nx_cached_inbox'],
        isNot(contains('Synthetic old account')),
      );
    },
  );

  testWidgets(
    'refresh begins a fresh cursor chain and drops previous older rows',
    (tester) async {
      final h = TestHarness();
      var refreshed = false;
      h.backend.on('GET', route, (request) {
        if (refreshed) return page([row('new', 'Synthetic fresh')], null);
        if (request.url.queryParameters['cursor'] == null) {
          return page([row('first', 'Synthetic first')], first);
        }
        return page([row('older', 'Synthetic previous older')], null);
      });
      await open(tester, h);
      await tester.tap(find.byKey(moreKey));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic previous older'), findsOneWidget);
      refreshed = true;
      final pending = tester
          .widget<RefreshIndicator>(find.byType(RefreshIndicator))
          .onRefresh();
      await tester.pumpAndSettle();
      await pending;
      expect(find.text('Synthetic fresh'), findsOneWidget);
      expect(find.text('Synthetic previous older'), findsNothing);
      expect(find.text('Synthetic first'), findsNothing);
      expect(find.byKey(moreKey), findsNothing);
    },
  );

  testWidgets(
    'malformed signed inbox cannot fall back or display fabricated empty',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          route,
          (_) => {
            'items': [row('a', 'Synthetic malformed')],
          },
        )
        ..on('GET', legacy, (_) => [row('legacy', 'Synthetic legacy')]);
      await open(tester, h);
      expect(find.text('Synthetic malformed'), findsNothing);
      expect(find.text('Synthetic legacy'), findsNothing);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );
}
