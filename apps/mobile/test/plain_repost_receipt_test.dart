import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'support/harness.dart';

const root = '11111111-1111-4111-8111-111111111111';
const wrapper = '22222222-2222-4222-8222-222222222222';
const own = '33333333-3333-4333-8333-333333333333';
Map<String, Object?> target({
  String id = root,
  int count = 4,
  bool repost = false,
}) => {
  'id': id,
  'body': 'Synthetic visible post',
  'authorId': 'other',
  'isOwn': false,
  'allowReshare': true,
  'shareCount': count,
  'audience': 'PUBLIC',
  if (repost) 'kind': 'REPOST',
  if (repost) 'originalPost': {'id': root, 'body': 'Root', 'authorId': 'other'},
};
Map<String, Object?> receipt({String original = root}) => {
  'id': own,
  'authorId': 'u-me',
  'isOwn': true,
  'kind': 'REPOST',
  'state': 'PUBLISHED',
  'pendingApproval': false,
  'audience': 'PUBLIC',
  'shareCount': 99,
  'originalPost': {'id': original, 'authorId': 'other'},
};
String share(String id) => '/api/v1/posts/$id/share';
Future<TestHarness> open(WidgetTester t, Post post) async {
  final h = TestHarness();
  await h.boot();
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: SingleChildScrollView(child: PostCard(post: post)),
    ),
  );
  await t.pumpAndSettle();
  return h;
}

Future<void> choose(WidgetTester t) async {
  final l = await english();
  await t.tap(find.byIcon(Icons.repeat));
  await t.pumpAndSettle();
  await t.tap(find.text(l.postRepost));
  await t.pump();
}

void main() {
  testWidgets(
    'exact plain repost never invents increment and reads actual displayed count',
    (t) async {
      final post = Post.fromJson(target());
      final h = await open(t, post);
      final held = Completer<Object?>();
      h.backend
        ..on('POST', share(root), (_) => held.future)
        ..on('GET', '/api/v1/posts/$root', (_) => target(count: 4));
      await choose(t);
      expect(post.shareCount, 4);
      expect(h.backend.calls('POST', share(root)), hasLength(1));
      held.complete(FakeBackend.json(receipt(), 201));
      await t.pumpAndSettle();
      expect(post.shareCount, 4);
      expect(h.backend.calls('GET', '/api/v1/posts/$root'), hasLength(1));
      expect(find.text((await english()).postReposted), findsOneWidget);
    },
  );
  testWidgets(
    'repost of repost confirms collapsed root but reads wrapper count only',
    (t) async {
      final post = Post.fromJson(target(id: wrapper, count: 3, repost: true));
      final h = await open(t, post);
      h.backend
        ..on('POST', share(wrapper), (_) => FakeBackend.json(receipt(), 201))
        ..on(
          'GET',
          '/api/v1/posts/$wrapper',
          (_) => target(id: wrapper, count: 2, repost: true),
        );
      await choose(t);
      await t.pumpAndSettle();
      expect(post.shareCount, 2);
      expect(h.backend.calls('GET', '/api/v1/posts/$wrapper'), hasLength(1));
      expect(h.backend.calls('GET', '/api/v1/posts/$root'), isEmpty);
      expect(find.text((await english()).postReposted), findsOneWidget);
    },
  );
  testWidgets(
    'wrong original receipt stays review-only and count is unchanged',
    (t) async {
      final post = Post.fromJson(target());
      final h = await open(t, post);
      h.backend.on(
        'POST',
        share(root),
        (_) => FakeBackend.json(receipt(original: 'wrong'), 201),
      );
      await choose(t);
      await t.pumpAndSettle();
      final l = await english();
      expect(post.shareCount, 4);
      expect(find.text(l.postRepostUnconfirmed), findsOneWidget);
      expect(find.text(l.postReposted), findsNothing);
      expect(h.backend.calls('GET', '/api/v1/posts/$root'), isEmpty);
      await t.tap(find.byIcon(Icons.repeat));
      await t.pumpAndSettle();
      expect(
        t.widget<ListTile>(find.widgetWithText(ListTile, l.postRepost)).enabled,
        isFalse,
      );
      expect(h.backend.calls('POST', share(root)), hasLength(1));
    },
  );
  testWidgets(
    'late old-owner repost receipt cannot read count or acknowledge new session',
    (t) async {
      final post = Post.fromJson(target());
      final h = await open(t, post);
      final held = Completer<Object?>();
      h.backend.on('POST', share(root), (_) => held.future);
      await choose(t);
      expect(h.backend.calls('POST', share(root)), hasLength(1));
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'repost-new-owner',
          refreshToken: 'repost-new-refresh',
        ),
      );
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'other-owner'},
      );
      await h.services.session.refreshProfile();
      held.complete(FakeBackend.json(receipt(), 201));
      await t.pumpAndSettle();
      expect(post.shareCount, 4);
      expect(h.backend.calls('GET', '/api/v1/posts/$root'), isEmpty);
      expect(find.text((await english()).postReposted), findsNothing);
    },
  );
}
