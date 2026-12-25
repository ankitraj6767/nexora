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
  Future<({Outbox outbox, Map<String, String> stored, List<http.Request> requests, LocalStore store})> build({
    required Future<http.Response> Function(http.Request request, int callCount) handler,
    Map<String, String>? localData,
    String owner = 'u-me',
    bool Function()? canDispatch,
  }) async {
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
    await api.restore();
    final store = LocalStore(inMemorySecureStorage(data));
    return (
      outbox: Outbox(store: store, posts: PostService(api), messages: MessageService(api, store, () => owner), messageOwner: () => owner, messageCanDispatch: canDispatch),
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
          'id': '11111111-1111-4111-8111-111111111111',
          'conversationId': 'c1',
          'senderId': 'u-me',
          'body': body['body'],
          'clientId': body['clientId'],
          'sentAt': '2025-01-01T00:00:00Z',
          'media': <Object>[], 'attachments': <Object>[],
          'replyToMessageId': body['replyToMessageId'],
        },
        'delivered': true,
      }),
      201,
      headers: {'content-type': 'application/json'},
    );
  }

  test('a queued message is keyed by its clientId, persisted, and listed for its conversation', () async {
    final harness = await build(handler: (request, _) async => sent(request));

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
    final harness = await build(handler: (request, _) async => sent(request));
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'hi', clientId: 'm1');
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'hi', clientId: 'm1');
    expect(harness.outbox.pendingCount, 1);
  });

  test('draining sends to the conversation with the clientId and announces the stored message', () async {
    final harness = await build(handler: (request, _) async => sent(request));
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
    expect(announced.single.id, '11111111-1111-4111-8111-111111111111');
    expect(announced.single.clientId, 'm-client-1', reason: 'what the conversation matches its bubble on');
    await subscription.cancel();
  });

  test('ambiguous send survives restart as review-only, never automatically or blindly retried', () async {
    final harness = await build(handler: (request, count) async {
      throw http.ClientException('lost response');
    });
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'still here', clientId: 'm-same');
    await harness.outbox.drain();
    expect(harness.outbox.pendingMessagesFor('c1'), isEmpty);
    expect(harness.outbox.failedMessagesFor('c1').single.body, 'still here');
    await harness.outbox.drain();
    await harness.outbox.retryFailed('m-same');
    expect(harness.requests, hasLength(1));
    final restarted = await build(handler: (request, _) async => sent(request), localData: harness.stored);
    await restarted.outbox.load();
    expect(restarted.outbox.failedMessagesFor('c1').single.key, 'm-same');
    await restarted.outbox.drain();
    expect(restarted.requests, isEmpty);
    final replacement = await build(handler: (request, _) async => sent(request),
        localData: harness.stored, owner: 'replacement');
    await replacement.outbox.load();
    expect(replacement.outbox.failedMessagesFor('c1'), isEmpty);
    await replacement.outbox.drain();
    expect(replacement.requests, isEmpty);
  });

  test('conflict remains review-only, other senders and wrong bodies cannot reconcile it', () async {
    final harness = await build(handler: (request, count) async => http.Response(
      jsonEncode({'error': {'code': 'CONFLICT', 'message': 'Conflict'}}),
      409, headers: {'content-type': 'application/json'}));
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'original', clientId: 'm-r');
    await harness.outbox.drain();
    await harness.outbox.retryFailed('m-r');
    expect(harness.requests, hasLength(1));
    Message receipt({String sender = 'u-me', String text = 'original'}) => Message.fromJson({
      'id': '11111111-1111-4111-8111-111111111111', 'conversationId': 'c1',
      'senderId': sender, 'body': text, 'clientId': 'm-r', 'sentAt': '2025-01-01T00:00:00Z',
    });
    await harness.outbox.reconcileMessage(receipt(sender: 'other'));
    await harness.outbox.reconcileMessage(receipt(text: 'changed'));
    expect(harness.outbox.failedMessagesFor('c1'), hasLength(1));
    await harness.outbox.reconcileMessage(receipt());
    expect(harness.outbox.failedMessagesFor('c1'), isEmpty);
  });

  test('cached owner can compose offline; only later validation dispatches the first attempt', () async {
    var validated = false;
    final harness = await build(handler: (request, _) async => sent(request),
        canDispatch: () => validated);
    await harness.outbox.enqueueMessage(conversationId: 'c1', body: 'offline text', clientId: 'm-cached');
    await harness.outbox.drain();
    expect(harness.requests, isEmpty);
    expect(harness.outbox.pendingMessagesFor('c1').single.body, 'offline text');
    validated = true;
    await harness.outbox.drain();
    expect(harness.requests, hasLength(1));
    expect(harness.outbox.pendingMessagesFor('c1'), isEmpty);
  });

  test('a queued message survives a restart', () async {
    final localData = <String, String>{};
    final first = await build(handler: (request, _) async => sent(request), localData: localData);
    await first.outbox.enqueueMessage(conversationId: 'c9', body: 'after restart', clientId: 'm-restart');

    final second = await build(handler: (request, _) async => sent(request), localData: localData);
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
