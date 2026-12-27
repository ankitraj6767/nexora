import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:image_picker/image_picker.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/services/comment_gif_upload.dart';
import 'package:nexora_mobile/src/widgets/comment_gif_composer.dart';

import 'comment_gif_read_scope_test.dart' show assetId, media, originalUrl;
import 'comment_gif_create_receipt_test.dart'
    show gifReceipt, configPath, assetPath;
import 'comment_owner_review_test.dart'
    show fixture, postId, postRoute, commentRoute, post, replace;
import 'support/harness.dart';

const add = Key('comment-gif-add'),
    check = Key('comment-gif-check'),
    remove = Key('comment-gif-remove'),
    cancel = Key('comment-gif-cancel');
const importPath = '/api/v1/media/gifs/import';
const trending = '/api/v1/media/gifs/trending';
const providerId = 'synthetic-provider-id';
const providerTitle = 'Synthetic GIF fixture';
const tickets = '/api/v1/media/tickets';
const storagePath = '/synthetic-gif-upload';
const complete = '/api/v1/media/$assetId/complete';
final gifBytes = Uint8List.fromList([
  0x47,
  0x49,
  0x46,
  0x38,
  0x39,
  0x61,
  1,
  0,
  1,
  0,
]);

Map<String, Object?> config({bool enabled = true, bool search = true}) => {
  'capabilities': {'gifComments': enabled, 'gifSearch': search},
  'gifProvider': 'tenor',
  'allowedImageTypes': ['image/gif'],
  'maxImageBytes': 1048576,
};
TestHarness gifFixture({bool enabled = true, bool search = true}) {
  final h = fixture();
  h.backend
    ..on('GET', configPath, (_) => config(enabled: enabled, search: search))
    ..on(
      'GET',
      trending,
      (_) => {
        'items': [
          {
            'id': providerId,
            'title': providerTitle,
            'previewUrl': 'https://example.invalid/synthetic-provider.gif',
            'previewWidth': 10,
            'previewHeight': 10,
          },
        ],
      },
    )
    ..on(
      'POST',
      importPath,
      (_) => FakeBackend.json(media(status: 'PROCESSING'), 201),
    )
    ..on('GET', assetPath, (_) => media());
  return h;
}

Future<void> open(
  WidgetTester t,
  TestHarness h, {
  bool reel = false,
  List<int>? counts,
}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(414, 896);
  addTearDown(t.view.resetDevicePixelRatio);
  addTearDown(t.view.resetPhysicalSize);
  await h.boot();
  await pumpScreen(
    t,
    h,
    reel
        ? Scaffold(
            body: ReelCommentsSheet(
              postId: postId,
              onCountChanged: counts?.add,
            ),
          )
        : const PostDetailScreen(postId: postId),
  );
  await t.pumpAndSettle();
}

Future<void> pick(WidgetTester t, {bool settle = true}) async {
  await t.tap(find.byKey(add));
  await t.pump();
  await t.pump(const Duration(milliseconds: 400));
  await t.pump();
  final l = await english();
  final tile = find.byWidgetPredicate(
    (w) =>
        w is Semantics &&
        w.properties.label == l.gifPickerSelect(providerTitle),
  );
  expect(tile, findsOneWidget);
  await t.tap(tile);
  if (settle) {
    await t.pumpAndSettle();
  } else {
    await t.pump();
    await t.pump(const Duration(milliseconds: 350));
  }
}

Future<void> send(WidgetTester t, {bool reel = false}) async {
  await t.tap(
    reel
        ? find.byKey(const Key('reel-comments-send'))
        : find.byTooltip((await english()).actionSend),
  );
  await t.pumpAndSettle();
}

void accepted(TestHarness h, {String caption = '', bool held = false}) {
  h.backend.on('POST', commentRoute, (_) {
    final row = gifReceipt(caption: caption, held: held);
    h.backend
      ..on('GET', postRoute, (_) => post(count: 9))
      ..on('GET', commentRoute, (_) => [row]);
    return FakeBackend.json(row, 201);
  });
}

CommentGifUpload uploadService(TestHarness h) =>
    CommentGifUpload(h.services.api, h.services.comments, h.services.media);

void main() {
  testWidgets(
    'default false keeps post and reel composer GIF affordance absent',
    (t) async {
      final h = gifFixture(enabled: false);
      await open(t, h);
      expect(find.byKey(add), findsNothing);
      expect(h.backend.calls('GET', trending), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
      final r = gifFixture(enabled: false);
      await open(t, r, reel: true);
      expect(find.byKey(add), findsNothing);
      expect(r.backend.calls('POST', importPath), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'real post composer provider selection exact own READY then blank GIF201, current count and no review',
    (t) async {
      final h = gifFixture();
      await open(t, h);
      await pick(t);
      expect(find.byKey(remove), findsOneWidget);
      expect(h.backend.calls('POST', importPath), hasLength(1));
      expect(jsonDecode(h.backend.calls('POST', importPath).single.body), {
        'providerId': providerId,
      });
      accepted(h);
      await send(t);
      expect(jsonDecode(h.backend.calls('POST', commentRoute).single.body), {
        'body': '',
        'gifMediaId': assetId,
      });
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(t.widget<PostCard>(find.byType(PostCard)).post.commentCount, 9);
      expect(find.byKey(remove), findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'real reel companion composer caption and GIF exact receipt adopts current total, never invents count',
    (t) async {
      final h = gifFixture();
      final counts = <int>[];
      await open(t, h, reel: true, counts: counts);
      await pick(t);
      await t.enterText(
        find.byKey(const Key('reel-comments-field')),
        'Synthetic caption',
      );
      await t.pump();
      accepted(h, caption: 'Synthetic caption', held: true);
      await send(t, reel: true);
      expect(jsonDecode(h.backend.calls('POST', commentRoute).single.body), {
        'body': 'Synthetic caption',
        'gifMediaId': assetId,
      });
      expect(counts, [9]);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(find.byKey(remove), findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'processing keeps send disabled until explicit current own status; unknown never reimports',
    (t) async {
      final h = gifFixture();
      h.backend.on('GET', assetPath, (_) => media(status: 'PROCESSING'));
      await open(t, h, reel: true);
      await pick(t);
      expect(find.byKey(check), findsOneWidget);
      expect(
        t
            .widget<IconButton>(find.byKey(const Key('reel-comments-send')))
            .onPressed,
        isNull,
      );
      h.backend.on(
        'GET',
        assetPath,
        (_) => http.Response(
          '{}',
          503,
          headers: {'content-type': 'application/json'},
        ),
      );
      await t.tap(find.byKey(check));
      await t.pumpAndSettle();
      expect(find.byKey(check), findsOneWidget);
      expect(h.backend.calls('POST', importPath), hasLength(1));
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      h.backend.on('GET', assetPath, (_) => media());
      await t.tap(find.byKey(check));
      await t.pumpAndSettle();
      expect(find.byKey(remove), findsOneWidget);
      expect(find.byKey(check), findsNothing);
      expect(
        t
            .widget<IconButton>(find.byKey(const Key('reel-comments-send')))
            .onPressed,
        isNotNull,
      );
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'cancel current pending GIF never deletes/queues/sends and exact text survives',
    (t) async {
      final h = gifFixture();
      h.backend.on('GET', assetPath, (_) => media(status: 'PROCESSING'));
      await open(t, h);
      await t.enterText(find.byType(TextField), 'Keep caption');
      await pick(t);
      await t.tap(find.byKey(cancel));
      await t.pumpAndSettle();
      expect(find.byKey(check), findsNothing);
      expect(find.text('Keep caption'), findsOneWidget);
      expect(h.backend.calls('DELETE', assetPath), isEmpty);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  testWidgets(
    'false capability after selected prevents attempted write; draft retained and no automatic replay',
    (t) async {
      final h = gifFixture();
      await open(t, h);
      await pick(t);
      h.backend.on('GET', configPath, (_) => config(enabled: false));
      await send(t);
      expect(find.byKey(remove), findsOneWidget);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'offline selected GIF is never queued as text or resent automatically',
    (t) async {
      final h = gifFixture();
      await open(t, h);
      await pick(t);
      h.services.network.reportDevice(false);
      h.backend.offline = true;
      await send(t);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      expect(h.services.outbox.reviewedCommentsFor(postId), isEmpty);
      expect(find.text((await english()).commentGifOnlineOnly), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'attempted 503 clears editor into neutral owner-only GIF review, no asset cleanup or replay',
    (t) async {
      final h = gifFixture();
      await open(t, h);
      await pick(t);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => http.Response(
          '{}',
          503,
          headers: {'content-type': 'application/json'},
        ),
      );
      await send(t);
      expect(
        h.services.outbox.reviewedCommentsFor(postId).single.commentGifMediaId,
        assetId,
      );
      expect(
        find.text((await english()).commentReviewRequired),
        findsOneWidget,
      );
      expect(find.text((await english()).commentGifAttachment), findsOneWidget);
      expect(find.byKey(remove), findsNothing);
      expect(h.backend.calls('DELETE', assetPath), isEmpty);
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
    },
  );
  testWidgets(
    'old owner while picker open retires exact sheet and no provider import',
    (t) async {
      final h = gifFixture();
      await open(t, h);
      await t.tap(find.byKey(add));
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      await t.pump();
      expect(find.byKey(const Key('gif-picker-search')), findsOneWidget);
      await replace(h);
      await t.pumpAndSettle();
      expect(find.byKey(const Key('gif-picker-search')), findsNothing);
      expect(h.backend.calls('POST', importPath), isEmpty);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  testWidgets(
    'old owner late import receipt never fetches own asset or sends replacement comment',
    (t) async {
      final h = gifFixture();
      final barrier = Completer<Object?>();
      h.backend.on('POST', importPath, (_) => barrier.future);
      await open(t, h);
      await pick(t, settle: false);
      expect(h.backend.calls('POST', importPath), hasLength(1));
      await replace(h);
      await t.pumpAndSettle();
      barrier.complete(FakeBackend.json(media(), 201));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', assetPath), isEmpty);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      expect(find.byKey(remove), findsNothing);
    },
  );
  test(
    'exact import wrong native201 or own ID mismatch never yields READY or reposts',
    () async {
      final h = gifFixture();
      await h.boot();
      final service = uploadService(h);
      h.backend.on('POST', importPath, (_) => FakeBackend.json(media(), 200));
      expect(await service.import(providerId, selected: () => true), isNull);
      expect(h.backend.calls('GET', assetPath), isEmpty);
      h.backend.on('POST', importPath, (_) => FakeBackend.json(media(), 201));
      h.backend.on(
        'GET',
        assetPath,
        (_) => {...media(), 'id': 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'},
      );
      expect(await service.import(providerId, selected: () => true), isNull);
      expect(h.backend.calls('POST', importPath), hasLength(2));
    },
  );
  test(
    'file upload existing exact ticket identity and current own READY read; invalid magic refuses any ticket',
    () async {
      final h = gifFixture(search: false);
      await h.boot();
      final service = uploadService(h);
      expect(
        await service.upload(
          Uint8List.fromList([1, 2, 3]),
          selected: () => true,
        ),
        isNull,
      );
      expect(h.backend.calls('POST', tickets), isEmpty);
      h.backend
        ..on(
          'POST',
          tickets,
          (_) => FakeBackend.json({
            'assetId': assetId,
            'url': 'https://storage.invalid$storagePath',
            'method': 'PUT',
            'headers': <String, String>{},
          }, 201),
        )
        ..on('PUT', storagePath, (_) => http.Response('', 200))
        ..on('POST', complete, (_) => media());
      final ready = await service.upload(gifBytes, selected: () => true);
      expect(ready?.gif?.id, assetId);
      expect(ready?.gif?.original.url, originalUrl);
      expect(h.backend.calls('POST', tickets), hasLength(1));
      expect(h.backend.calls('PUT', storagePath), hasLength(1));
      expect(h.backend.calls('POST', complete), hasLength(1));
      expect(h.backend.calls('GET', assetPath), hasLength(1));
    },
  );
  testWidgets(
    'gallery fallback with explicit invalid file selection never reaches provider or upload ticket',
    (t) async {
      final h = gifFixture(search: false);
      await h.boot();
      CommentGif? selected;
      var pending = false, fileCalls = 0;
      await pumpScreen(
        t,
        h,
        Scaffold(
          body: CommentGifComposer(
            scopeCurrent: () => true,
            selected: null,
            sending: false,
            onSelected: (gif) => selected = gif,
            onPending: (p) => pending = p,
            filePicker: () async {
              fileCalls++;
              return XFile.fromData(
                Uint8List.fromList([1, 2, 3]),
                name: 'fake.gif',
              );
            },
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(add));
      await t.pumpAndSettle();
      expect(fileCalls, 1);
      expect(selected, isNull);
      expect(pending, false);
      expect(h.backend.calls('POST', tickets), isEmpty);
      expect(h.backend.calls('POST', importPath), isEmpty);
      expect(find.text((await english()).composerNotAGif), findsOneWidget);
    },
  );
}
