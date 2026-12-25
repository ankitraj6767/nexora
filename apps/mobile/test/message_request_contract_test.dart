import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/message_requests_screen.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';
import 'package:nexora_mobile/src/models/conversation.dart';

import 'support/harness.dart';

const conversationId = '00000000-0000-4000-8000-000000000081';
const requestId = '00000000-0000-4000-8000-000000000082';
const senderId = '00000000-0000-4000-8000-000000000083';

Map<String, Object?> requestRow({
  String id = conversationId,
  String request = requestId,
  bool incoming = true,
  String state = 'PENDING',
}) => {
  'id': id,
  'type': 'DIRECT',
  'participants': [
    {'userId': 'u-me', 'handle': 'viewer', 'left': false},
    {'userId': senderId, 'handle': 'stranger', 'displayName': 'Synthetic sender', 'left': false},
  ],
  'request': {'requestId': request, 'state': state, 'incoming': incoming},
  'lastMessage': {
    'id': '00000000-0000-4000-8000-000000000084',
    'conversationId': id,
    'senderId': senderId,
    'body': 'Synthetic held message',
    'deletedForEveryone': false,
    'sentAt': '2026-12-01T00:00:00Z',
  },
  'unreadCount': 2,
  'unreadCapped': false,
  'lastMessageAt': '2026-12-01T00:00:00Z',
  'createdAt': '2026-12-01T00:00:00Z',
  'readOnly': false,
};

void main() {
  test('the native request DTO uses the nested request id, actual conversation, and counterpart', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/message-requests', (_) => [requestRow()]);
    await h.boot();

    final request = (await h.services.messages.requests()).single;
    expect(request.requestId, requestId);
    expect(request.conversationId, conversationId);
    expect(request.senderId, senderId);
    expect(request.title, 'Synthetic sender');
    expect(request.preview, 'Synthetic held message');
    expect(request.messageCount, 2);

    h.backend.on('GET', '/api/v1/message-requests', (_) => [requestRow(incoming: false)]);
    await expectLater(h.services.messages.requests(), throwsFormatException);
  });

  test('pending count is native, exact, and never coerces a missing count to zero', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    const endpoint = '/api/v1/message-requests/count';
    for (final bad in [
      {'count': 5}, {'pending': '2'}, {'pending': 2.5}, {'pending': -1},
    ]) {
      h.backend.on('GET', endpoint, (_) => bad);
      expect(await h.services.messages.requestCount(), isNull);
    }
    h.backend.on('GET', endpoint, (_) => {'pending': 0});
    expect(await h.services.messages.requestCount(), 0);
    h.backend.on('GET', endpoint, (_) => {'pending': 3});
    expect(await h.services.messages.requestCount(), 3);
  });

  test('incoming pending rows stay out of normal/search inbox; outgoing states are indistinguishable', () {
    final incoming = Conversation.fromJson(requestRow(id: 'incoming'));
    final outgoing = Conversation.fromJson(requestRow(id: 'outgoing', incoming: false));
    final declined = Conversation.fromJson(requestRow(id: 'declined', incoming: false, state: 'DECLINED'));
    final accepted = Conversation.fromJson(requestRow(id: 'accepted', state: 'ACCEPTED'));
    expect(incoming.isIncomingRequest, isTrue);
    expect(outgoing.isIncomingRequest, isFalse);
    expect(declined.isIncomingRequest, isFalse);
    expect(outgoing.isRequest, declined.isRequest);
    expect(accepted.isRequest, isFalse);
    final rows = [incoming, outgoing, declined, accepted];
    expect(filterInbox(rows, '', viewerId: 'u-me').map((row) => row.id), [
      'outgoing', 'declined', 'accepted',
    ]);
    expect(filterInbox(rows, 'held', viewerId: 'u-me').map((row) => row.id), [
      'outgoing', 'declined', 'accepted',
    ]);
  });

  testWidgets('Requests remains reachable when pending count is unavailable and inbox is empty', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/conversations', (_) => <Object>[]);
    await h.boot();
    await pumpScreen(tester, h, const MessagesScreen());
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('message-requests-row')), findsOneWidget);
    await tester.tap(find.byKey(const Key('message-requests-open')));
    await tester.pumpAndSettle();
    expect(find.text('route:/messages/requests'), findsOneWidget);
  });

  testWidgets('all incoming first-page rows still allow paging to an older normal conversation', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    const endpoint = '/api/v1/conversations';
    h.backend.on('GET', endpoint, (request) {
      if (request.url.queryParameters.containsKey('before')) {
        return [{
          'id': 'older-ordinary',
          'type': 'GROUP',
          'title': 'Older ordinary conversation',
          'participants': <Object>[],
          'createdAt': '2026-11-01T00:00:00Z',
        }];
      }
      return [for (var i = 0; i < 30; i++) {
        ...requestRow(id: 'incoming-$i'),
        'lastMessageAt': '2026-12-01T00:00:00Z',
      }];
    });
    await h.boot();
    await pumpScreen(tester, h, const MessagesScreen());
    await tester.pumpAndSettle();
    expect(find.text('Synthetic held message'), findsNothing);
    final more = find.byKey(const Key('inbox-load-more'));
    await tester.ensureVisible(more);
    await tester.tap(more);
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', endpoint).last.url.queryParameters['before'],
        '2026-12-01T00:00:00.000Z');
    expect(find.text('Older ordinary conversation'), findsOneWidget);
  });

  testWidgets('accept verifies the actual request receipt before navigating to the conversation', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/message-requests', (_) => [requestRow()]);
    const target = '/api/v1/message-requests/$requestId/accept';
    h.backend.on('POST', target, (_) => requestRow(id: 'wrong-conversation', state: 'ACCEPTED'));
    await h.boot();
    await pumpScreen(tester, h, const MessageRequestsScreen());
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text('Synthetic sender'), findsOneWidget);
    expect(find.text('Synthetic held message'), findsOneWidget);
    await tester.tap(find.widgetWithText(FilledButton, words.requestsAccept));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', target), hasLength(1));
    expect(find.byType(MessageRequestsScreen), findsOneWidget);
    expect(find.text('Synthetic sender'), findsOneWidget);

    h.backend.on('POST', target, (_) => requestRow(state: 'ACCEPTED'));
    await tester.tap(find.widgetWithText(FilledButton, words.requestsAccept));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', target), hasLength(2));
    expect(find.text('route:/messages/$conversationId'), findsOneWidget);
    expect(h.backend.calls('POST', '/api/v1/message-requests/$conversationId/accept'), isEmpty);
  });

  testWidgets('decline requires explicit confirmation and posts only the native request id', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/message-requests', (_) => [requestRow()]);
    const target = '/api/v1/message-requests/$requestId/decline';
    h.backend.on('POST', target, (_) => FakeBackend.json(null, 204));
    await h.boot();
    await pumpScreen(tester, h, const MessageRequestsScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await tester.tap(find.widgetWithText(OutlinedButton, words.requestsDecline));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', target), isEmpty);
    await tester.tap(find.widgetWithText(TextButton, words.actionCancel));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', target), isEmpty);

    await tester.tap(find.widgetWithText(OutlinedButton, words.requestsDecline));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(TextButton, words.requestsDecline));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', target), hasLength(1));
    expect(find.text('Synthetic sender'), findsNothing);
  });

  testWidgets('incoming pending deep link does not read history or mark it read', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/conversations/$conversationId', (_) => requestRow());
    await h.boot();
    await pumpScreen(tester, h, const ConversationScreen(conversationId: conversationId));
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.widgetWithText(FilledButton, words.messagesRequests), findsOneWidget);
    expect(h.backend.calls('GET', '/api/v1/conversations/$conversationId/messages'), isEmpty);
    expect(h.backend.calls('POST', '/api/v1/conversations/$conversationId/read'), isEmpty);
    expect(find.text('Synthetic held message'), findsNothing);
  });

  test('mismatched request id and nonaccepted receipt are unconfirmed', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    h.backend.on('GET', '/api/v1/message-requests', (_) => [requestRow()]);
    await h.boot();
    final request = (await h.services.messages.requests()).single;
    const endpoint = '/api/v1/message-requests/$requestId/accept';
    for (final receipt in [
      requestRow(request: 'wrong-request', state: 'ACCEPTED'),
      requestRow(state: 'DECLINED'),
    ]) {
      h.backend.on('POST', endpoint, (_) => receipt);
      await expectLater(
        h.services.messages.acceptRequest(request),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'REQUEST_OUTCOME_UNCONFIRMED')),
      );
    }
    expect(h.backend.calls('POST', endpoint), hasLength(2));
  });
  for (final accepting in [true, false]) {
    testWidgets('opposing terminal 409 refreshes only own tray without replay or navigation: $accepting', (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      const list = '/api/v1/message-requests';
      final action = '$list/$requestId/${accepting ? 'accept' : 'decline'}';
      var reads = 0;
      h.backend
        ..on('GET', list, (_) => ++reads == 1 ? [requestRow()] : <Object>[])
        ..on('POST', action, (_) => FakeBackend.json({
          'error': {'code': 'CONFLICT', 'message': 'Synthetic request already decided'},
        }, 409));
      await h.boot();
      await pumpScreen(tester, h, const MessageRequestsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      if (accepting) {
        await tester.tap(find.widgetWithText(FilledButton, words.requestsAccept));
      } else {
        await tester.tap(find.widgetWithText(OutlinedButton, words.requestsDecline));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(TextButton, words.requestsDecline));
      }
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', action), hasLength(1));
      expect(h.backend.calls('GET', list), hasLength(2));
      expect(find.text('Synthetic sender'), findsNothing);
      expect(find.text('Synthetic held message'), findsNothing);
      expect(find.text('route:/messages/$conversationId'), findsNothing);
      expect(find.byType(MessageRequestsScreen), findsOneWidget);
    });
  }

  testWidgets('partial own request tray never exposes held request or decision controls', (tester) async {
    final h = TestHarness();
    h.backend.on('GET', '/api/v1/message-requests', (_) => FakeBackend.json([requestRow()],206));
    await h.boot();
    await pumpScreen(tester,h,const MessageRequestsScreen());
    await tester.pumpAndSettle();
    final words=await english();
    expect(find.text('Synthetic held message'),findsNothing);
    expect(find.widgetWithText(FilledButton,words.requestsAccept),findsNothing);
    expect(find.widgetWithText(OutlinedButton,words.requestsDecline),findsNothing);
  });

  for (final accepting in [true,false]) {
    testWidgets('late old-owner terminal conflict cannot replay or refresh replacement tray: $accepting', (tester) async {
      final h=TestHarness();
      addTearDown(h.services.dispose);
      const list='/api/v1/message-requests';
      final action='$list/$requestId/${accepting?'accept':'decline'}';
      final held=Completer<Object?>();
      var reads=0;
      h.backend
        ..on('GET',list,(_) => ++reads==1?[requestRow()]:<Object>[])
        ..on('POST',action,(_) => held.future);
      await h.boot();
      await pumpScreen(tester,h,const MessageRequestsScreen());
      await tester.pumpAndSettle();
      final words=await english();
      if(accepting) {
        await tester.tap(find.widgetWithText(FilledButton,words.requestsAccept));
      } else {
        await tester.tap(find.widgetWithText(OutlinedButton,words.requestsDecline));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(TextButton,words.requestsDecline));
      }
      await tester.pump();
      expect(h.backend.calls('POST',action),hasLength(1));
      h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-request-owner'});
      await h.services.session.adoptSession(const TokenPair(
        accessToken:'replacement-request-access',refreshToken:'replacement-request-refresh'));
      await tester.pumpAndSettle();
      final ownReads=h.backend.calls('GET',list).length;
      expect(ownReads,2);
      held.complete(FakeBackend.json({'error':{'code':'CONFLICT','message':'Synthetic terminal conflict'}},409));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET',list),hasLength(ownReads));
      expect(h.backend.calls('POST',action),hasLength(1));
      expect(find.text('Synthetic held message'),findsNothing);
      expect(find.text('route:/messages/$conversationId'),findsNothing);
    });
  }

}
