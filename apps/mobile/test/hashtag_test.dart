import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/search/hashtag_screen.dart';

import 'support/harness.dart';
import 'package:nexora_mobile/src/services/post_service.dart';

Map<String, Object?> page(
  List<Map<String, Object?>> items, {
  String? nextCursor,
}) => {'items': items, 'nextCursor': nextCursor, 'totalCount': null};

Map<String, Object?> post(
  String id,
  String body, {
  String handle = 'priya',
  String tag = 'flutter',
}) {
  final text = body.contains('#$tag') ? body : '$body #$tag';
  final start = text.indexOf('#$tag');
  return {
    'id': '10000000-0000-4000-8000-${id.substring(1).padLeft(12, '0')}',
    'authorId': '20000000-0000-4000-8000-000000000001',
    'authorHandle': handle,
    'authorDisplayName': 'Priya',
    'body': text,
    'audience': 'PUBLIC',
    'createdAt': DateTime.now().toUtc().toIso8601String(),
    'isOwn': false,
    'canReply': true,
    'viewerBookmarked': false,
    'allowReshare': true,
    'state': 'PUBLISHED',
    'pendingApproval': false,
    'kind': 'POST',
    'media': <Object>[],
    'entities': [
      {
        'kind': 'HASHTAG',
        'start': start,
        'end': start + tag.length + 1,
        'hashtag': tag,
        'resolved': true,
      },
    ],
    'reactionCount': 0,
    'commentCount': 0,
    'shareCount': 0,
  };
}

Map<String, Object?> summary(
  String tag, {
  bool? following = false,
  int postCount = 0,
}) => {'tag': tag, 'following': ?following, 'postCount': postCount};

void main() {
  test('canonical hashtags retain attached multilingual combining marks', () {
    expect(PostService.canonicalHashtag('#नमस्ते'), 'नमस्ते');
    expect(PostService.canonicalHashtag('#தமிழ்'), 'தமிழ்');
    expect(PostService.canonicalHashtag('#عَرَبِيّ'), 'عَرَبِيّ');
    expect(PostService.canonicalHashtag('#Cafe\u0301'), 'cafe\u0301');
    expect(PostService.canonicalHashtag('#A_नमस्ते7'), 'a_नमस्ते7');
    for (final tag in [
      '#\u0301a',
      '#a7\u0301',
      '#a_\u0301',
      '#7_',
      '#a-b',
      '#a\u20dd',
      '#a b',
      '##a',
    ]) {
      expect(PostService.canonicalHashtag(tag), isNull, reason: tag);
    }
    expect(PostService.canonicalHashtag('#${'a' * 99}\u0301'), isNotNull);
    expect(PostService.canonicalHashtag('#${'a' * 100}\u0301'), isNull);
  });

  testWidgets('shows the tag\'s posts as post cards and follows it', (
    tester,
  ) async {
    final harness = TestHarness();
    harness.backend
      ..on(
        'GET',
        '/api/v1/hashtags/flutter',
        (_) => summary('flutter', postCount: 42),
      )
      ..on(
        'GET',
        '/api/v1/hashtags/flutter/posts',
        (_) => page([post('p9', 'Loving #flutter today')]),
      )
      ..on(
        'PUT',
        '/api/v1/hashtags/flutter/follow',
        (_) => {'tag': 'flutter', 'following': true},
      );
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const HashtagScreen(tag: 'Flutter'));
    await tester.pumpAndSettle();

    // Normalised the way the server normalises tags, and read from the tag's own timeline.
    expect(find.text('#flutter'), findsWidgets);
    expect(
      harness.backend.calls('GET', '/api/v1/hashtags/flutter/posts'),
      hasLength(1),
    );
    expect(harness.backend.calls('GET', '/api/v1/search/posts'), isEmpty);
    // The follow state comes from the header, not a walk over the followed list.
    expect(harness.backend.calls('GET', '/api/v1/users/me/hashtags'), isEmpty);
    expect(find.byType(PostCard), findsOneWidget);
    expect(find.textContaining('Loving', findRichText: true), findsOneWidget);
    expect(find.textContaining(l10n.hashtagPostCount(42)), findsOneWidget);

    await tester.tap(find.byKey(const Key('hashtag-follow')));
    await tester.pumpAndSettle();
    expect(
      harness.backend.calls('PUT', '/api/v1/hashtags/flutter/follow'),
      hasLength(1),
    );
    expect(find.text(l10n.hashtagUnfollow), findsOneWidget);
    expect(find.text(l10n.hashtagFollowed('flutter')), findsOneWidget);
  });

  testWidgets('a tag already followed starts as Following and unfollows', (
    tester,
  ) async {
    final harness = TestHarness();
    harness.backend
      ..on(
        'GET',
        '/api/v1/hashtags/flutter',
        (_) => summary('flutter', following: true, postCount: 3),
      )
      ..on('GET', '/api/v1/hashtags/flutter/posts', (_) => page(const []))
      ..on(
        'DELETE',
        '/api/v1/hashtags/flutter/follow',
        (_) => {'tag': 'flutter', 'following': false},
      );
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const HashtagScreen(tag: 'flutter'));
    await tester.pumpAndSettle();
    expect(find.text(l10n.hashtagUnfollow), findsOneWidget);

    await tester.tap(find.byKey(const Key('hashtag-follow')));
    await tester.pumpAndSettle();
    expect(
      harness.backend.calls('DELETE', '/api/v1/hashtags/flutter/follow'),
      hasLength(1),
    );
    expect(find.text(l10n.hashtagFollow), findsOneWidget);
  });

  testWidgets(
    'an empty tag says so, and a refused follow shows the server\'s reason',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/hashtags/quiet', (_) => summary('quiet'))
        ..on('GET', '/api/v1/hashtags/quiet/posts', (_) => page(const []))
        ..on(
          'PUT',
          '/api/v1/hashtags/quiet/follow',
          (_) => FakeBackend.json({
            'error': {
              'code': 'UNPROCESSABLE',
              'message': 'You follow as many tags as you can.',
            },
          }, 422),
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const HashtagScreen(tag: 'quiet'));
      await tester.pumpAndSettle();
      expect(find.text(l10n.hashtagEmptyTitle('quiet')), findsOneWidget);
      // No count line for a tag nobody has used.
      expect(find.text(l10n.hashtagFollowExplainer), findsOneWidget);

      await tester.tap(find.byKey(const Key('hashtag-follow')));
      await tester.pumpAndSettle();
      expect(find.text('You follow as many tags as you can.'), findsOneWidget);
      expect(
        find.text(l10n.hashtagFollow),
        findsOneWidget,
        reason: 'still not following',
      );
    },
  );

  testWidgets('pages on the server\'s cursor', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('flutter'))
      ..on(
        'GET',
        '/api/v1/hashtags/flutter/posts',
        (request) => request.url.queryParameters['cursor'] == 'c2'
            ? page([post('p99', 'The last one')])
            : page([
                for (var i = 0; i < 20; i++) post('p$i', 'Post number $i'),
              ], nextCursor: 'c2'),
      );
    await harness.boot();
    await pumpScreen(tester, harness, const HashtagScreen(tag: 'flutter'));
    await tester.pumpAndSettle();
    expect(
      harness.backend
          .calls('GET', '/api/v1/hashtags/flutter/posts')
          .single
          .url
          .queryParameters['cursor'],
      isNull,
    );

    await tester.scrollUntilVisible(
      find.textContaining('The last one', findRichText: true),
      600,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.pumpAndSettle();
    final calls = harness.backend.calls(
      'GET',
      '/api/v1/hashtags/flutter/posts',
    );
    expect(calls, hasLength(2));
    expect(calls.last.url.queryParameters['cursor'], 'c2');
  });

  testWidgets(
    'a failed header disables desired action until explicit confirmed retry',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on(
          'GET',
          '/api/v1/hashtags/flutter',
          (_) => FakeBackend.json({
            'error': {'code': 'INTERNAL', 'message': 'Down.'},
          }, 503),
        )
        ..on('GET', '/api/v1/hashtags/flutter/posts', (_) => page(const []))
        ..on(
          'PUT',
          '/api/v1/hashtags/flutter/follow',
          (_) => {'tag': 'flutter', 'following': true},
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const HashtagScreen(tag: 'flutter'));
      await tester.pumpAndSettle();
      expect(find.text(l10n.hashtagFollowUnknown), findsOneWidget);

      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('hashtag-follow')))
            .onPressed,
        isNull,
      );
      expect(
        harness.backend.calls('PUT', '/api/v1/hashtags/flutter/follow'),
        isEmpty,
      );
      harness.backend.on(
        'GET',
        '/api/v1/hashtags/flutter',
        (_) => summary('flutter'),
      );
      await tester.tap(find.byKey(const Key('hashtag-retry-summary')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.hashtagFollowUnknown), findsNothing);
      await tester.tap(find.byKey(const Key('hashtag-follow')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.hashtagUnfollow), findsOneWidget);
      expect(
        harness.backend.calls('PUT', '/api/v1/hashtags/flutter/follow'),
        hasLength(1),
      );
    },
  );

  testWidgets('a failed timeline offers a retry', (tester) async {
    final harness = TestHarness();
    var fail = true;
    harness.backend
      ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('flutter'))
      ..on(
        'GET',
        '/api/v1/hashtags/flutter/posts',
        (_) => fail
            ? FakeBackend.json({
                'error': {'code': 'INTERNAL', 'message': 'Timeline is down.'},
              }, 503)
            : page([post('p9', 'Back again')]),
      );
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const HashtagScreen(tag: 'flutter'));
    await tester.pumpAndSettle();
    expect(find.text('Timeline is down.'), findsOneWidget);

    fail = false;
    await tester.tap(find.text(l10n.actionRetry));
    await tester.pumpAndSettle();
    expect(
      find.textContaining('Back again', findRichText: true),
      findsOneWidget,
    );
  });
  testWidgets(
    'wrong tag or malformed follow receipt stays unknown until explicit read',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('flutter'))
        ..on('GET', '/api/v1/hashtags/flutter/posts', (_) => page([]))
        ..on(
          'PUT',
          '/api/v1/hashtags/flutter/follow',
          (_) => {'tag': 'other', 'following': true},
        );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const HashtagScreen(tag: 'flutter'));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('hashtag-follow')));
      await t.pumpAndSettle();
      expect(find.text(l.hashtagFollowUnknown), findsOneWidget);
      expect(find.text(l.hashtagFollowed('flutter')), findsNothing);
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('hashtag-follow')))
            .onPressed,
        isNull,
      );
      expect(
        h.backend.calls('PUT', '/api/v1/hashtags/flutter/follow'),
        hasLength(1),
      );
      expect(h.backend.calls('GET', '/api/v1/hashtags/flutter'), hasLength(1));
    },
  );
  testWidgets(
    'retired old owner rows and delayed follow receipt cannot adopt replacement account',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend
        ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('flutter'))
        ..on(
          'GET',
          '/api/v1/hashtags/flutter/posts',
          (_) => page([post('p8', 'Old private row')]),
        )
        ..on('PUT', '/api/v1/hashtags/flutter/follow', (_) => held.future);
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const HashtagScreen(tag: 'flutter'));
      await t.pumpAndSettle();
      expect(
        find.textContaining('Old private row', findRichText: true),
        findsOneWidget,
      );
      await t.tap(find.byKey(const Key('hashtag-follow')));
      await t.pump();
      h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': 'replacement'},
        )
        ..on('GET', '/api/v1/hashtags/flutter/posts', (_) => page([]));
      await h.services.session.adoptSession(
        const TokenPair(accessToken: 'other', refreshToken: 'other-refresh'),
      );
      held.complete({'tag': 'flutter', 'following': true});
      await t.pumpAndSettle();
      expect(
        find.textContaining('Old private row', findRichText: true),
        findsNothing,
      );
      expect(find.text(l.hashtagFollowed('flutter')), findsNothing);
      expect(find.text(l.hashtagFollow), findsOneWidget);
    },
  );
  testWidgets(
    'same host tag reuse retires delayed prior tag summary and rows',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend
        ..on('GET', '/api/v1/hashtags/flutter', (_) => held.future)
        ..on(
          'GET',
          '/api/v1/hashtags/flutter/posts',
          (_) => page([post('p7', 'Old tag content')]),
        )
        ..on('GET', '/api/v1/hashtags/other', (_) => summary('other'))
        ..on(
          'GET',
          '/api/v1/hashtags/other/posts',
          (_) => page([post('p8', 'New tag content', tag: 'other')]),
        );
      await h.boot();
      late StateSetter change;
      var tag = 'flutter';
      await pumpScreen(
        t,
        h,
        StatefulBuilder(
          builder: (ctx, setState) {
            change = setState;
            return HashtagScreen(tag: tag);
          },
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      change(() => tag = 'other');
      held.complete(summary('flutter', following: true));
      await t.pumpAndSettle();
      expect(
        find.textContaining('Old tag content', findRichText: true),
        findsNothing,
      );
      expect(
        find.textContaining('New tag content', findRichText: true),
        findsOneWidget,
      );
      expect(find.text((await english()).hashtagFollow), findsOneWidget);
    },
  );
  testWidgets(
    'empty authorized signed page continues and invalid cursor restarts explicitly',
    (t) async {
      final h = TestHarness();
      var first = 0;
      h.backend
        ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('flutter'))
        ..on(
          'GET',
          '/api/v1/hashtags/flutter/posts',
          (r) => r.url.queryParameters['cursor'] == null
              ? (++first == 1
                    ? page([], nextCursor: 'old+cursor/opaque=')
                    : page([post('p1', 'Current page')]))
              : FakeBackend.json({
                  'error': {'code': 'INVALID_CURSOR'},
                }, 400),
        );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const HashtagScreen(tag: 'flutter'));
      await t.pumpAndSettle();
      expect(find.text(l.hashtagEmptyTitle('flutter')), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.hashtagReloadPosts), findsOneWidget);
      expect(
        h.backend
            .calls('GET', '/api/v1/hashtags/flutter/posts')
            .map((r) => r.url.queryParameters['cursor']),
        [null, 'old+cursor/opaque='],
      );
      await t.tap(find.text(l.hashtagReloadPosts));
      await t.pumpAndSettle();
      expect(
        find.textContaining('Current page', findRichText: true),
        findsOneWidget,
      );
      expect(
        h.backend
            .calls('GET', '/api/v1/hashtags/flutter/posts')
            .map((r) => r.url.queryParameters['cursor']),
        [null, 'old+cursor/opaque=', null],
      );
    },
  );
  test(
    'exact service rejects wrong tag summary and timeline row with no selected hashtag entity',
    () async {
      final h = TestHarness();
      await h.boot();
      h.backend
        ..on('GET', '/api/v1/hashtags/flutter', (_) => summary('other'))
        ..on(
          'GET',
          '/api/v1/hashtags/flutter/posts',
          (_) => page([post('p1', 'Different tag', tag: 'other')]),
        );
      await expectLater(
        h.services.posts.hashtag('flutter'),
        throwsFormatException,
      );
      await expectLater(
        h.services.posts.hashtagPosts('flutter'),
        throwsFormatException,
      );
    },
  );
}
