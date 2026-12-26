import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';
import 'package:nexora_mobile/src/models/comment.dart';

import 'support/harness.dart';

const reelPath = '/api/v1/shortvideos/feed';
const reelReaction = '/api/v1/reactions/POST/post';
const commentReaction = '/api/v1/reactions/COMMENT/comment';
Map<String, Object?> reel({
  String owner = 'other',
  String caption = 'Synthetic reel',
}) => {
  'id': 'reel',
  'postId': 'post',
  'authorId': owner,
  'caption': caption,
  'authorDisplayName': 'Owner',
  'durationMs': 1000,
};
Map<String, Object?> tally(String? own, {int total = 0}) => {
  'total': total,
  'breakdown': total == 0 ? <String, int>{} : {own ?? 'LIKE': total},
  'ownReaction': ?own,
};
Future<void> openReel(WidgetTester t, TestHarness h) async {
  h.backend.on('GET', reelPath, (_) => {'items':[reel()],'nextCursor':null,'totalCount':null});
  await h.boot();
  await pumpScreen(t, h, const ReelsScreen());
  await t.pumpAndSettle();
}

Future<Comment> openComment(
  WidgetTester t,
  TestHarness h, {
  String? current,
}) async {
  await h.boot();
  final comment = Comment.fromJson({
    'id': 'comment',
    'postId': 'post',
    'authorId': 'other',
    'authorHandle': 'other',
    'authorDisplayName': 'Other',
    'body': 'Synthetic comment',
    'state': 'PUBLISHED',
    'viewerReaction': ?current,
    'reactionCount': current == null ? 0 : 2,
  });
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: CommentTile(
        comment: comment,
        onReply: (_) {},
        onChanged: () async {},
      ),
    ),
  );
  await t.pumpAndSettle();
  return comment;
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
}

void main() {
  testWidgets('reel exact current 200 reaction adopts actual count', (t) async {
    final h = TestHarness();
    await openReel(t, h);
    h.backend.on('PUT', reelReaction, (_) => tally('LIKE', total: 7));
    await t.tap(find.byIcon(Icons.favorite_border));
    await t.pumpAndSettle();
    expect(find.byIcon(Icons.favorite), findsOneWidget);
    expect(find.text('7'), findsOneWidget);
    expect(h.services.outbox.reviewedReactionFor('POST', 'post'), isNull);
  });
  testWidgets(
    'reel malformed receipt stays review, only current exact GET can reconcile',
    (t) async {
      final h = TestHarness();
      await openReel(t, h);
      h.backend.on('PUT', reelReaction, (_) => tally('LOVE', total: 2));
      await t.tap(find.byIcon(Icons.favorite_border));
      await t.pumpAndSettle();
      expect(h.services.outbox.reviewedReactionFor('POST', 'post'), isNotNull);
      expect(find.byIcon(Icons.error_outline), findsOneWidget);
      h.backend.on('GET', reelReaction, (_) => tally('LIKE', total: 5));
      await t.tap(find.byIcon(Icons.error_outline));
      await t.pumpAndSettle();
      expect(h.services.outbox.reviewedReactionFor('POST', 'post'), isNull);
      expect(find.byIcon(Icons.favorite), findsOneWidget);
      expect(find.text('5'), findsOneWidget);
      expect(h.backend.calls('PUT', reelReaction), hasLength(1));
    },
  );
  testWidgets(
    'comment exact 200 sets actual reaction summary and removal exact200 count',
    (t) async {
      final h = TestHarness();
      final c = await openComment(t, h);
      h.backend.on('PUT', commentReaction, (_) => tally('LIKE', total: 8));
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      expect(c.viewerReaction, 'LIKE');
      expect(c.reactionCount, 8);
      h.backend.on('DELETE', commentReaction, (_) => tally(null, total: 3));
      await t.tap(find.byIcon(Icons.thumb_up_alt_rounded));
      await t.pumpAndSettle();
      expect(c.viewerReaction, isNull);
      expect(c.reactionCount, 3);
    },
  );
  testWidgets(
    'comment wrong receipt uses read-only actual state, no new writes',
    (t) async {
      final h = TestHarness();
      final c = await openComment(t, h);
      h.backend.on('PUT', commentReaction, (_) => tally('LOVE', total: 9));
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      expect(c.viewerReaction, isNull);
      expect(c.reactionCount, 0);
      expect(
        h.services.outbox.reviewedReactionFor('COMMENT', 'comment'),
        isNotNull,
      );
      h.backend.on('GET', commentReaction, (_) => tally(null, total: 3));
      await t.tap(find.byIcon(Icons.error_outline));
      await t.pumpAndSettle();
      expect(c.reactionCount, 3);
      expect(
        h.services.outbox.reviewedReactionFor('COMMENT', 'comment'),
        isNotNull,
      );
      h.backend.on('GET', commentReaction, (_) => tally('LIKE', total: 6));
      await t.tap(find.byIcon(Icons.error_outline));
      await t.pumpAndSettle();
      expect(c.viewerReaction, 'LIKE');
      expect(c.reactionCount, 6);
      expect(h.backend.calls('PUT', commentReaction), hasLength(1));
    },
  );
  testWidgets(
    'genuine offline own comment desired-state drains once and adopts real count',
    (t) async {
      final h = TestHarness();
      final c = await openComment(t, h);
      h.services.network.reportDevice(false);
      h.backend.offline = true;
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      expect(h.backend.calls('PUT', commentReaction), isEmpty);
      expect(
        h.services.outbox
            .pendingReactionFor('COMMENT', 'comment')
            ?.reactionType,
        'LIKE',
      );
      h.backend.offline = false;
      h.backend.on('PUT', commentReaction, (_) => tally('LIKE', total: 4));
      await h.services.outbox.drain();
      await t.pumpAndSettle();
      expect(c.reactionCount, 4);
      expect(h.backend.calls('PUT', commentReaction), hasLength(1));
    },
  );
  testWidgets(
    'late old-owner comment response never updates replacement or attributable queue',
    (t) async {
      final h = TestHarness();
      final c = await openComment(t, h);
      final held = Completer<Object?>();
      h.backend.on('PUT', commentReaction, (_) => held.future);
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      expect(h.backend.calls('PUT', commentReaction), hasLength(1));
      await replace(h);
      held.complete(tally('LIKE', total: 9));
      await t.pumpAndSettle();
      expect(c.reactionCount, isNot(9));
      expect(
        h.services.outbox.reviewedReactionFor('COMMENT', 'comment'),
        isNull,
      );
    },
  );
  testWidgets(
    'late reel response is retired on replacement owner and no old queue remains visible',
    (t) async {
      final h = TestHarness();
      await openReel(t, h);
      final held = Completer<Object?>();
      h.backend.on('PUT', reelReaction, (_) => held.future);
      await t.tap(find.byIcon(Icons.favorite_border));
      await t.pumpAndSettle();
      h.backend.on(
        'GET',
        reelPath,
        (_) => {'items':[reel(owner: 'replacement-owner', caption: 'New synthetic reel')],
          'nextCursor':null,'totalCount':null},
      );
      await replace(h);
      held.complete(tally('LIKE', total: 9));
      await t.pumpAndSettle();
      expect(find.text('9'), findsNothing);
      expect(h.services.outbox.reviewedReactionFor('POST', 'post'), isNull);
      expect(h.backend.calls('PUT', reelReaction), hasLength(1));
    },
  );
}
