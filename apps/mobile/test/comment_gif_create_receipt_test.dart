import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/services/comment_service.dart';

import 'comment_gif_read_scope_test.dart'
    show assetId, media, rendition, originalUrl, thumbnailUrl, expired;
import 'comment_owner_review_test.dart'
    show postId, commentRoute, receipt, fixture, replace, text;
import 'support/harness.dart';

const configPath = '/api/v1/meta/config';
const assetPath = '/api/v1/media/$assetId';
const otherAsset = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const parent = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const key = 'comment-fixture-key';

Map<String, Object?> config(Object? flag) => {
  'capabilities': {'gifComments': flag, 'gifSearch': false},
  'allowedImageTypes': ['image/gif'],
  'maxImageBytes': 1048576,
};
Map<String, Object?> gifReceipt({
  String caption = '',
  String? parentId,
  String owner = 'u-me',
  Object? gif,
  bool held = false,
  bool unavailable = false,
}) => {
  ...receipt(author: owner, parent: parentId, held: held),
  'body': caption,
  'gif': gif ?? media(),
  if (unavailable) 'gifUnavailable': true,
};

Future<TestHarness> ready({Map<String, String>? storage}) async {
  final h = fixture(storage: storage);
  await h.boot();
  h.backend.on('GET', configPath, (_) => config(true));
  h.backend.on('GET', assetPath, (_) => media());
  return h;
}

Future<Comment> create(
  TestHarness h, {
  String body = '',
  String? parentId,
  String? gifId = assetId,
  String idempotencyKey = key,
}) => h.services.comments.createExact(
  postId,
  body: body,
  parentCommentId: parentId,
  owner: 'u-me',
  idempotencyKey: idempotencyKey,
  gifMediaId: gifId,
);
void main() {
  test(
    'fresh primitive true exact config and own READY sanitized GIF create body and exact 201',
    () async {
      final h = await ready();
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(gifReceipt(), 201),
      );
      final c = await create(h);
      expect(c.gif?.id, assetId);
      expect(c.body, '');
      expect(c.authorId, 'u-me');
      final req = h.backend.calls('POST', commentRoute).single;
      expect(jsonDecode(req.body), {'body': '', 'gifMediaId': assetId});
      expect(req.headers['idempotency-key'], key);
      expect(h.backend.calls('GET', assetPath), hasLength(1));
      expect(
        h.backend.calls('GET', configPath).last.headers['cache-control'],
        contains('no-cache'),
      );
      expect(
        h.backend.calls('GET', assetPath).last.headers['cache-control'],
        contains('no-cache'),
      );
    },
  );
  test(
    'caption canonicalization and exact parent held GIF receipt stays genuinely held',
    () async {
      final h = await ready();
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(
          gifReceipt(
            caption: 'Synthetic\n\ncaption',
            parentId: parent,
            held: true,
          ),
          201,
        ),
      );
      final c = await create(
        h,
        body: ' Synthetic\n\n\ncaption ',
        parentId: parent,
      );
      expect(c.pendingReview, true);
      expect(c.gif?.id, assetId);
      expect(c.parentCommentId, parent);
      expect(jsonDecode(h.backend.calls('POST', commentRoute).single.body), {
        'body': ' Synthetic\n\n\ncaption ',
        'parentCommentId': parent,
        'gifMediaId': assetId,
      });
    },
  );
  test(
    'absent, false, string, stale/partial or malformed capability never reaches media or create route',
    () async {
      final h = await ready();
      for (final bad in [
        <String, Object?>{},
        config(false),
        config('true'),
        config(1),
        http.Response(
          jsonEncode(config(true)),
          200,
          headers: {'content-type': 'application/json', 'age': '20'},
        ),
        http.Response(
          jsonEncode(config(true)),
          200,
          headers: {'content-type': 'application/json', 'warning': 'stale'},
        ),
        http.Response(
          jsonEncode(config(true)),
          206,
          headers: {'content-type': 'application/json'},
        ),
      ]) {
        h.backend.on('GET', configPath, (_) => bad);
        await expectLater(
          create(h),
          throwsA(isA<CommentGifPreflightUnavailable>()),
        );
      }
      expect(h.backend.calls('GET', assetPath), isEmpty);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  test(
    'own media read wrong ID, processing, flattened, expired, denied or unknown prevents dispatch',
    () async {
      final h = await ready();
      for (final bad in [
        {...media(), 'id': otherAsset},
        media(status: 'PROCESSING'),
        media(kind: 'IMAGE'),
        media(renditions: [rendition('ORIGINAL', 'image/png', originalUrl)]),
        media(
          renditions: [
            rendition('ORIGINAL', 'image/gif', originalUrl, expiry: expired),
          ],
        ),
        http.Response('{}', 404, headers: {'content-type': 'application/json'}),
        http.Response('{}', 503, headers: {'content-type': 'application/json'}),
        http.Response(
          jsonEncode(media()),
          200,
          headers: {'content-type': 'application/json', 'age': '5'},
        ),
      ]) {
        h.backend.on('GET', assetPath, (_) => bad);
        await expectLater(
          create(h),
          throwsA(isA<CommentGifPreflightUnavailable>()),
        );
      }
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  test(
    'attempted wrong/missing/unavailable/malformed GIF receipt or wrong status remains unconfirmed',
    () async {
      final h = await ready();
      for (final bad in [
        FakeBackend.json(gifReceipt(gif: {...media(), 'id': otherAsset}), 201),
        FakeBackend.json({...gifReceipt(), 'gif': null}, 201),
        FakeBackend.json(gifReceipt(unavailable: true), 201),
        FakeBackend.json(
          gifReceipt(
            gif: media(
              renditions: [rendition('ORIGINAL', 'image/png', thumbnailUrl)],
            ),
          ),
          201,
        ),
        FakeBackend.json(gifReceipt(owner: 'other'), 201),
        FakeBackend.json(gifReceipt(parentId: parent), 201),
        FakeBackend.json(gifReceipt(), 200),
      ]) {
        h.backend.on('POST', commentRoute, (_) => bad);
        await expectLater(create(h), throwsA(isA<ApiException>()));
      }
      expect(h.backend.calls('POST', commentRoute), hasLength(7));
    },
  );
  test(
    'ordinary text create unchanged request and never preflights GIF; unexpected GIF receipt not accepted',
    () async {
      final h = await ready();
      final before = h.backend.calls('GET', configPath).length;
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(receipt(), 201),
      );
      expect((await create(h, body: text, gifId: null)).gif, isNull);
      expect(jsonDecode(h.backend.calls('POST', commentRoute).single.body), {
        'body': text,
      });
      expect(h.backend.calls('GET', configPath), hasLength(before));
      expect(h.backend.calls('GET', assetPath), isEmpty);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(gifReceipt(caption: text), 201),
      );
      await expectLater(
        create(h, body: text, gifId: null),
        throwsA(isA<ApiException>()),
      );
    },
  );
  test(
    'old owner late capability response cannot preflight replacement asset or send',
    () async {
      final h = await ready();
      final barrier = Completer<Object?>();
      h.backend.on('GET', configPath, (_) => barrier.future);
      final action = create(h);
      final expected = expectLater(
        action,
        throwsA(isA<CommentGifPreflightUnavailable>()),
      );
      await Future<void>.delayed(Duration.zero);
      await replace(h);
      barrier.complete(config(true));
      await expected;
      expect(h.backend.calls('GET', assetPath), isEmpty);
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  test(
    'old owner late own media response cannot send under replacement',
    () async {
      final h = await ready();
      final barrier = Completer<Object?>();
      final entered = Completer<void>();
      h.backend.on('GET', assetPath, (_) {
        entered.complete();
        return barrier.future;
      });
      final action = create(h);
      final expected = expectLater(
        action,
        throwsA(isA<CommentGifPreflightUnavailable>()),
      );
      await entered.future;
      await replace(h);
      barrier.complete(media());
      await expected;
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  test(
    'attempt review persists only owner target caption and immutable asset ID, never auto drains or crosses owner',
    () async {
      final h = await ready();
      final outbox = h.services.outbox;
      final review = await outbox.rememberCommentForReview(
        postId: postId,
        body: '',
        expectedOwner: 'u-me',
        gifMediaId: assetId,
      );
      expect(outbox.mayDispatchComment(review), true);
      expect(review.commentGifMediaId, assetId);
      final data = jsonEncode(await h.services.store.readQueue());
      expect(data, contains(assetId));
      expect(data, contains('u-me'));
      expect(data, isNot(contains(originalUrl)));
      expect(data, isNot(contains(thumbnailUrl)));
      outbox.finishCommentAttempt(review);
      expect(outbox.pendingCommentsFor(postId), isEmpty);
      expect(
        outbox.reviewedCommentsFor(postId).single.commentGifMediaId,
        assetId,
      );
      await outbox.drain();
      expect(h.backend.calls('POST', commentRoute), isEmpty);
      final restarted = await ready(storage: h.storage);
      expect(
        restarted.services.outbox
            .reviewedCommentsFor(postId)
            .single
            .commentGifMediaId,
        assetId,
      );
      await restarted.services.outbox.drain();
      expect(restarted.backend.calls('POST', commentRoute), isEmpty);
      await replace(restarted);
      expect(restarted.services.outbox.reviewedCommentsFor(postId), isEmpty);
    },
  );
  test(
    'same uncertain GIF asset cannot be sent under changed caption or target, exact receipt alone clears review',
    () async {
      final h = await ready();
      final q = h.services.outbox;
      final review = await q.rememberCommentForReview(
        postId: postId,
        body: '',
        expectedOwner: 'u-me',
        gifMediaId: assetId,
      );
      for (final target in [postId, parent]) {
        await expectLater(
          q.rememberCommentForReview(
            postId: target,
            body: 'different caption',
            expectedOwner: 'u-me',
            gifMediaId: assetId,
          ),
          throwsStateError,
        );
      }
      final wrong = Comment.fromJson(
        Map<String, dynamic>.from(
          gifReceipt(gif: {...media(), 'id': otherAsset}),
        ),
      );
      expect(await q.completeComment(review, wrong), false);
      h.backend.on(
        'POST',
        commentRoute,
        (_) => FakeBackend.json(gifReceipt(), 201),
      );
      final created = await create(h, idempotencyKey: review.key);
      expect(await q.completeComment(review, created), true);
      q.finishCommentAttempt(review);
      expect(q.reviewedCommentsFor(postId), isEmpty);
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
    },
  );
  test(
    'legacy malicious never-attempted marker plus GIF ID stays review-only, not text dispatch',
    () async {
      final h = await ready();
      await h.services.store.writeQueue([
        {
          'key': 'old-immutable-gif-key',
          'kind': 'comment',
          'targetId': postId,
          'targetType': 'POST',
          'body': '',
          'attempts': 0,
          'commentOwner': 'u-me',
          'commentNeverAttempted': true,
          'commentGifMediaId': assetId,
        },
      ]);
      await h.services.outbox.load();
      expect(
        h.services.outbox.reviewedCommentsFor(postId).single.commentGifMediaId,
        assetId,
      );
      expect(h.services.outbox.pendingCommentsFor(postId), isEmpty);
      await h.services.outbox.drain();
      expect(h.backend.calls('POST', commentRoute), isEmpty);
    },
  );
  test(
    'after actual POST 503 uncertainty remains review-only and never treated as local predispatch',
    () async {
      final h = await ready();
      final q = h.services.outbox;
      final review = await q.rememberCommentForReview(
        postId: postId,
        body: '',
        expectedOwner: 'u-me',
        gifMediaId: assetId,
      );
      h.backend.on(
        'POST',
        commentRoute,
        (_) => http.Response(
          '{}',
          503,
          headers: {'content-type': 'application/json'},
        ),
      );
      try {
        await create(h, idempotencyKey: review.key);
        fail('Expected ambiguous attempt');
      } catch (error) {
        expect(error, isA<ApiException>());
        expect(error, isNot(isA<CommentGifPreflightUnavailable>()));
        await q.retainCommentFailure(review, error);
      } finally {
        q.finishCommentAttempt(review);
      }
      expect(q.reviewedCommentsFor(postId).single.commentGifMediaId, assetId);
      await q.drain();
      expect(h.backend.calls('POST', commentRoute), hasLength(1));
    },
  );
}
