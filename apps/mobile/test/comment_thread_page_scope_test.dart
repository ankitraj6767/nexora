import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';

import 'support/harness.dart';

const postId = '11111111-1111-4111-8111-111111111111';
const post = '/api/v1/posts/$postId';
const comments = '$post/comments';
const cursor = 'opaque-signed-thread-page';
Map<String, Object?> row(
  String id,
  String? body, {
  bool collapsed = false,
  List<Object?> replies = const [],
  String? parent,
}) => {
  'id': id,
  'postId': postId,
  'authorId': 'other',
  'authorDisplayName': 'Synthetic actor',
  'authorHandle': 'other',
  'body': body,
  'collapsed': collapsed,
  'state': 'PUBLISHED',
  'pendingReview': false,
  'isOwn': false,
  'canReply': true,
  'canModerate': false,
  'depth': parent == null ? 0 : 1,
  'parentCommentId': ?parent,
  'createdAt': '2026-12-27T00:00:00Z',
  'replies': replies,
};
http.Response page(
  List<Object?> items, {
  String? next,
  String? contentType = 'application/json',
}) => http.Response(
  jsonEncode(items),
  200,
  headers: {'content-type': ?contentType, 'X-Next-Cursor': ?next},
);
TestHarness fixture() {
  final h = TestHarness();
  h.backend.on(
    'GET',
    post,
    (_) => {
      'id': postId,
      'authorId': 'other',
      'body': 'Synthetic post',
      'canReply': true,
      'commentCount': 30,
    },
  );
  return h;
}

Future<void> open(WidgetTester t, TestHarness h, {bool reel = false}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(414, 896);
  addTearDown(t.view.resetDevicePixelRatio);
  addTearDown(t.view.resetPhysicalSize);
  await h.boot();
  await pumpScreen(
    t,
    h,
    reel
        ? const Scaffold(body: ReelCommentsSheet(postId: postId))
        : const PostDetailScreen(postId: postId),
  );
  await t.pumpAndSettle();
}

Future<void> more(
  WidgetTester t, {
  bool reel = false,
  bool settle = true,
}) async {
  final finder = find.byKey(
    Key(reel ? 'reel-comments-more' : 'post-comments-more'),
  );
  await t.ensureVisible(finder);
  await t.tap(finder);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 200));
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
}

void main() {
  testWidgets(
    'ordinary comments expose signed continuation and append exact subsequent page',
    (t) async {
      final h = fixture();
      h.backend.on('GET', comments, (r) {
        final q = r.url.queryParameters;
        expect(q['sort'], 'RELEVANT');
        expect(q.containsKey('after'), isFalse);
        return q['cursor'] == null
            ? page([row('c1', 'First root')], next: cursor)
            : page([row('c2', 'Later root')]);
      });
      await open(t, h);
      expect(find.text('First root'), findsOneWidget);
      await more(t);
      expect(find.text('Later root'), findsOneWidget);
      expect(
        h.backend.calls('GET', comments).last.url.queryParameters['cursor'],
        cursor,
      );
      expect(find.byKey(const Key('post-comments-more')), findsNothing);
    },
  );
  testWidgets(
    'empty filtered page is not terminal while raw cursor continues',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        comments,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], next: cursor)
            : page([row('c2', 'Visible continuation')]),
      );
      await open(t, h);
      final l = await english();
      expect(find.text(l.postNoComments), findsNothing);
      await more(t);
      expect(find.text('Visible continuation'), findsOneWidget);
    },
  );
  testWidgets('late old sort page cannot overwrite new current sort chain', (
    t,
  ) async {
    final h = fixture();
    final held = Completer<Object?>();
    h.backend.on('GET', comments, (r) {
      final q = r.url.queryParameters;
      if (q['sort'] == 'NEWEST') return page([row('new', 'New sort current')]);
      if (q['cursor'] != null) return held.future;
      return page([row('old', 'Prior sort')], next: cursor);
    });
    await open(t, h);
    await more(t, settle: false);
    final l = await english();
    await t.ensureVisible(find.text(l.commentSortNewest));
    await t.tap(find.text(l.commentSortNewest));
    await t.pumpAndSettle();
    expect(find.text('New sort current'), findsOneWidget);
    held.complete(page([row('stale', 'Late old sort text')]));
    await t.pumpAndSettle();
    expect(find.text('Late old sort text'), findsNothing);
    expect(find.text('New sort current'), findsOneWidget);
  });
  testWidgets(
    'later-page nested muted reveal uses exact same signed cursor and only target body',
    (t) async {
      final h = fixture();
      h.backend.on('GET', comments, (r) {
        final q = r.url.queryParameters;
        if (q['cursor'] == null) {
          return page([row('first', 'First root')], next: cursor);
        }
        expect(q['cursor'], cursor);
        final reveal = q['showMuted'] == 'true';
        return page([
          row(
            'parent',
            'Later root',
            replies: [
              row(
                'muted',
                reveal ? 'Selected muted body' : null,
                collapsed: true,
                parent: 'parent',
              ),
            ],
          ),
          row(
            'other',
            reveal ? 'Unselected muted body' : null,
            collapsed: true,
          ),
        ]);
      });
      await open(t, h);
      await more(t);
      final l = await english();
      final show = find.text(l.commentMutedShow).first;
      await t.ensureVisible(show);
      await t.tap(show);
      await t.pumpAndSettle();
      final q = h.backend.calls('GET', comments).last.url.queryParameters;
      expect(q['cursor'], cursor);
      expect(q['sort'], 'RELEVANT');
      expect(q['showMuted'], 'true');
      expect(find.text('Selected muted body'), findsOneWidget);
      expect(find.text('Unselected muted body'), findsNothing);
    },
  );
  testWidgets(
    'invalid continuation header preserves known comments and offers read-only retry',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        comments,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([row('first', 'Known root')], next: cursor)
            : page([row('next', 'Unconfirmed root')], next: ''),
      );
      await open(t, h);
      await more(t);
      expect(find.text('Known root'), findsOneWidget);
      expect(find.text('Unconfirmed root'), findsNothing);
      expect(find.text((await english()).stateLoadMoreFailed), findsOneWidget);
    },
  );
  testWidgets('late old-owner continuation never displays old content', (
    t,
  ) async {
    final h = fixture();
    final held = Completer<Object?>();
    h.backend.on(
      'GET',
      comments,
      (r) => r.url.queryParameters['cursor'] == null
          ? page([row('first', 'Prior owner root')], next: cursor)
          : held.future,
    );
    await open(t, h);
    await more(t, settle: false);
    await replace(h);
    held.complete(page([row('late', 'Private prior owner page')]));
    await t.pumpAndSettle();
    expect(find.text('Private prior owner page'), findsNothing);
    expect(find.text('Prior owner root'), findsNothing);
  });
  testWidgets(
    'reel empty continuation and later muted reveal share exact companion cursor',
    (t) async {
      final h = fixture();
      h.backend.on('GET', comments, (r) {
        final q = r.url.queryParameters;
        if (q['cursor'] == null) return page([], next: cursor);
        expect(q['cursor'], cursor);
        return page([
          row(
            'later',
            q['showMuted'] == 'true' ? 'Reel selected muted text' : null,
            collapsed: true,
          ),
        ]);
      });
      await open(t, h, reel: true);
      final l = await english();
      expect(find.text(l.postNoComments), findsNothing);
      await more(t, reel: true);
      await t.tap(find.text(l.commentMutedShow));
      await t.pumpAndSettle();
      expect(find.text('Reel selected muted text'), findsOneWidget);
      expect(
        h.backend.calls('GET', comments).last.url.queryParameters['cursor'],
        cursor,
      );
    },
  );
}
