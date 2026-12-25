import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/services/message_service.dart';
import 'package:nexora_mobile/src/services/outbox.dart';
import 'package:nexora_mobile/src/services/post_service.dart';

import 'support/fake_storage.dart';

/// Text messages in the outbox.
///
/// The property that matters is the same as for posts: **a retry carries the same idempotency handle**.
/// For a message that handle is its `clientId`, which the send endpoint deduplicates on, so it must be the
/// entry's key and must never be regenerated between attempts.
void main() {
  ({Outbox outbox, Map<String, String> stored, List<http.Request> requests, LocalStore store}) build({
    required Future<http.Response> Function(http.Request request, int callCount) handler,
    Map<String, String>? localData,
  }) {
    final data = localData ?? <String, String>{};
    final requests = <http.Request>[];
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage({
        'nx_access_token': 'access',
        'nx_refresh_token': 'refresh',
      })),
      httpClient: MockClient((request) async {
        requests.add(request);
        return handler(request, requests.length);
      }),
    );
    final store = LocalStore(inMemorySecureStorage(data));
    return (
      outbox: Outbox(store: store, posts: PostService(api), messages: MessageService(api, store)),
      stored: data,
      requests: requests,
      store: store,
    );
  }

  http.Response sent(http.Request request) {
    final body = jsonDecode(request.body) as Map<String, dynamic>;
    return http.Response(
      jsonEncode({
        'message': {
          'id': 'srv-1',
          'conversationId': 'c1',
          'senderId': 'u-me',
          'body': body['body'],
          'clientId': body['clientId'],
          'sentAt': '2025-01-01T00:00:00Z',
        },
        'delivered': true,
      }),
      201,
      headers: {'content-type': 'application/json'},
    );
  }

  test('a queued message is keyed by its clientId, persisted, and listed for its conversation', () async {
    final harness = build(handler: (request, _) async => sent(request));

    final entry = await harness.outbox.enqueueMessage(
      conversationId: 'c1',
      body: 'see you at 6',
      clientId: 'm123-abc',
      replyToMessageId: 'msg-0',
    );

    expect(entry.key, 'm123-abc');
    expect(entry.kind, OutboxKind.message);
    expect(harness.outbox.pendingMessagesFor('c1').single.body, 'see you at 6');
    expect(harness.outbox.pendingMessagesFor('c2'), isEmpty);
    expect(harness.outbox.pendingPostCount, 0, reason: 'a message is not a post');
    final stored = jsonDecode(harness.stored['nx_mutation_queue']!) as List<dynamic>;
    expect((stored.single as Map)['kind'], 'message');
    expect((stored.single as Map)['replyToMessageId'], 'msg-0');
  });

  test('queueing the same clientId twice keeps one entry', () async {
    final harness = build(handler: (request, _) async => sent(request));
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'hi', clientId: 'm1');
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'hi', clientId: 'm1');
    expect(harness.outbox.pendingCount, 1);
  });

  test('draining sends to the conversation with the clientId and announces the stored message', () async {
    final harness = build(handler: (request, _) async => sent(request));
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'hello', clientId: 'm-client-1');
    final announced = <Message>[];
    final subscription = harness.outbox.sentMessages.listen(announced.add);

    await harness.outbox.drain();
    await Future<void>.delayed(Duration.zero);

    final request = harness.requests.single;
    expect(request.method, 'POST');
    expect(request.url.path, '/api/v1/conversations/c1/messages');
    final body = jsonDecode(request.body) as Map<String, dynamic>;
    expect(body['clientId'], 'm-client-1');
    expect(body['body'], 'hello');
    expect(harness.outbox.pendingCount, 0);
    expect(announced.single.id, 'srv-1');
    expect(announced.single.clientId, 'm-client-1', reason: 'what the conversation matches its bubble on');
    await subscription.cancel();
  });

  test('a transport failure keeps it queued, and the retry sends the same clientId', () async {
    final harness = build(handler: (request, count) async {
      if (count == 1) throw http.ClientException('offline');
      return sent(request);
    });
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'still here', clientId: 'm-same');

    await harness.outbox.drain();
    expect(harness.outbox.pendingMessagesFor('c1'), hasLength(1), reason: 'nothing typed is lost');
    expect(harness.outbox.failedMessagesFor('c1'), isEmpty, reason: 'offline is not a refusal');

    await harness.outbox.drain();
    expect(harness.outbox.pendingCount, 0);
    final clientIds = harness.requests
        .map((request) => (jsonDecode(request.body) as Map<String, dynamic>)['clientId'])
        .toList();
    expect(clientIds, ['m-same', 'm-same']);
  });

  test('a refusal moves it to failed with the reason; retrying re-sends under the same clientId', () async {
    final harness = build(handler: (request, count) async {
      if (count == 1) {
        return http.Response(
          jsonEncode({
            'error': {'code': 'FORBIDDEN', 'message': 'You can’t message this account.'},
          }),
          403,
          headers: {'content-type': 'application/json'},
        );
      }
      return sent(request);
    });
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'refused once', clientId: 'm-r');

    await harness.outbox.drain();
    expect(harness.outbox.pendingCount, 0);
    final failed = harness.outbox.failedMessagesFor('c1').single;
    expect(failed.key, 'm-r');
    expect(failed.lastError, isNotNull);

    await harness.outbox.retryFailed('m-r');
    expect(harness.outbox.failedMessagesFor('c1'), isEmpty);
    expect(harness.outbox.pendingCount, 0);
    expect(
      harness.requests.map((r) => (jsonDecode(r.body) as Map<String, dynamic>)['clientId']),
      ['m-r', 'm-r'],
    );
  });

  test('a queued message survives a restart', () async {
    final localData = <String, String>{};
    final first = build(handler: (request, _) async => sent(request), localData: localData);
    await first.outbox.enqueueMessage(conversationId: 'c9', body: 'after restart', clientId: 'm-restart');

    final second = build(handler: (request, _) async => sent(request), localData: localData);
    await second.outbox.load();
    final restored = second.outbox.pendingMessagesFor('c9').single;
    expect(restored.key, 'm-restart');
    expect(restored.body, 'after restart');
  });

  test('the inbox first page is cached and read back offline', () async {
    var offline = false;
    final store = LocalStore(inMemorySecureStorage(<String, String>{}));
    final api = NexoraApiClient(
        tokenStore: TokenStore(inMemorySecureStorage({'nx_access_token': 'a', 'nx_refresh_token': 'r'})),
        httpClient: MockClient((request) async {
          if (offline) throw http.ClientException('offline');
          return http.Response(
            jsonEncode([
              {
                'id': 'c1',
                'type': 'DIRECT',
                'participants': [
                  {'userId': 'u-2', 'handle': 'maya', 'displayName': 'Maya'},
                ],
                'unreadCount': 2,
                'muted': false,
                'isRequest': false,
              },
            ]),
            200,
            headers: {'content-type': 'application/json'},
          );
        }),
    );
    await api.restore();
    final messages = MessageService(api, store, () => 'u-me');
    expect(await messages.cachedInbox(), isNull, reason: 'nothing cached yet');

    await messages.inbox();
    await Future<void>.delayed(Duration.zero);
    offline = true;
    await expectLater(messages.inbox(), throwsA(anything));
    final cached = await messages.cachedInbox();
    expect(cached!.single.id, 'c1');
    expect(cached.single.unreadCount, 2);

    await store.clearSessionScoped();
    expect(await messages.cachedInbox(), isNull, reason: 'other people\'s content goes on sign-out');
  });
}
