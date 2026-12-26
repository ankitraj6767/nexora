import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';

import 'support/harness.dart';

const id = '11111111-1111-4111-8111-111111111111';
const cid = '22222222-2222-4222-8222-222222222222';
const post = '/api/v1/posts/$id';
const comments = '$post/comments';
const body = 'Synthetic reel comment';
Map<String, Object?> postView({int count = 2}) => {
  'id': id,
  'authorId': 'other',
  'body': 'Synthetic reel',
  'canReply': true,
  'commentCount': count,
};
Map<String, Object?> receipt({String owner = 'u-me', bool held = false}) => {
  'id': cid,
  'postId': id,
  'authorId': owner,
  'authorDisplayName': 'Own',
  'authorHandle': 'me',
  'body': body,
  'isOwn': true,
  'collapsed': false,
  'createdAt': '2026-12-27T00:00:00Z',
  'depth': 0,
  'state': held ? 'HELD' : 'PUBLISHED',
  'pendingReview': held,
  'canReply': true,
  'replies': <Object>[],
};
TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on('GET', post, (_) => postView())
    ..on('GET', comments, (_) => <Object>[]);
  return h;
}

Future<void> open(WidgetTester t, TestHarness h, List<int> counts) async {
  await h.boot();
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: ReelCommentsSheet(postId: id, onCountChanged: counts.add),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> send(WidgetTester t, {bool settle = true}) async {
  await t.enterText(find.byKey(const Key('reel-comments-field')), body);
  await t.pump();
  await t.tap(find.byKey(const Key('reel-comments-send')));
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
    (_) => {...viewerProfile, 'userId': 'other-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  testWidgets(
    'exact held companion POST adopts actual absolute comment count and no invented increment',
    (t) async {
      final h = fixture();
      final counts = <int>[];
      await open(t, h, counts);
      h.backend.on('POST', comments, (r) {
        expect(r.headers['Idempotency-Key'], isNotEmpty);
        h.backend
          ..on('GET', post, (_) => postView(count: 9))
          ..on('GET', comments, (_) => [receipt(held: true)]);
        return FakeBackend.json(receipt(held: true), 201);
      });
      await send(t);
      expect(counts, [9]);
      expect(find.text(body), findsOneWidget);
      expect(find.text((await english()).postCommentHeld), findsNWidgets(2));
    },
  );
  testWidgets(
    'mismatched owner receipt stays own review and cannot blindly send duplicate',
    (t) async {
      final h = fixture();
      final counts = <int>[];
      await open(t, h, counts);
      h.backend.on(
        'POST',
        comments,
        (_) => FakeBackend.json(receipt(owner: 'wrong-owner'), 201),
      );
      await send(t);
      expect(counts, isEmpty);
      expect(
        find.text((await english()).commentReviewRequired),
        findsOneWidget,
      );
      expect(h.services.outbox.reviewedCommentsFor(id).single.body, body);
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await send(t);
      expect(h.backend.calls('POST', comments), hasLength(1));
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', comments), hasLength(1));
    },
  );
  testWidgets(
    'genuine offline comment stays own pending, exact drain adopts current count',
    (t) async {
      final h = fixture();
      final counts = <int>[];
      await open(t, h, counts);
      h.services.network.reportDevice(false);
      h.backend.offline = true;
      await send(t);
      expect(h.backend.calls('POST', comments), isEmpty);
      expect(h.services.outbox.pendingCommentsFor(id).single.body, body);
      expect(counts, isEmpty);
      h.backend.offline = false;
      h.backend.on('POST', comments, (_) {
        h.backend
          ..on('GET', post, (_) => postView(count: 5))
          ..on('GET', comments, (_) => [receipt()]);
        return FakeBackend.json(receipt(), 201);
      });
      await h.services.outbox.drain();
      await t.pumpAndSettle();
      expect(counts, [5]);
      expect(find.text(body), findsOneWidget);
    },
  );
  testWidgets(
    'late old-owner receipt cannot display or alter reel count in replacement session',
    (t) async {
      final h = fixture();
      final counts = <int>[];
      await open(t, h, counts);
      final held = Completer<Object?>();
      h.backend.on('POST', comments, (_) => held.future);
      await send(t, settle: false);
      expect(h.backend.calls('POST', comments), hasLength(1));
      await replace(h);
      held.complete(FakeBackend.json(receipt(), 201));
      await t.pumpAndSettle();
      expect(counts, isEmpty);
      expect(find.text(body), findsNothing);
      expect(h.services.outbox.reviewedCommentsFor(id), isEmpty);
    },
  );
}
