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
    'id': '11111111-1111-4111-8111-111111111111',
    'isOwn': true, 'state':'PUBLISHED','pendingApproval':false,
    'authorId': 'u1',
    'body': 'queued while offline',
    'audience': 'PUBLIC',
  };

  Future<({Outbox outbox, Map<String, String> stored, List<http.Request> requests})> build({
    required Future<http.Response> Function(http.Request request, int callCount) handler,
  }) async {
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

    await api.restore();
    final store = LocalStore(inMemorySecureStorage(localData));
    return (
      outbox: Outbox(store: store, posts: PostService(api), messageOwner:()=>'u1'),
      stored: localData,
      requests: requests,
    );
  }

  test('enqueue persists the post and counts it as pending', () async {
    final harness = await build(handler: (_, _) async => http.Response('{}', 201));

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

    final first = Outbox(store: store, posts: PostService(api),messageOwner:()=>'u1');
    await first.enqueue(body: 'survives', audience: 'FRIENDS');

    // A fresh instance over the same storage is what a cold start looks like.
    final second = Outbox(store: store, posts: PostService(api),messageOwner:()=>'u1');
    await second.load();

    expect(second.pendingCount, 1);
    expect(second.entries.single.body, 'survives');
    expect(second.entries.single.audience, 'FRIENDS');
  });

  test('drain sends an Idempotency-Key and clears the entry on success', () async {
    final harness = await build(handler: (_, _) async => http.Response(jsonEncode(postJson), 201,headers:{'content-type':'application/json'}));

    await harness.outbox.enqueue(body: 'queued while offline', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;
    await harness.outbox.drain();

    expect(harness.requests.single.headers['Idempotency-Key'], key);
    expect(harness.outbox.pendingCount, 0);
  });

  test('attempted transport failure remains own durable review and never replays', () async {
    var attempt = 0;
    final harness = await build(handler: (_, callCount) async {
      attempt = callCount;
      throw Exception('synthetic lost response');
    });
    await harness.outbox.enqueue(body: 'queued while offline', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;
    await harness.outbox.drain();
    expect(harness.outbox.pendingCount, 0);
    expect(harness.outbox.reviewedPosts.single.key, key);
    expect(harness.outbox.reviewedPosts.single.body, 'queued while offline');
    expect((jsonDecode(harness.stored['nx_mutation_queue']!) as List).single['postNeverAttempted'],isFalse);
    await harness.outbox.drain();
    expect(attempt, 1);
    expect(harness.requests.map((r)=>r.headers['Idempotency-Key']).toSet(),{key});
  });

  test('the key satisfies the server grammar', () async {
    final harness = await build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'a', audience: 'PUBLIC');
    final key = harness.outbox.entries.single.key;

    // IdempotencyScope refuses anything outside 8–128 chars of [A-Za-z0-9-_:.], and answers 400. A key the
    // server rejects would make every queued post permanently unsendable.
    expect(key.length, greaterThanOrEqualTo(8));
    expect(key.length, lessThanOrEqualTo(128));
    expect(RegExp(r'^[A-Za-z0-9\-_:.]+$').hasMatch(key), isTrue);
  });

  test('two posts queued in quick succession get different keys', () async {
    final harness = await build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.enqueue(body: 'one', audience: 'PUBLIC');
    await harness.outbox.enqueue(body: 'two', audience: 'PUBLIC');

    // A collision would make the second post replay the first one's response and silently vanish.
    expect(harness.outbox.entries.map((e) => e.key).toSet().length, 2);
  });

  test('a server refusal remains durable own review with its reason', () async {
    final harness = await build(handler: (_, _) async => http.Response(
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
    expect(harness.outbox.reviewedPosts.single.body, 'too long');
    expect(harness.outbox.reviewedPosts.single.lastError, 'That post is too long.');
  });

  test('drain stops at the first transport failure, preserving order', () async {
    final harness = await build(handler: (_, _) async => throw Exception('no network'));

    await harness.outbox.enqueue(body: 'first', audience: 'PUBLIC');
    await harness.outbox.enqueue(body: 'second', audience: 'PUBLIC');
    await harness.outbox.drain();

    // One attempt, not two: if one send could not reach the server neither can the next, and these are
    // somebody's posts in the order they wrote them.
    expect(harness.requests.length, 1);
    expect(harness.outbox.pendingCount, 1);
    expect(harness.outbox.entries.first.body, 'second');
    expect(harness.outbox.reviewedPosts.single.body,'first');
  });

  test('IDEMPOTENCY_UNAVAILABLE keeps review without replay or false success', () async {
    final harness = await build(handler: (_, _) async => http.Response(
          jsonEncode({
            'error': {'code': 'IDEMPOTENCY_UNAVAILABLE', 'message': 'Try again shortly.'}
          }),
          503,
        ));

    await harness.outbox.enqueue(body: 'hello', audience: 'PUBLIC');
    await harney(harness);

    // Either the store is down or the first attempt is still in flight. Both mean "try again", not "this
    // post is bad" — dropping it here would lose a post that was about to succeed.
    expect(harness.outbox.pendingCount, 0);
    expect(harness.outbox.reviewedPosts.single.body,'hello');
    expect(harness.outbox.failed, isEmpty);
  });

  test('clear empties the queue and its storage, for sign-out', () async {
    final harness = await build(handler: (_, _) async => http.Response('{}', 201));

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
    final harness = await build(handler: (_, callCount) async {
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

    firstResponse.complete(http.Response(jsonEncode(postJson), 201,headers:{'content-type':'application/json'}));
    await oldDrain;
    expect(harness.outbox.isDraining, isTrue, reason: 'the new drain is still waiting');
    expect(harness.outbox.pendingCount,1);
    expect(harness.outbox.reviewedPosts,isEmpty);
    expect(harness.requests, hasLength(2));
    expect(harness.outbox.failed, isEmpty);

    nextResponse.complete(http.Response(jsonEncode({...postJson,'body':'new account'}), 201,headers:{'content-type':'application/json'}));
    await newDrain;
    expect(harness.outbox.pendingCount, 0);
    expect(harness.outbox.isDraining, isFalse);
    expect(harness.stored['nx_mutation_queue'], '[]');
  });

  test('drain is a no-op when the queue is empty', () async {
    final harness = await build(handler: (_, _) async => http.Response('{}', 201));

    await harness.outbox.drain();

    expect(harness.requests, isEmpty);
  });
  test('legacy unbound post never dispatches or appears in own review', () async {
    final h = await build(handler: (_,_) async => throw StateError('must not send'));
    h.stored['nx_mutation_queue']=jsonEncode([{
      'key':'legacy-post-key','kind':'post','body':'legacy private text','audience':'PUBLIC',
      'createdAt':'2026-12-26T00:00:00Z',
    }]);
    await h.outbox.load();
    await h.outbox.drain();
    expect(h.requests,isEmpty);
    expect(h.outbox.pendingCount,0);
    expect(h.outbox.reviewedPosts,isEmpty);
  });

  test('same owner reviewed post survives restart but is never dispatched', () async {
    final local=<String,String>{};
    final requests=<http.Request>[];
    final api=NexoraApiClient(tokenStore:TokenStore(inMemorySecureStorage({
      'nx_access_token':'old-access','nx_refresh_token':'old-refresh',
    })),httpClient:MockClient((request)async{
      requests.add(request);throw http.ClientException('synthetic lost outcome');
    }));
    await api.restore();
    final store=LocalStore(inMemorySecureStorage(local));
    final first=Outbox(store:store,posts:PostService(api),messageOwner:()=> 'u1');
    final entry=await first.enqueue(body:'recover exact text',audience:'PRIVATE');
    await first.drain();
    final second=Outbox(store:store,posts:PostService(api),messageOwner:()=> 'u1');
    await second.load();await second.drain();
    expect(second.reviewedPosts.single.key,entry.key);
    expect(second.reviewedPosts.single.body,'recover exact text');
    expect(requests,hasLength(1));
    final other=Outbox(store:store,posts:PostService(api),messageOwner:()=> 'other');
    await other.load();await other.drain();
    expect(other.reviewedPosts,isEmpty);expect(requests,hasLength(1));
  });

}

/// Drains, awaiting the same way the production caller does.
Future<void> harney(({Outbox outbox, Map<String, String> stored, List<http.Request> requests}) harness) =>
    harness.outbox.drain();
