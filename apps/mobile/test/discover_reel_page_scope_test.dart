import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/discover/discover_screen.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const discovery = '/api/v1/feed/discover';
const reels = '/api/v1/shortvideos/feed';
const cursor = 'opaque+/signed==';

Map<String, Object?> post(String id, String text) => {
  'id': id,
  'authorId': 'other-owner',
  'authorDisplayName': 'Synthetic author',
  'body': text,
  'audience': 'PUBLIC',
  'createdAt': '2026-12-12T09:07:06Z',
};
Map<String, Object?> discoverPage(List<Object?> rows, {String? next}) => {
  'kind': 'DISCOVER',
  'items': rows,
  'nextCursor': next,
  'rankerVersion': 3,
  'followedSharePercent': 0,
};
Map<String, Object?> reel(String id, String text) => {
  'id': id,
  'postId': 'post-$id',
  'authorId': 'other-owner',
  'caption': text,
  'durationMs': 1000,
};
Map<String, Object?> page(List<Object?> rows, {String? next}) => {
  'items': rows,
  'nextCursor': next,
  'totalCount': null,
};

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-fixture'},
  );
  await h.services.session.adoptSession(
    const TokenPair(accessToken: 'new-fixture', refreshToken: 'new-refresh'),
  );
}

void main() {
  test(
    'exact signed reel page refuses malformed/missing cursors and bare arrays',
    () async {
      final h = TestHarness();
      await h.boot();
      for (final value in [
        [],
        {'items': [], 'totalCount': null},
        {'items': [], 'nextCursor': null},
        page([], next: ''),
        page([null]),
        page([reel('same', 'one'), reel('same', 'two')]),
        page([], next: cursor),
      ]) {
        h.backend.on('GET', reels, (_) => value);
        await expectLater(
          h.services.stories.reelFeed(cursor: cursor),
          throwsA(anything),
        );
      }
      h.backend.on('GET', reels, (r) {
        expect(r.url.queryParameters['cursor'], cursor);
        return page([], next: 'next+/==');
      });
      final result = await h.services.stories.reelFeed(cursor: cursor);
      expect(result.nextCursor, 'next+/==');
      expect(result.items, isEmpty);
    },
  );
  testWidgets(
    'current Discover retained post and old continuation retire across account',
    (t) async {
      final h = TestHarness();
      final late = Completer<Object?>();
      h.backend.on(
        'GET',
        discovery,
        (r) => r.url.queryParameters['before'] == null
            ? discoverPage([
                post('old', 'Old discover fixture'),
              ], next: '2026-12-12T09:07:06Z')
            : late.future,
      );
      await h.boot();
      await pumpScreen(t, h, const DiscoverScreen());
      await t.pumpAndSettle();
      expect(find.text('Old discover fixture'), findsOneWidget);
      final l = await english();
      await t.ensureVisible(find.text(l.ownListLoadMore));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pump();
      h.backend.on(
        'GET',
        discovery,
        (_) => discoverPage([post('new', 'New discover fixture')]),
      );
      await replace(h);
      await t.pumpAndSettle();
      late.complete(discoverPage([post('late', 'Late old discover fixture')]));
      await t.pumpAndSettle();
      expect(find.text('New discover fixture'), findsOneWidget);
      expect(find.text('Old discover fixture'), findsNothing);
      expect(find.text('Late old discover fixture'), findsNothing);
    },
  );
  testWidgets(
    'empty signed reel windows remain explicit through successive cursors',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        reels,
        (r) => switch (r.url.queryParameters['cursor']) {
          null => page([], next: cursor),
          cursor => page([], next: 'next+/=='),
          'next+/==' => page([reel('visible', 'Current reel fixture')]),
          _ => throw StateError('Unexpected cursor'),
        },
      );
      await h.boot();
      await pumpScreen(t, h, const ReelsScreen());
      await t.pumpAndSettle();
      final l = await english();
      for (var i = 0; i < 2; i++) {
        expect(find.text(l.reelViewerEmptyTitle), findsNothing);
        await t.tap(find.text(l.ownListLoadMore));
        await t.pumpAndSettle();
      }
      expect(find.text('Current reel fixture'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', reels)
            .map((r) => r.url.queryParameters['cursor']),
        [null, cursor, 'next+/=='],
      );
    },
  );
  testWidgets(
    'failed or repeated reel continuation remains retryable, not an empty end',
    (t) async {
      final h = TestHarness();
      h.backend.on('GET', reels, (r) => page([], next: cursor));
      await h.boot();
      await pumpScreen(t, h, const ReelsScreen());
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.byType(ErrorStateView), findsOneWidget);
      expect(find.text(l.reelViewerEmptyTitle), findsNothing);
      h.backend.on('GET', reels, (r) {
        expect(r.url.queryParameters['cursor'], cursor);
        return page([reel('visible', 'Recovered reel fixture')]);
      });
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text('Recovered reel fixture'), findsOneWidget);
    },
  );
  testWidgets(
    'late old signed reel continuation cannot append to replacement owner',
    (t) async {
      final h = TestHarness();
      final late = Completer<Object?>();
      h.backend.on(
        'GET',
        reels,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], next: cursor)
            : late.future,
      );
      await h.boot();
      await pumpScreen(t, h, const ReelsScreen());
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.ownListLoadMore));
      await t.pump();
      h.backend.on(
        'GET',
        reels,
        (_) => page([reel('new', 'New reel fixture')]),
      );
      await replace(h);
      await t.pumpAndSettle();
      late.complete(page([reel('old', 'Old delayed reel fixture')]));
      await t.pumpAndSettle();
      expect(find.text('New reel fixture'), findsOneWidget);
      expect(find.text('Old delayed reel fixture'), findsNothing);
    },
  );
}
