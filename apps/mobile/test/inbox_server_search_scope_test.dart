import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';

import 'support/harness.dart';

const route = '/api/v1/conversations/search',
    ordinary = '/api/v1/conversations/page',
    legacy = '/api/v1/conversations';
const owner = '00000000-0000-4000-8000-000000000801',
    other = '00000000-0000-4000-8000-000000000802',
    target = '00000000-0000-4000-8000-000000000803',
    second = '00000000-0000-4000-8000-000000000804',
    requestId = '00000000-0000-4000-8000-000000000805';
Map<String, Object?> participant(String id, String handle) => {
  'userId': id,
  'handle': handle,
  'displayName': handle,
  'admin': false,
  'left': false,
  'joinedAt': '2026-12-01T00:00:00Z',
};
Map<String, Object?> row({
  String id = target,
  String name = 'Synthetic participant',
  String? viewer = owner,
}) => {
  'id': id,
  'type': 'DIRECT',
  'participants': [
    if (viewer != null) participant(viewer, 'current'),
    participant(other, name),
  ],
  'createdAt': '2026-12-01T00:00:00Z',
  'lastMessageAt': '2026-12-02T00:00:00Z',
  'unreadCount': 0,
  'unreadCapped': false,
  'muted': false,
  'readOnly': false,
  'ownRole': 'MEMBER',
  'notificationLevel': 'ALL',
};
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Future<TestHarness> harness() async {
  final h = TestHarness();
  h.backend
    ..on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId': owner})
    ..on('GET', ordinary, (_) => page(items: [row(name: 'Ordinary inbox row')]))
    ..on('GET', route, (_) => page())
    ..on('GET', '/api/v1/message-requests/count', (_) => {'pending': 0});
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const MessagesScreen());
  await t.pumpAndSettle();
}

Future<void> query(WidgetTester t, String text, {bool settle = true}) async {
  await t.enterText(find.byKey(const Key('inbox-search')), text);
  await t.pump();
  await t.pump(const Duration(milliseconds: 350));
  if (settle) await t.pumpAndSettle();
}

void main() {
  test(
    'exact q-bound signed Page, caller membership and no held/request metadata',
    () async {
      final h = await harness();
      h.backend.on('GET', route, (r) {
        expect(r.url.queryParameters['q'], '@synthetic');
        expect(r.url.queryParameters['cursor'], 'opaque+/=');
        expect(r.followRedirects, isFalse);
        return page(items: [row()], next: 'next');
      });
      final result = await h.services.messages.searchInboxExact(
        owner,
        ' @synthetic ',
        cursor: 'opaque+/=',
      );
      expect(result.items.single.id, target);
      expect(result.nextCursor, 'next');
      h.backend.on('GET', route, (_) => page(items: [row(viewer: null)]));
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {
              ...row(),
              'request': {
                'requestId': requestId,
                'incoming': true,
                'state': 'PENDING',
              },
            },
          ],
        ),
      );
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {
              ...row(),
              'request': {
                'requestId': requestId,
                'incoming': false,
                'state': 'PENDING',
              },
            },
          ],
        ),
      );
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {
              ...row(),
              'request': {
                'requestId': requestId,
                'incoming': true,
                'state': 'ACCEPTED',
              },
            },
          ],
        ),
      );
      expect(
        (await h.services.messages.searchInboxExact(
          owner,
          'synthetic',
        )).items.single.isIncomingRequest,
        isFalse,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {
              ...row(),
              'lastMessage': {
                'id': second,
                'conversationId': second,
                'sentAt': '2026-12-02T00:00:00Z',
              },
            },
          ],
        ),
      );
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {
              ...row(),
              'lastMessage': {
                'id': second,
                'conversationId': target,
                'sentAt': '2026-12-02T00:00:00Z',
                'body': 'Unconfirmed visibility',
              },
            },
          ],
        ),
      );
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        route,
        (_) => page(
          items: [
            {...row(), 'createdAt': '2026-02-30T00:00:00Z'},
          ],
        ),
      );
      await expectLater(
        h.services.messages.searchInboxExact(owner, 'synthetic'),
        throwsFormatException,
      );
      await expectLater(
        h.services.messages.searchInboxExact(other, 'synthetic'),
        throwsFormatException,
      );
      await expectLater(
        h.services.messages.searchInboxExact(
          owner,
          List.filled(201, 'a').join(),
        ),
        throwsFormatException,
      );
    },
  );
  testWidgets(
    'query retires ordinary and old query results immediately; no cache overwrite',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on(
        'GET',
        route,
        (r) => r.url.queryParameters['q'] == 'older'
            ? delayed.future
            : page(items: [row(name: 'New match')]),
      );
      await open(t, h);
      expect(find.text('Ordinary inbox row'), findsOneWidget);
      await t.enterText(find.byKey(const Key('inbox-search')), 'older');
      await t.pump();
      expect(find.text('Ordinary inbox row'), findsNothing);
      expect(h.backend.calls('GET', route), isEmpty);
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', route), hasLength(1));
      await query(t, 'newer');
      expect(find.text('New match'), findsOneWidget);
      delayed.complete(page(items: [row(name: 'Old private match')]));
      await t.pumpAndSettle();
      expect(find.text('Old private match'), findsNothing);
      expect(find.text('New match'), findsOneWidget);
      final cached = await h.services.messages.cachedInbox();
      expect(
        cached?.single.displayTitle(viewerId: owner),
        'Ordinary inbox row',
      );
    },
  );
  testWidgets(
    'empty search page with continuation not terminal; exact same query cursor',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        route,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque')
            : page(items: [row(name: 'Later match')]),
      );
      await open(t, h);
      final l = await english();
      await query(t, 'synthetic');
      expect(find.text(l.emptySearchNoResults('synthetic')), findsNothing);
      await t.tap(find.byKey(const Key('inbox-search-load-more')));
      await t.pumpAndSettle();
      expect(find.text('Later match'), findsOneWidget);
      expect(h.backend.calls('GET', route).last.url.queryParameters, {
        'q': 'synthetic',
        'limit': '20',
        'cursor': 'opaque',
      });
      expect(find.byKey(const Key('inbox-search-load-more')), findsNothing);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );
  testWidgets(
    'search404 unavailable, no ordinary fallback or false no matches',
    (t) async {
      final h = await harness();
      h.backend.on('GET', route, (_) => http.Response('{}', 404));
      await open(t, h);
      final l = await english();
      await query(t, 'synthetic');
      expect(h.backend.calls('GET', route), hasLength(1));
      expect(find.text(l.emptySearchNoResults('synthetic')), findsNothing);
      expect(find.text('Ordinary inbox row'), findsNothing);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );
  testWidgets(
    'same owner credential replacement retires pending query and no old dispatch',
    (t) async {
      final h = await harness();
      await open(t, h);
      await t.enterText(
        find.byKey(const Key('inbox-search')),
        'private old query',
      );
      await t.pump();
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'fixture-new',
          refreshToken: 'fixture-new-refresh',
        ),
      );
      await h.services.session.refreshProfile();
      await t.pumpAndSettle();
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', route), isEmpty);
      expect(
        t
            .widget<TextField>(find.byKey(const Key('inbox-search')))
            .controller
            ?.text,
        isEmpty,
      );
    },
  );
  testWidgets(
    'late old owner query result never appears under replacement actor',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on('GET', route, (_) => delayed.future);
      await open(t, h);
      await query(t, 'synthetic', settle: false);
      expect(h.backend.calls('GET', route), hasLength(1));
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': other},
      );
      h.backend.on('GET', ordinary, (_) => page());
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'fixture-other',
          refreshToken: 'fixture-other-refresh',
        ),
      );
      await h.services.session.refreshProfile();
      delayed.complete(page(items: [row(name: 'Old private match')]));
      await t.pumpAndSettle();
      expect(find.text('Old private match'), findsNothing);
    },
  );
  testWidgets('blocked preview text is not revealed by conversation search', (
    t,
  ) async {
    final h = await harness();
    h.backend.on(
      'GET',
      route,
      (_) => page(
        items: [
          {
            ...row(),
            'lastMessage': {
              'id': second,
              'conversationId': target,
              'senderId': other,
              'body': 'Blocked private text',
              'sentAt': '2026-12-02T00:00:00Z',
              'kind': 'TEXT',
              'fromBlockedAccount': true,
              'deletedForEveryone': false,
            },
          },
        ],
      ),
    );
    await open(t, h);
    final l = await english();
    await query(t, 'synthetic');
    expect(find.text('Blocked private text'), findsNothing);
    expect(find.text(l.messagesFromBlockedAccount), findsOneWidget);
  });
  testWidgets('definitive next-page denial retires old visible matches', (
    t,
  ) async {
    final h = await harness();
    h.backend.on(
      'GET',
      route,
      (r) => r.url.queryParameters['cursor'] == null
          ? page(
              items: [row(name: 'First match')],
              next: 'opaque',
            )
          : http.Response('{}', 403),
    );
    await open(t, h);
    await query(t, 'synthetic');
    expect(find.text('First match'), findsOneWidget);
    await t.tap(find.byKey(const Key('inbox-search-load-more')));
    await t.pumpAndSettle();
    expect(find.text('First match'), findsNothing);
    expect(find.byKey(const Key('inbox-search-load-more')), findsNothing);
  });
}
