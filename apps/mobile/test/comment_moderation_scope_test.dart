import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/models/comment.dart';

import 'support/harness.dart';

const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const postId = '33333333-3333-4333-8333-333333333333';
const path = '/api/v1/comments/$id';
Map<String, Object?> row({
  String commentId = id,
  bool own = false,
  bool moderate = true,
  bool pinned = false,
  String state = 'PUBLISHED',
  bool collapsed = false,
  String body = 'Synthetic comment',
}) => {
  'id': commentId,
  'postId': postId,
  'authorId': own ? 'u-me' : 'other',
  'authorHandle': own ? 'me' : 'other',
  'authorDisplayName': 'Synthetic actor',
  'body': collapsed ? null : body,
  'state': state,
  'pendingReview': state == 'HELD',
  'pinned': pinned,
  'canModerate': moderate,
  'isOwn': own,
  'canReply': true,
  'createdAt': '2026-12-27T00:00:00Z',
  'depth': 0,
  'collapsed': collapsed,
  'replies': <Object>[],
};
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

Future<void> open(
  WidgetTester t,
  TestHarness h,
  Comment c,
  VoidCallback changed, {
  Future<String?> Function(Comment)? reveal,
}) async {
  await h.boot();
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: CommentTile(
        comment: c,
        onReply: (_) {},
        onChanged: () async => changed(),
        onRevealMuted: reveal,
      ),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> menu(WidgetTester t, String label) async {
  await t.tap(find.byTooltip((await english()).postMoreOptions));
  await t.pumpAndSettle();
  await t.tap(find.text(label));
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'pin exact current comment200 desired pinned, malformed other ID is unconfirmed',
    (t) async {
      final h = TestHarness();
      var changes = 0;
      await open(t, h, Comment.fromJson(row()), () => changes++);
      h.backend.on(
        'PUT',
        '$path/pin',
        (_) => row(commentId: otherId, pinned: true),
      );
      final l = await english();
      await menu(t, l.commentPin);
      expect(changes, 0);
      expect(find.text(l.commentPinned), findsNothing);
      expect(find.text(l.commentModerationUnconfirmed), findsOneWidget);
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.postMoreOptions));
      await t.pumpAndSettle();
      expect(find.text(l.commentPin), findsNothing);
      expect(find.text(l.commentModerationRefresh), findsOneWidget);
      expect(h.backend.calls('PUT', '$path/pin'), hasLength(1));
    },
  );
  testWidgets(
    'exact pin receipt refreshes and confirms only actual desired state',
    (t) async {
      final h = TestHarness();
      var changes = 0;
      await open(t, h, Comment.fromJson(row()), () => changes++);
      h.backend.on('PUT', '$path/pin', (_) => row(pinned: true));
      final l = await english();
      await menu(t, l.commentPin);
      expect(changes, 1);
      expect(find.text(l.commentPinned), findsOneWidget);
    },
  );
  testWidgets(
    'old own delete confirmation never dispatches after target replacement',
    (t) async {
      final h = TestHarness();
      await h.boot();
      final selected = ValueNotifier(Comment.fromJson(row(own: true)));
      addTearDown(selected.dispose);
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: ValueListenableBuilder<Comment>(
            valueListenable: selected,
            builder: (context, c, _) => CommentTile(
              comment: c,
              onReply: (_) {},
              onChanged: () async {},
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      final l = await english();
      await menu(t, l.actionDelete);
      selected.value = Comment.fromJson(row(commentId: otherId, own: true));
      await t.pumpAndSettle();
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionDelete),
        ),
      );
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', path), isEmpty);
      expect(h.backend.calls('DELETE', '/api/v1/comments/$otherId'), isEmpty);
    },
  );
  testWidgets(
    'strict empty204 hide selected published row only, malformed204 no refresh',
    (t) async {
      final h = TestHarness();
      var changes = 0;
      await open(t, h, Comment.fromJson(row()), () => changes++);
      h.backend.on('POST', '$path/hide', (_) => http.Response('null', 204));
      final l = await english();
      await menu(t, l.commentHide);
      expect(changes, 0);
      expect(find.text(l.commentModerationUnconfirmed), findsOneWidget);
    },
  );
  testWidgets(
    'held comments genuinely approve, never offer fake keep-hidden mutation',
    (t) async {
      final h = TestHarness();
      await h.boot();
      var changes = 0;
      h.backend.on('POST', '$path/approve', (_) => row());
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: HeldCommentsSection(
            comments: [Comment.fromJson(row(state: 'HELD'))],
            onChanged: () async => changes++,
          ),
        ),
      );
      await t.pumpAndSettle();
      final l = await english();
      expect(find.text(l.commentHeldKeepHidden), findsNothing);
      await t.tap(find.text(l.commentApprove));
      await t.pumpAndSettle();
      expect(changes, 1);
      expect(find.text(l.commentHeldApproved), findsOneWidget);
      expect(h.backend.calls('POST', '$path/hide'), isEmpty);
    },
  );
  testWidgets('late old owner held approval cannot adopt or show old text', (
    t,
  ) async {
    final h = TestHarness();
    await h.boot();
    var changes = 0;
    final held = Completer<Object?>();
    h.backend.on('POST', '$path/approve', (_) => held.future);
    await pumpScreen(
      t,
      h,
      Scaffold(
        body: HeldCommentsSection(
          comments: [Comment.fromJson(row(state: 'HELD'))],
          onChanged: () async => changes++,
        ),
      ),
    );
    await t.pumpAndSettle();
    final l = await english();
    await t.tap(find.text(l.commentApprove));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(h.backend.calls('POST', '$path/approve'), hasLength(1));
    await replace(h);
    held.complete(row());
    await t.pumpAndSettle();
    expect(changes, 0);
    expect(find.text(l.commentHeldApproved), findsNothing);
    expect(find.text('Synthetic comment'), findsNothing);
  });
  testWidgets(
    'old muted reveal result cannot unveil text under reused comment tile',
    (t) async {
      final h = TestHarness();
      await h.boot();
      final selected = ValueNotifier(Comment.fromJson(row(collapsed: true)));
      addTearDown(selected.dispose);
      final held = Completer<String?>();
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: ValueListenableBuilder<Comment>(
            valueListenable: selected,
            builder: (context, c, _) => CommentTile(
              comment: c,
              onReply: (_) {},
              onChanged: () async {},
              onRevealMuted: (_) => held.future,
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.commentMutedShow));
      await t.pump();
      selected.value = Comment.fromJson(
        row(commentId: otherId, collapsed: true),
      );
      await t.pump();
      held.complete('Old muted words');
      await t.pumpAndSettle();
      expect(find.text('Old muted words'), findsNothing);
      expect(find.text(l.commentMutedCollapsed), findsOneWidget);
    },
  );
  testWidgets(
    'current own delete only exact empty204 reloads after confirmation',
    (t) async {
      final h = TestHarness();
      var changes = 0;
      await open(t, h, Comment.fromJson(row(own: true)), () => changes++);
      h.backend.on('DELETE', path, (_) => http.Response('', 204));
      final l = await english();
      await menu(t, l.actionDelete);
      expect(h.backend.calls('DELETE', path), isEmpty);
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionDelete),
        ),
      );
      await t.pumpAndSettle();
      expect(h.backend.calls('DELETE', path), hasLength(1));
      expect(changes, 1);
    },
  );
  testWidgets(
    'held approval wrong terminal state remains review, never offers no-op hide',
    (t) async {
      final h = TestHarness();
      await h.boot();
      var changes = 0;
      h.backend.on('POST', '$path/approve', (_) => row(state: 'HELD'));
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: HeldCommentsSection(
            comments: [Comment.fromJson(row(state: 'HELD'))],
            onChanged: () async => changes++,
          ),
        ),
      );
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.commentApprove));
      await t.pumpAndSettle();
      expect(changes, 0);
      expect(find.text(l.commentHeldApproved), findsNothing);
      expect(find.text(l.commentModerationUnconfirmed), findsOneWidget);
      expect(find.text(l.commentModerationRefresh), findsOneWidget);
      expect(find.text(l.commentHeldKeepHidden), findsNothing);
      expect(h.backend.calls('POST', '$path/hide'), isEmpty);
    },
  );
  testWidgets(
    'muted reveal late old owner result never exposes text or previous actor comment',
    (t) async {
      final h = TestHarness();
      final held = Completer<String?>();
      await open(
        t,
        h,
        Comment.fromJson(row(collapsed: true)),
        () {},
        reveal: (_) => held.future,
      );
      final l = await english();
      await t.tap(find.text(l.commentMutedShow));
      await t.pump();
      await replace(h);
      held.complete('Former owner private reveal');
      await t.pumpAndSettle();
      expect(find.text('Former owner private reveal'), findsNothing);
      expect(find.text(l.commentMutedCollapsed), findsNothing);
    },
  );
}
