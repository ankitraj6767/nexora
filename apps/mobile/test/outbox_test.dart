import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/outbox.dart';
import 'package:nexora_mobile/src/services/post_service.dart';

import 'support/fake_storage.dart';

/// Tests for the offline outbox.
///
/// The property that matters most is that **a retry carries the same idempotency key**. Everything else
/// about this class is bookkeeping; that one detail is what makes it safe rather than a duplicate-post
/// generator, and it is only correct because the server now honours `Idempotency-Key`.
void main() {
  const postJson = {
    'id': 'p1',
    'authorId': 'u1',
    'body': 'queued while offline',
    'audience': 'PUBLIC',
  };

  ({Outbox outbox, Map<String, String> stored, List<http.Request> requests}) build({
    required Future<http.Response> Function(http.Request request, int callCount) handler,
  }) {
    final localData = <String, String>{};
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

    final store = LocalStore(inMemorySecureStorage(localData));
    return (
      outbox: Outbox(store: store, posts: PostService(api)),
      stored: localData,
      requests: requests,
    );
  }

  test('enqueue persists the post and counts it as pending', () async {
    final harness = build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'hello', audience: 'PUBLIC');

    expect(harness.outbox.pendingCount, 1);
    expect(harness.stored.containsKey('nx_mutation_queue'), isTrue,
        reason: 'the text has to survive the process being killed');
  });

  test('a queued post survives a restart', () async {
    final localData = <String, String>{};
    final store = LocalStore(inMemorySecureStorage(localData));
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(<String, String>{})),
      httpClient: MockClient((_) async => http.Response('{}', 201)),
    );

    final first = Outbox(store: store, posts: PostService(api));
    await first.enqueue(body: 'survives', audience: 'FRIENDS');

    // A fresh instance over the same storage is what a cold start looks like.
    final second = Outbox(store: store, posts: PostService(api));
    await second.load();

    expect(second.pendingCount, 1);
    expect(second.entries.single.body, 'survives');
    expect(second.entries.single.audience, 'FRIENDS');
  });

  test('drain sends an Idempotency-Key and clears the entry on success', () async {
    final harness = build(handler: (_, _) async => http.Response(jsonEncode(postJson), 201));

    await harness.outbox.enqueue(body: 'queued while offline', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;
    await harness.outbox.drain();

    expect(harness.requests.single.headers['Idempotency-Key'], key);
    expect(harness.outbox.pendingCount, 0);
  });

  test('a retry after a transport failure reuses the original key', () async {
    var attempt = 0;
    final harness = build(handler: (_, callCount) async {
      attempt = callCount;
      if (callCount == 1) throw Exception('no network');
      return http.Response(jsonEncode(postJson), 201);
    });

    await harness.outbox.enqueue(body: 'queued while offline', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;

    await harness.outbox.drain();
    // First attempt failed at the transport, so nothing was created and the entry stays.
    expect(harness.outbox.pendingCount, 1);

    await harness.outbox.drain();

    expect(attempt, 2);
    // This is the assertion the whole design rests on. A fresh key on the retry would defeat the server's
    // dedupe in exactly the case it exists for — where the first request may have arrived and only the
    // response was lost — and would create a second post.
    expect(harness.requests.map((r) => r.headers['Idempotency-Key']).toSet(), {key});
    expect(harness.outbox.pendingCount, 0);
  });

  test('the key satisfies the server grammar', () async {
    final harness = build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'a', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;

    // IdempotencyScope refuses anything outside 8–128 chars of [A-Za-z0-9-_:.], and answers 400. A key the
    // server rejects would make every queued post permanently unsendable.
    expect(key.length, greaterThanOrEqualTo(8));
    expect(key.length, lessThanOrEqualTo(128));
    expect(RegExp(r'^[A-Za-z0-9\-_:.]+$').hasMatch(key), isTrue);
  });

  test('two posts queued in quick succession get different keys', () async {
    final harness = build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'one', audience: 'PUBLIC');
    await harness.outbox.enqueue(body: 'two', audience: 'PUBLIC');

    // A collision would make the second post replay the first one's response and silently vanish.
    expect(harness.outbox.entries.map((e) => e.key).toSet().length, 2);
  });

  test('a server refusal drops the entry and keeps the reason', () async {
    final harness = build(handler: (_, _) async => http.Response(
          jsonEncode({
            'error': {'code': 'VALIDATION_FAILED', 'message': 'That post is too long.'}
          }),
          422,
        ));

    await harness.outbox.enqueue(body: 'too long', audience: 'PUBLIC');
    await harness.outbox.drain();

    // Retrying a refusal on the merits would fail identically for ever, so it stops being queued — but the
    // text is kept so the user can still recover it.
    expect(harness.outbox.pendingCount, 0);
    expect(harness.outbox.failed.single.body, 'too long');
    expect(harness.outbox.failed.single.lastError, 'That post is too long.');
  });

  test('drain stops at the first transport failure, preserving order', () async {
    final harness = build(handler: (_, _) async => throw Exception('no network'));

    await harness.outbox.enqueue(body: 'first', audience: 'PUBLIC');
    await harness.outbox.enqueue(body: 'second', audience: 'PUBLIC');
    await harness.outbox.drain();

    // One attempt, not two: if one send could not reach the server neither can the next, and these are
    // somebody's posts in the order they wrote them.
    expect(harness.requests.length, 1);
    expect(harness.outbox.pendingCount, 2);
    expect(harness.outbox.entries.first.body, 'first');
  });

  test('IDEMPOTENCY_UNAVAILABLE keeps the entry rather than dropping it', () async {
    final harness = build(handler: (_, _) async => http.Response(
          jsonEncode({
            'error': {'code': 'IDEMPOTENCY_UNAVAILABLE', 'message': 'Try again shortly.'}
          }),
          503,
        ));

    await harness.outbox.enqueue(body: 'hello', audience: 'PUBLIC');
    await harney(harness);

    // Either the store is down or the first attempt is still in flight. Both mean "try again", not "this
    // post is bad" — dropping it here would lose a post that was about to succeed.
    expect(harness.outbox.pendingCount, 1);
    expect(harness.outbox.failed, isEmpty);
  });

  test('clear empties the queue and its storage, for sign-out', () async {
    final harness = build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'mine', audience: 'PUBLIC');
    await harness.outbox.clear();

    expect(harness.outbox.pendingCount, 0);
    // Content must not survive a sign-out on a shared device.
    expect(harness.stored['nx_mutation_queue'], '[]');
  });

  test('sign-out retires an in-flight drain without sending the old queue under a new session', () async {
    final firstSent = Completer<void>();
    final firstResponse = Completer<http.Response>();
    final nextSent = Completer<void>();
    final nextResponse = Completer<http.Response>();
    final harness = build(handler: (_, callCount) async {
      if (callCount == 1) {
        firstSent.complete();
        return firstResponse.future;
      }
      if (callCount == 2) {
        nextSent.complete();
        return nextResponse.future;
      }
      throw StateError('Retired entry unexpectedly dispatched');
    });

    await harness.outbox.enqueue(body: 'old first', audience: 'PUBLIC');
    await harness.outbox.enqueue(body: 'old second', audience: 'FRIENDS');
    final oldDrain = harness.outbox.drain();
    await firstSent.future;

    await harness.outbox.clear();
    final next = await harness.outbox.enqueue(body: 'new account', audience: 'PUBLIC');
    final newDrain = harness.outbox.drain();
    await nextSent.future;
    expect(harness.requests.last.headers['Idempotency-Key'], next.key);

    firstResponse.complete(http.Response(jsonEncode(postJson), 201));
    await oldDrain;
    expect(harness.outbox.isDraining, isTrue, reason: 'the new drain is still waiting');
    expect(harness.outbox.entries.single.key, next.key);
    expect(harness.requests, hasLength(2));
    expect(harness.outbox.failed, isEmpty);

    nextResponse.complete(http.Response(jsonEncode(postJson), 201));
    await newDrain;
    expect(harness.outbox.pendingCount, 0);
    expect(harness.outbox.isDraining, isFalse);
    expect(harness.stored['nx_mutation_queue'], '[]');
  });

  test('drain is a no-op when the queue is empty', () async {
    final harness = build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.drain();

    expect(harness.requests, isEmpty);
  });
}

/// Drains, awaiting the same way the production caller does.
Future<void> harney(({Outbox outbox, Map<String, String> stored, List<http.Request> requests}) harness) =>
    harness.outbox.drain();
