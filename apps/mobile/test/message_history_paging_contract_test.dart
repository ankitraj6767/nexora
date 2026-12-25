import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';

import 'support/harness.dart';

const _id = '23456789-1234-1234-1234-000000000001';
const _conversation = '/api/v1/conversations/$_id';
const _page = '$_conversation/messages/page';
const _legacy = '$_conversation/messages';
const _cursor = 'opaque+/=first';
const _next = 'opaque+/=second';

Map<String, Object?> row(int index) => {
  'id': '12345678-1234-1234-1234-00000000000$index',
  'conversationId': _id,
  'senderId': 'fixture-sender',
  'senderDisplayName': 'Synthetic sender',
  'kind': 'TEXT',
  'body': 'Synthetic history $index',
  'sentAt': '2026-12-12T09:07:06Z',
  'fromBlockedAccount': false,
  'deletedForEveryone': false,
  'pendingReview': false,
  'forwarded': false,
};

Map<String, Object?> page(List<Map<String, Object?>> rows, String? cursor) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
};

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      _conversation,
      (_) => {
        'id': _id,
        'type': 'GROUP',
        'readOnly': false,
        'title': 'Synthetic history conversation',
        'participants': [
          {'userId': 'u-me', 'handle': 'fixture_viewer'},
          {'userId': 'fixture-sender', 'handle': 'fixture_sender'},
        ],
      },
    )
    ..on('POST', '$_conversation/read', (_) => <String, Object?>{});
  return h;
}

Future<void> open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await pumpScreen(tester, h, const ConversationScreen(conversationId: _id));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'opaque cursor continues across equal times and empty pages, stops at null',
    (tester) async {
      final h = fixture();
      h.backend.on('GET', _page, (request) {
        switch (request.url.queryParameters['cursor']) {
          case null:
            return page([row(3), row(2)], _cursor);
          case _cursor:
            return page([], _next);
          case _next:
            return page([row(2), row(1)], null);
          default:
            throw StateError('Unexpected cursor');
        }
      });
      await open(tester, h);
      final earlier = find.text((await english()).messagesLoadEarlier);
      expect(
        tester.getTopLeft(find.text('Synthetic history 2')).dy,
        lessThan(tester.getTopLeft(find.text('Synthetic history 3')).dy),
      );
      expect(earlier, findsOneWidget);
      await tester.tap(earlier);
      await tester.pumpAndSettle();
      expect(earlier, findsOneWidget);
      await tester.tap(earlier);
      await tester.pumpAndSettle();
      expect(find.text('Synthetic history 1'), findsOneWidget);
      expect(find.text('Synthetic history 2'), findsOneWidget);
      expect(
        tester.getTopLeft(find.text('Synthetic history 1')).dy,
        lessThan(tester.getTopLeft(find.text('Synthetic history 2')).dy),
      );
      expect(earlier, findsNothing);
      expect(h.backend.calls('GET', _legacy), isEmpty);
      expect(h.backend.calls('GET', _page), hasLength(3));
    },
  );

  testWidgets('empty first signed page with cursor remains continuable', (
    tester,
  ) async {
    final h = fixture();
    h.backend.on(
      'GET',
      _page,
      (request) => request.url.queryParameters['cursor'] == null
          ? page([], _cursor)
          : page([row(1)], null),
    );
    await open(tester, h);
    final earlier = find.text((await english()).messagesLoadEarlier);
    expect(earlier, findsOneWidget);
    await tester.tap(earlier);
    await tester.pumpAndSettle();
    expect(find.text('Synthetic history 1'), findsOneWidget);
    expect(earlier, findsNothing);
  });

  testWidgets('malformed signed page never silently falls back to legacy', (
    tester,
  ) async {
    final h = fixture();
    h.backend.on(
      'GET',
      _page,
      (_) => {
        'items': [row(1)],
      },
    );
    h.backend.on('GET', _legacy, (_) => [row(2)]);
    await open(tester, h);
    expect(find.text('Synthetic history 1'), findsNothing);
    expect(find.text('Synthetic history 2'), findsNothing);
    expect(h.backend.calls('GET', _legacy), isEmpty);
  });

  testWidgets(
    'account replacement retires visible and held older private history',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on(
        'GET',
        _page,
        (request) => request.url.queryParameters['cursor'] == null
            ? page([row(3)], _cursor)
            : held.future,
      );
      await open(tester, h);
      final words = await english();
      expect(find.text('Synthetic history 3'), findsOneWidget);
      await tester.tap(find.text(words.messagesLoadEarlier));
      await tester.pump();
      expect(h.backend.calls('GET', _page), hasLength(2));
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'replacement-history-access',
          refreshToken: 'replacement-history-refresh',
        ),
      );
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-history-owner'},
      );
      await h.services.session.refreshProfile();
      await tester.pump();
      expect(find.text('Synthetic history 3'), findsNothing);
      held.complete(page([row(1)], null));
      await tester.pumpAndSettle();
      expect(find.text('Synthetic history 1'), findsNothing);
      expect(find.text(words.messagesLoadEarlier), findsNothing);
      expect(h.backend.calls('GET', _page), hasLength(2));
      expect(h.backend.calls('GET', _legacy), isEmpty);
    },
  );
}
