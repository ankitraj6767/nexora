import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';
import 'support/harness.dart';

const feed = '/api/v1/shortvideos/feed';
const post = '/api/v1/posts/post';
const comments = '$post/comments';
const reaction = '/api/v1/reactions/POST/post';
const bookmark = '$post/bookmark';
Map<String, Object?> reel({
  String owner = 'u-me',
  String caption = 'old reel',
}) => {
  'id': 'reel',
  'postId': 'post',
  'authorId': owner,
  'caption': caption,
  'authorDisplayName': 'Owner',
  'durationMs': 1000,
};
Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-reel-page',
      refreshToken: 'replacement-r',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'other-owner'},
  );
  await h.services.session.refreshProfile();
}

void main() {
  test('delete reel requires exact 204', () async {
    final h = TestHarness();
    await h.boot();
    addTearDown(h.services.dispose);
    const path = '/api/v1/shortvideos/reel';
    h.backend.on('DELETE', path, (_) => FakeBackend.json({}, 200));
    await expectLater(h.services.stories.deleteReel('reel'), throwsA(anything));
    h.backend.on('DELETE', path, (_) => http.Response('', 204));
    await h.services.stories.deleteReel('reel');
    expect(h.backend.calls('DELETE', path), hasLength(2));
  });

  testWidgets('reel reaction and bookmark have one in-flight action each', (
    t,
  ) async {
    final h = TestHarness();
    final reactionGate = Completer<void>(), bookmarkGate = Completer<void>();
    h.backend
      ..on('GET', feed, (_) => {'items':[reel()],'nextCursor':null,'totalCount':null})
      ..on('PUT', reaction, (_) async {
        await reactionGate.future;
        return {'total':1,'breakdown':{'LIKE':1},'ownReaction':'LIKE'};
      })
      ..on('PUT', bookmark, (request) async {
        expect(jsonDecode(request.body),{'preserveExisting':true});
        await bookmarkGate.future;
        return {'postId':'post','savedAt':'2026-12-26T00:00:00Z','created':true};
      });
    await h.boot();
    await pumpScreen(t, h, const ReelsScreen());
    await t.pumpAndSettle();
    await t.tap(find.byIcon(Icons.favorite_border));
    await t.pump();
    await t.tap(find.byIcon(Icons.favorite));
    await t.pump();
    await t.tap(find.byIcon(Icons.bookmark_border));
    await t.pump();
    expect(find.byIcon(Icons.bookmark),findsNothing);
    await t.tap(find.byIcon(Icons.bookmark_border));
    await t.pump();
    expect(h.backend.calls('PUT', reaction), hasLength(1));
    expect(h.backend.calls('DELETE', reaction), isEmpty);
    expect(h.backend.calls('PUT', bookmark), hasLength(1));
    expect(h.backend.calls('DELETE', bookmark), isEmpty);
    reactionGate.complete();
    bookmarkGate.complete();
    await t.pumpAndSettle();
    expect(find.byIcon(Icons.bookmark),findsOneWidget);
  });
  testWidgets(
    'old edit sheet retires after owner replacement without dispatch',
    (t) async {
      final h = TestHarness();
      h.backend.on('GET', feed, (_) => {'items':[reel()],'nextCursor':null,'totalCount':null});
      await h.boot();
      await pumpScreen(t, h, const ReelsScreen());
      await t.pumpAndSettle();
      await t.tap(find.byIcon(Icons.more_vert));
      await t.pumpAndSettle();
      await t.enterText(
        find.byKey(const Key('reel-edit-caption')),
        'private draft',
      );
      h.backend.on(
        'GET',
        feed,
        (_) => {'items':[reel(owner: 'other-owner', caption: 'new account reel')],'nextCursor':null,'totalCount':null},
      );
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('private draft'), findsNothing);
      expect(find.byKey(const Key('reel-edit-delete')), findsNothing);
      expect(h.backend.calls('PATCH', post), isEmpty);
      expect(h.backend.calls('DELETE', '/api/v1/shortvideos/reel'), isEmpty);
    },
  );
  testWidgets('late comment page not exposed to replacement owner', (t) async {
    final h = TestHarness();
    final gate = Completer<void>();
    h.backend
      ..on('GET', comments, (_) async {
        await gate.future;
        return [
          {
            'id': 'comment',
            'postId': 'post',
            'authorId': 'u-me',
            'body': 'private old comment',
          },
        ];
      })
      ..on('GET', post, (_) => {'id': 'post', 'canReply': true});
    await h.boot();
    await pumpScreen(
      t,
      h,
      const Scaffold(body: ReelCommentsSheet(postId: 'post')),
    );
    await t.pump();
    await replace(h);
    await t.pump();
    gate.complete();
    await t.pumpAndSettle();
    expect(find.text('private old comment'), findsNothing);
    expect(find.byKey(const Key('reel-comments-field')), findsNothing);
    expect(h.backend.calls('POST', comments), isEmpty);
  });
}
