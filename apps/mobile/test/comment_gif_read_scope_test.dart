import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';

import 'comment_moderation_scope_test.dart'
    show row, replace, id, otherId, postId;
import 'support/harness.dart';
import 'comment_thread_page_scope_test.dart' show page;

const assetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const originalUrl = 'https://example.invalid/synthetic.gif?signature=fake';
const thumbnailUrl = 'https://example.invalid/synthetic.png?signature=fake';
const originalKey = Key('comment-gif-original');
const staticKey = Key('comment-gif-static');
const unavailableKey = Key('comment-gif-unavailable');
final future = DateTime.now().toUtc().add(const Duration(hours: 1));
final expired = DateTime.now().toUtc().subtract(const Duration(hours: 1));

Map<String, Object?> rendition(
  String variant,
  String mime,
  String url, {
  DateTime? expiry,
}) => {
  'variant': variant,
  'contentType': mime,
  'url': url,
  'expiresAt': (expiry ?? future).toIso8601String(),
};
Map<String, Object?> media({
  List<Object?>? renditions,
  String kind = 'GIF',
  String status = 'READY',
  String contentType = 'image/gif',
}) => {
  'id': assetId,
  'kind': kind,
  'status': status,
  'contentType': contentType,
  'width': 100,
  'height': 100,
  'renditions':
      renditions ??
      [
        rendition('ORIGINAL', 'image/gif', originalUrl),
        rendition('THUMB', 'image/png', thumbnailUrl),
      ],
};
Map<String, Object?> comment({
  Object? gif,
  bool collapsed = false,
  String state = 'PUBLISHED',
  bool own = false,
  bool moderate = true,
  String body = '',
  bool? unavailable,
  String commentId = id,
}) => {
  ...row(
    commentId: commentId,
    collapsed: collapsed,
    own: own,
    moderate: moderate,
    state: state,
    body: body,
  ),
  'gif': ?gif,
  'gifUnavailable': ?unavailable,
};

Comment parsed(Map<String, Object?> json, {bool showMuted = false}) =>
    Comment.fromJson(Map<String, dynamic>.from(json), showMuted: showMuted);

Widget screen(
  Comment c, {
  Future<Comment?> Function(Comment)? reveal,
  bool ticker = true,
  bool reduceOs = false,
}) => Scaffold(
  body: MediaQuery(
    data: MediaQueryData(disableAnimations: reduceOs),
    child: TickerMode(
      enabled: ticker,
      child: CommentTile(
        comment: c,
        onReply: (_) {},
        onChanged: () async {},
        onRevealMutedComment: reveal,
      ),
    ),
  ),
);

Future<TestHarness> open(
  WidgetTester t,
  Comment c, {
  Future<Comment?> Function(Comment)? reveal,
  bool reduceOs = false,
  bool ticker = true,
}) async {
  final h = TestHarness();
  await h.boot();
  await pumpScreen(
    t,
    h,
    screen(c, reveal: reveal, reduceOs: reduceOs, ticker: ticker),
  );
  await t.pumpAndSettle();
  return h;
}

void checkUrl(WidgetTester t, Key key, String url) {
  final image = t.widget<Image>(find.byKey(key));
  expect((image.image as NetworkImage).url, url);
}

void main() {
  test(
    'actual current signed ORIGINAL gif and static THUMB; read independent of write capability',
    () {
      final c = parsed(comment(gif: media()));
      expect(c.body, '');
      expect(c.gif?.id, assetId);
      expect(c.gifUnavailable, false);
      expect(
        c.gif?.renditionAt(DateTime.now(), animate: true)?.url,
        originalUrl,
      );
      expect(
        c.gif?.renditionAt(DateTime.now(), animate: false)?.url,
        thumbnailUrl,
      );
      expect(c.gif?.renditionAt(future, animate: true), isNull);
      expect(c.gif?.renditionAt(future, animate: false), isNull);
    },
  );
  test(
    'old server text-only row stays ordinary; invalid or unavailable media strips raw IDs/URLs',
    () {
      final plain = parsed(comment(body: 'Text-only comment'));
      expect(plain.gif, isNull);
      expect(plain.gifUnavailable, false);
      for (final gif in [
        media(kind: 'IMAGE'),
        media(status: 'PROCESSING'),
        media(contentType: 'image/png'),
        media(renditions: [rendition('ORIGINAL', 'image/png', originalUrl)]),
        media(
          renditions: [
            rendition('ORIGINAL', 'image/gif', originalUrl, expiry: expired),
          ],
        ),
        media(
          renditions: [
            rendition('ORIGINAL', 'image/gif', 'file:///private/data'),
          ],
        ),
        media(
          renditions: [
            rendition(
              'ORIGINAL',
              'image/gif',
              'https://user:pass@example.invalid/x',
            ),
          ],
        ),
        media(
          renditions: [
            rendition('ORIGINAL', 'image/gif', originalUrl),
            rendition('ORIGINAL', 'image/gif', originalUrl),
          ],
        ),
        {...media(), 'id': 'invalid'},
        {
          ...media(),
          'renditions': [
            {
              ...rendition('ORIGINAL', 'image/gif', originalUrl),
              'expiresAt': null,
            },
          ],
        },
      ]) {
        final c = parsed(comment(gif: gif));
        expect(c.gif, isNull);
        expect(c.gifUnavailable, true);
      }
      final unavailable = parsed(comment(gif: media(), unavailable: true));
      expect(unavailable.gif, isNull);
      expect(unavailable.gifUnavailable, true);
    },
  );
  test(
    'hidden/deleted/unrevealed/unauthorized held never retain raw GIF; own or moderator held allowed',
    () {
      for (final c in [
        comment(gif: media(), state: 'HIDDEN'),
        comment(gif: media(), state: 'DELETED'),
        comment(gif: media(), state: 'HELD', moderate: false),
        comment(gif: media(), collapsed: true),
        comment(gif: media(), collapsed: true, unavailable: true),
        {...comment(gif: media()), 'collapsed': true},
      ]) {
        final result = parsed(c);
        expect(result.gif, isNull);
        expect(result.gifUnavailable, false);
      }
      expect(
        parsed(
          comment(gif: media(), state: 'HELD', own: true, moderate: false),
        ).gif,
        isNotNull,
      );
      expect(parsed(comment(gif: media(), state: 'HELD')).gif, isNotNull);
    },
  );
  test(
    'static MIME must really be static, absent/expired thumbnail does not animate as fallback',
    () {
      final g = parsed(
        comment(
          gif: media(
            renditions: [
              rendition('ORIGINAL', 'image/gif', originalUrl),
              rendition('THUMB', 'image/gif', thumbnailUrl),
            ],
          ),
        ),
      ).gif!;
      expect(g.renditionAt(DateTime.now(), animate: false), isNull);
      final g2 = parsed(
        comment(
          gif: media(
            renditions: [
              rendition('ORIGINAL', 'image/gif', originalUrl),
              rendition('THUMB', 'image/png', thumbnailUrl, expiry: expired),
            ],
          ),
        ),
      ).gif!;
      expect(g2.renditionAt(DateTime.now(), animate: false), isNull);
    },
  );
  test(
    'actual thread page projection requires explicit showMuted even if malformed ordinary row includes raw GIF and caption',
    () async {
      final h = TestHarness();
      await h.boot();
      const path = '/api/v1/posts/$postId/comments';
      final visible = {...comment(gif: media()), 'collapsed': true};
      h.backend.on('GET', path, (_) => page([visible]));
      final ordinary = await h.services.comments.threadPage(postId);
      expect(ordinary.items.single.gif, isNull);
      final revealed = await h.services.comments.threadPage(
        postId,
        showMuted: true,
      );
      expect(revealed.items.single.gif?.id, assetId);
      expect(
        h.backend.calls('GET', path).last.url.queryParameters['showMuted'],
        'true',
      );
    },
  );

  testWidgets(
    'actual signed expiry timer retires original without guessing a renewed URL',
    (t) async {
      final shortly = DateTime.now().toUtc().add(const Duration(seconds: 20));
      final c = parsed(
        comment(
          gif: media(
            renditions: [
              rendition('ORIGINAL', 'image/gif', originalUrl, expiry: shortly),
            ],
          ),
        ),
      );
      await open(t, c);
      checkUrl(t, originalKey, originalUrl);
      await t.pump(const Duration(seconds: 25));
      await t.pumpAndSettle();
      expect(find.byKey(originalKey), findsNothing);
      expect(find.byKey(unavailableKey), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'normal current comment uses actual animated ORIGINAL even default write capability absent',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        '/api/v1/meta/config',
        (_) => {
          'capabilities': {'gifComments': false},
        },
      );
      await h.boot();
      final configReads = h.backend.calls('GET', '/api/v1/meta/config').length;
      await pumpScreen(t, h, screen(parsed(comment(gif: media()))));
      await t.pumpAndSettle();
      checkUrl(t, originalKey, originalUrl);
      expect(find.byKey(staticKey), findsNothing);
      expect(
        h.backend.calls('GET', '/api/v1/meta/config'),
        hasLength(configReads),
      );
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets('OS reduced motion displays static THUMB and no ORIGINAL', (
    t,
  ) async {
    await open(t, parsed(comment(gif: media())), reduceOs: true);
    checkUrl(t, staticKey, thumbnailUrl);
    expect(find.byKey(originalKey), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });
  testWidgets(
    'data saver and app reduced-motion settings reactively retire ORIGINAL',
    (t) async {
      final h = await open(t, parsed(comment(gif: media())));
      checkUrl(t, originalKey, originalUrl);
      await h.services.settings.setDataSaver(DataSaverMode.always);
      await t.pumpAndSettle();
      checkUrl(t, staticKey, thumbnailUrl);
      expect(find.byKey(originalKey), findsNothing);
      await h.services.settings.setReduceMotion(true);
      await h.services.settings.setDataSaver(DataSaverMode.off);
      await t.pumpAndSettle();
      checkUrl(t, staticKey, thumbnailUrl);
      expect(find.byKey(originalKey), findsNothing);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'inactive ticker never downloads original and no static fallback stays unavailable',
    (t) async {
      await open(
        t,
        parsed(
          comment(
            gif: media(
              renditions: [rendition('ORIGINAL', 'image/gif', originalUrl)],
            ),
          ),
        ),
        ticker: false,
      );
      expect(find.byKey(originalKey), findsNothing);
      expect(find.byKey(staticKey), findsNothing);
      expect(find.byKey(unavailableKey), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'muted GIF only appears after explicit matching current full reveal',
    (t) async {
      var reads = 0;
      final l = await english();
      final hidden = parsed(comment(gif: media(), collapsed: true));
      await open(
        t,
        hidden,
        reveal: (_) async {
          reads++;
          return parsed({
            ...comment(gif: media()),
            'collapsed': true,
          }, showMuted: true);
        },
      );
      expect(reads, 0);
      expect(find.byKey(originalKey), findsNothing);
      await t.tap(find.text(l.commentMutedShow));
      await t.pumpAndSettle();
      expect(reads, 1);
      checkUrl(t, originalKey, originalUrl);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets(
    'wrong selected comment or unavailable reveal never exposes GIF URL',
    (t) async {
      final l = await english();
      final hidden = parsed(comment(gif: media(), collapsed: true));
      await open(
        t,
        hidden,
        reveal: (_) async => parsed(comment(commentId: otherId, gif: media())),
      );
      await t.tap(find.text(l.commentMutedShow));
      await t.pumpAndSettle();
      expect(find.byKey(originalKey), findsNothing);
      expect(find.text(l.commentMutedRevealFailed), findsOneWidget);
      await t.pumpWidget(const SizedBox.shrink());
    },
  );
  testWidgets('old owner late exact reveal never exposes previous signed GIF', (
    t,
  ) async {
    final l = await english();
    final pending = Completer<Comment?>();
    final hidden = parsed(comment(gif: media(), collapsed: true));
    final h = await open(t, hidden, reveal: (_) => pending.future);
    await t.tap(find.text(l.commentMutedShow));
    await t.pump();
    await replace(h);
    pending.complete(parsed(comment(gif: media())));
    await t.pumpAndSettle();
    expect(find.byKey(originalKey), findsNothing);
    expect(find.byKey(staticKey), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
  });
}
