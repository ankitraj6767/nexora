import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/services/comment_service.dart';

import 'comment_owner_review_test.dart'
    show fixture, postId, commentId, commentRoute, receipt, replace;
import 'comment_gif_read_scope_test.dart' show assetId, media;
import 'support/harness.dart';

const configPath = '/api/v1/meta/config';
const editPath = '/api/v1/comments/$commentId';
final created = DateTime.now().toUtc().subtract(const Duration(minutes: 1));
final modified = DateTime.now().toUtc();
const oldText = 'Synthetic own prior comment';
const editedText = 'Synthetic own edited comment';
Map<String, Object?> policy({int seconds = 300, int chars = 2000}) => {
  'commentEditWindowSeconds': seconds,
  'commentBodyMaxChars': chars,
};
Map<String, Object?> row({
  String text = oldText,
  bool gif = false,
  bool held = false,
  String owner = 'u-me',
  bool edited = false,
  String? id,
  String? date,
}) => {
  ...receipt(author: owner, id: id ?? commentId, held: held),
  'body': text,
  'createdAt': date ?? created.toIso8601String(),
  'editedAt': edited ? modified.toIso8601String() : null,
  'replyCount': 0,
  'reactionCount': 0,
  'canModerate': false,
  'pinned': false,
  if (gif) 'gif': media(),
};
Comment parsed(Map<String, Object?> value) =>
    Comment.fromJson(Map<String, dynamic>.from(value));
TestHarness editFixture({bool gif = false, bool held = false}) {
  final h = fixture();
  h.backend
    ..on('GET', configPath, (_) => policy())
    ..on('GET', commentRoute, (_) => [row(gif: gif, held: held)]);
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

Future<void> openMenu(WidgetTester t) async {
  await t.tap(find.byTooltip((await english()).postMoreOptions).last);
  await t.pumpAndSettle();
}

Future<void> openEditor(WidgetTester t) async {
  await openMenu(t);
  await t.tap(find.text((await english()).commentEditTitle));
  await t.pumpAndSettle();
}

Future<void> editText(WidgetTester t, String text) async {
  await t.enterText(find.byKey(const Key('comment-edit-field')), text);
  await t.pumpAndSettle();
}

Future<void> save(WidgetTester t) async {
  await t.tap(find.byKey(const Key('comment-edit-save')));
  await t.pumpAndSettle();
}

Future<Comment> edit(
  TestHarness h,
  Comment selected, {
  String body = editedText,
  bool Function()? current,
}) => h.services.comments.editExact(
  selected,
  body: body,
  owner: 'u-me',
  scopeCurrent: current ?? () => true,
);
void main() {
  test(
    'actual fresh policy requires integer positive config and exact timestamp/own edit window',
    () async {
      final h = editFixture();
      await h.boot();
      final config = await h.services.comments.currentEditPolicy();
      expect(config?.maxChars, 2000);
      expect(config?.allows(parsed(row()), 'u-me', modified), true);
      expect(
        config?.allows(parsed(row(owner: 'other')), 'u-me', modified),
        false,
      );
      expect(
        config?.allows(parsed(row(date: 'malformed')), 'u-me', modified),
        false,
      );
      expect(
        config?.allows(
          parsed(row()),
          'u-me',
          created.add(const Duration(seconds: 301)),
        ),
        false,
      );
      for (final bad in [
        <String, Object?>{},
        policy(seconds: 0),
        {'commentEditWindowSeconds': '300', 'commentBodyMaxChars': 2000},
        http.Response(
          jsonEncode(policy()),
          200,
          headers: {'content-type': 'application/json', 'age': '1'},
        ),
      ]) {
        h.backend.on('GET', configPath, (_) => bad);
        expect(await h.services.comments.currentEditPolicy(), isNull);
        await expectLater(
          edit(h, parsed(row())),
          throwsA(isA<CommentEditPreflightUnavailable>()),
        );
      }
      expect(h.backend.calls('PATCH', editPath), isEmpty);
    },
  );
  test(
    'exact own native200 body-only preserves actual immutable GIF and reheld state',
    () async {
      final h = editFixture(gif: true);
      await h.boot();
      h.backend.on(
        'PATCH',
        editPath,
        (_) => row(text: editedText, gif: true, held: true, edited: true),
      );
      final result = await edit(h, parsed(row(gif: true)));
      expect(result.gif?.id, assetId);
      expect(result.pendingReview, true);
      expect(result.editedAt, modified);
      expect(jsonDecode(h.backend.calls('PATCH', editPath).single.body), {
        'body': editedText,
      });
    },
  );
  test(
    'blank GIF caption, unchanged text, old window and invalid own projection never send',
    () async {
      final h = editFixture(gif: true);
      await h.boot();
      for (final body in ['', '   ', oldText]) {
        await expectLater(
          edit(h, parsed(row(gif: true)), body: body),
          throwsA(isA<CommentEditPreflightUnavailable>()),
        );
      }
      await expectLater(
        edit(h, parsed(row(owner: 'other'))),
        throwsA(isA<CommentEditPreflightUnavailable>()),
      );
      await expectLater(
        edit(h, parsed(row(date: '2020-01-01T00:00:00Z'))),
        throwsA(isA<CommentEditPreflightUnavailable>()),
      );
      expect(h.backend.calls('PATCH', editPath), isEmpty);
    },
  );
  test(
    'attempted wrong identity, changed/missing GIF or edited timestamp and false-held receipts review-only',
    () async {
      final h = editFixture(gif: true);
      await h.boot();
      for (final bad in [
        row(text: editedText, gif: false, edited: true),
        {
          ...row(text: editedText, gif: true, edited: true),
          'gif': {...media(), 'id': 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},
        },
        {
          ...row(text: editedText, gif: true, edited: true),
          'gifUnavailable': true,
        },
        row(text: editedText, gif: true, edited: false),
        row(text: editedText, gif: true, edited: true, owner: 'wrong'),
        {
          ...row(text: editedText, gif: true, edited: true),
          'state': 'HELD',
          'pendingReview': false,
        },
        FakeBackend.json(row(text: editedText, gif: true, edited: true), 201),
      ]) {
        h.backend.on('PATCH', editPath, (_) => bad);
        await expectLater(
          edit(h, parsed(row(gif: true))),
          throwsA(isA<ApiException>()),
        );
      }
      expect(h.backend.calls('PATCH', editPath), hasLength(7));
    },
  );
  test(
    'late old owner fresh config prevents PATCH to replacement session',
    () async {
      final h = editFixture();
      await h.boot();
      final barrier = Completer<Object?>(), started = Completer<void>();
      h.backend.on('GET', configPath, (_) {
        started.complete();
        return barrier.future;
      });
      final action = edit(h, parsed(row()));
      final expectation = expectLater(
        action,
        throwsA(isA<CommentEditPreflightUnavailable>()),
      );
      await started.future;
      await replace(h);
      barrier.complete(policy());
      await expectation;
      expect(h.backend.calls('PATCH', editPath), isEmpty);
    },
  );
  testWidgets(
    'actual post current own edit dialog preflights exact thread; confirmed edited body and label',
    (t) async {
      final h = editFixture();
      await open(t, h);
      h.backend.on('PATCH', editPath, (_) {
        final target = row(text: editedText, edited: true);
        h.backend.on('GET', commentRoute, (_) => [target]);
        return target;
      });
      await openEditor(t);
      expect(find.text(oldText), findsWidgets);
      await editText(t, editedText);
      await save(t);
      expect(h.backend.calls('PATCH', editPath), hasLength(1));
      expect(find.text(editedText), findsOneWidget);
      expect(find.text((await english()).commentEditedLabel), findsOneWidget);
      expect(
        h.backend
            .calls('GET', commentRoute)
            .any((r) => r.url.queryParameters['showMuted'] == 'true'),
        false,
      );
    },
  );
  testWidgets(
    'actual reel edit caption preserves GIF, held receipt and nonblank save only',
    (t) async {
      final h = editFixture(gif: true);
      await open(t, h, reel: true);
      h.backend.on('PATCH', editPath, (_) {
        final target = row(
          text: editedText,
          gif: true,
          held: true,
          edited: true,
        );
        h.backend.on('GET', commentRoute, (_) => [target]);
        return target;
      });
      await openEditor(t);
      await editText(t, '');
      expect(
        t
            .widget<TextButton>(find.byKey(const Key('comment-edit-save')))
            .onPressed,
        isNull,
      );
      await editText(t, editedText);
      await save(t);
      expect(jsonDecode(h.backend.calls('PATCH', editPath).single.body), {
        'body': editedText,
      });
      expect(find.text(editedText), findsOneWidget);
      expect(find.byKey(const Key('comment-gif-original')), findsOneWidget);
      expect(find.text((await english()).commentEditedLabel), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets('changed first read prevents stale edit dialog and dispatch', (
    t,
  ) async {
    final h = editFixture();
    await open(t, h);
    await openMenu(t);
    h.backend.on(
      'GET',
      commentRoute,
      (_) => [row(text: 'Other current text', edited: true)],
    );
    await t.tap(find.text((await english()).commentEditTitle));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('comment-edit-field')), findsNothing);
    expect(h.backend.calls('PATCH', editPath), isEmpty);
    expect(find.text('Other current text'), findsOneWidget);
  });
  testWidgets(
    'changed current row after dialog prevents stale write without auto replay',
    (t) async {
      final h = editFixture();
      await open(t, h);
      await openEditor(t);
      await editText(t, editedText);
      h.backend.on(
        'GET',
        commentRoute,
        (_) => [row(text: 'Concurrent current body', edited: true)],
      );
      await save(t);
      expect(h.backend.calls('PATCH', editPath), isEmpty);
      expect(find.text('Concurrent current body'), findsOneWidget);
    },
  );
  testWidgets(
    'attempted503 remains explicit current read review and draft; no automatic second PATCH',
    (t) async {
      final h = editFixture();
      await open(t, h);
      await openEditor(t);
      await editText(t, editedText);
      h.backend.on(
        'PATCH',
        editPath,
        (_) => http.Response(
          '{}',
          503,
          headers: {'content-type': 'application/json'},
        ),
      );
      await save(t);
      expect(h.backend.calls('PATCH', editPath), hasLength(1));
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await openMenu(t);
      final l = await english();
      expect(find.text(l.commentEditTitle), findsNothing);
      expect(find.text(l.commentModerationRefresh), findsOneWidget);
      expect(find.text(editedText), findsOneWidget);
      await t.tap(find.text(l.commentModerationRefresh));
      await t.pumpAndSettle();
      expect(h.backend.calls('PATCH', editPath), hasLength(1));
    },
  );
  testWidgets('old owner open edit dialog hides old draft and cannot PATCH', (
    t,
  ) async {
    final h = editFixture();
    await open(t, h);
    await openEditor(t);
    await editText(t, editedText);
    await replace(h);
    await t.pumpAndSettle();
    expect(find.byKey(const Key('comment-edit-field')), findsNothing);
    expect(find.text(editedText), findsNothing);
    expect(h.backend.calls('PATCH', editPath), isEmpty);
  });
}
