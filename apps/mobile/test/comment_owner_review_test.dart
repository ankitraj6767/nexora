import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';

import 'support/harness.dart';

const postId = '11111111-1111-4111-8111-111111111111';
const commentId = '22222222-2222-4222-8222-222222222222';
const postRoute = '/api/v1/posts/$postId';
const commentRoute = '$postRoute/comments';
const text = 'Synthetic private comment';
const privacy = '/api/v1/privacy/settings';
final consent = {
  'settings': [
    {
      'key': 'privacy.data.analytics_telemetry',
      'kind': 'BOOLEAN',
      'value': 'true',
      'defaultValue': 'true',
      'explicit': true,
    },
  ],
  'minor': false,
};
Map<String, Object?> post({int count = 4}) => {
  'id': postId,
  'authorId': 'other',
  'body': 'Public synthetic post',
  'audience': 'PUBLIC',
  'canReply': true,
  'commentCount': count,
};
Map<String, Object?> receipt({
  String author = 'u-me',
  String id = commentId,
  String target = postId,
  bool held = false,
  String? parent,
}) => {
  'id': id,
  'postId': target,
  'authorId': author,
  'authorHandle': 'ankit',
  'authorDisplayName': 'Own',
  'body': text,
  'createdAt': '2026-12-26T00:00:00Z',
  'depth': parent == null ? 0 : 1,
  'parentCommentId': ?parent,
  'isOwn': true,
  'canReply': true,
  'collapsed': false,
  'state': held ? 'HELD' : 'PUBLISHED',
  'pendingReview': held,
  'replies': <Object>[],
};
TestHarness fixture({Map<String, String>? storage}) {
  final h = TestHarness(storage: storage);
  h.backend
    ..on('GET', privacy, (_) => consent)
    ..on('GET', postRoute, (_) => post())
    ..on('GET', commentRoute, (_) => <Object>[]);
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await h.boot();
  await h.services.analytics.refreshConsent();
  await pumpScreen(t, h, const PostDetailScreen(postId: postId));
  await t.pumpAndSettle();
}

Future<void> send(WidgetTester t, {bool settle = true}) async {
  await t.enterText(find.byType(TextField), text);
  await t.tap(find.byTooltip((await english()).actionSend));
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
  }
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
  await h.services.analytics.refreshConsent();
}

List<Map<String, Object?>> events(TestHarness h) => h.services.analytics.queued
    .where((e) => e['name'] == 'comment_created')
    .toList();
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets(
    'exact held 201 uses actual server count and current owner event',
    (t) async {
      final h = fixture();
      await open(t, h);
      h.backend.on('POST', commentRoute, (request) {
        expect(request.headers['Idempotency-Key'], isNotEmpty);
        expect(jsonDecode(request.body), {'body': text});
        h.backend
          ..on('GET', postRoute, (_) => post(count: 7))
          ..on('GET', commentRoute, (_) => [receipt(held: true)]);
        return FakeBackend.json(receipt(held: true), 201);
      });
      await send(t);
      final l = await english();
      expect(find.text(text), findsOneWidget);
      expect(find.text(l.postCommentHeld), findsNWidgets(2));
      expect(
        find.descendant(
          of: find.byType(SnackBar),
          matching: find.text(l.postCommentHeld),
        ),
        findsOneWidget,
      );
      expect(t.widget<PostCard>(find.byType(PostCard)).post.commentCount, 7);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(events(h), hasLength(1));
      expect((events(h).single['properties'] as Map)['heldForReview'], true);
    },
  );
  testWidgets(
    'wrong receipt leaves durable own review and never blindly creates duplicate',
    (t) async {
      final h = fixture();
      await open(t, h);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(receipt(author: 'wrong-owner'), 201),
      );
      await send(t);
      final l = await english();
      expect(h.services.outbox.reviewedCommentsFor(postId).single.body, text);
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      expect(find.text(l.commentReviewRequired), findsOneWidget);
      expect(find.text(text), findsOneWidget);
      expect(events(h), isEmpty);
      expect(t.widget<PostCard>(find.byType(PostCard)).post.commentCount, 4);
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await send(t);
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
    },
  );
  testWidgets(
    'physical offline first attempt queue drains exact receipt only',
    (t) async {
      final h = fixture();
      await open(t, h);
      h.services.network.reportDevice(false);
      h.backend.offline = true;
      await send(t);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      expect(h.services.outbox.pendingCommentsFor(postId).single.body, text);
      h.backend.offline = false;
      h.backend.on('POST', commentRoute, (_) {
        h.backend
          ..on('GET', postRoute, (_) => post(count: 5))
          ..on('GET', commentRoute, (_) => [receipt()]);
        return FakeBackend.json(receipt(), 201);
      });
      await h.services.outbox.drain();
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(t.widget<PostCard>(find.byType(PostCard)).post.commentCount, 5);
      expect(
        events(h),
        isEmpty,
        reason: 'queued event is not newly inferred analytics',
      );
    },
  );
  testWidgets(
    'late previous owner receipt retires old thread and never logs new owner event',
    (t) async {
      final h = fixture();
      await open(t, h);
      final held = Completer<Object?>();
      h.backend.on('POST', commentRoute, (_) => held.future);
      await send(t, settle: false);
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      held.complete(FakeBackend.json(receipt(), 201));
      await t.pumpAndSettle();
      expect(find.text(text), findsNothing);
      expect(find.byType(PostCard), findsNothing);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(events(h), isEmpty);
    },
  );
  test(
    'attempted queued comment persists own review across restart and never resends',
    () async {
      final h = fixture();
      await h.boot();
      await h.services.outbox.enqueueComment(postId: postId, body: text);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => throw http.ClientException('Synthetic uncertain delivery'),
      );
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      expect(h.services.outbox.reviewedCommentsFor(postId).single.body, text);
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      final restart = fixture(storage: h.storage);
      await restart.boot();
      expect(
        restart.services.outbox.reviewedCommentsFor(postId).single.body,
        text,
      );
      await restart.services.outbox.drain();
      expect(restart.backend.calls('POST', commentRoute), isEmpty);
      await replace(restart);
      expect(restart.services.outbox.reviewedCommentsFor(postId), isEmpty);
    },
  );
  test(
    'unbound legacy comment and old owner pending text never send or display for replacement',
    () async {
      final h = fixture();
      await h.boot();
      await h.services.store.writeQueue([
        {
          'key': 'legacy',
          'kind': 'comment',
          'body': 'old unbound',
          'targetType': 'POST',
          'targetId': postId,
          'attempts': 0,
        },
      ]);
      await h.services.outbox.load();
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      await h.services.outbox.enqueueComment(postId: postId, body: text);
      await replace(h);
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  testWidgets(
    'manual discard removes only local reviewed text and posts nothing',
    (t) async {
      final h = fixture();
      await open(t, h);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(receipt(id: 'invalid'), 201),
      );
      await send(t);
      final l = await english();
      await t.tap(find.text(l.composerDiscard));
      await t.pumpAndSettle();
      expect(find.text(l.commentDiscardReviewBody), findsOneWidget);
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.composerDiscard),
        ),
      );
      await t.pumpAndSettle();
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
      expect(h.backend.calls('DELETE', '/api/v1/comments/*'), isEmpty);
    },
  );
}
