import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

Future<TestHarness> ready() async {
  final harness = TestHarness();
  await harness.boot();
  return harness;
}

Post samplePost({required int reactions}) => Post.fromJson({
  'id': 'p1',
  'authorId': 'u-priya',
  'authorHandle': 'priya',
  'authorDisplayName': 'Priya',
  'body': 'Original text',
  'audience': 'PUBLIC',
  'createdAt': '2026-01-01T00:00:00Z',
  'isOwn': false,
  'reactionCount': reactions,
  'canReply': true,
});

Future<void> pumpCard(WidgetTester tester, TestHarness harness, Post post) =>
    pumpScreen(
      tester,
      harness,
      Scaffold(
        body: SingleChildScrollView(child: PostCard(post: post)),
      ),
    );

void main() {
  testWidgets(
    'expired reaction cursor explicitly refreshes only the current type from the start',
    (tester) async {
      final harness = await ready();
      final cursors = <String?>[];
      final firstPageTypes = <String?>[];
      var likeFirst = 0;
      harness.backend
        ..on(
          'GET',
          '/api/v1/reactions/POST/p1',
          (_) => {
            'total': 3,
            'breakdown': {'LIKE': 2, 'LOVE': 1},
          },
        )
        ..on('GET', '/api/v1/reactions/POST/p1/actors/page', (request) {
          final cursor = request.url.queryParameters['cursor'];
          final type = request.url.queryParameters['type'];
          if (type != 'LIKE') {
            return {'items': [], 'nextCursor': null, 'totalCount': 3};
          }
          cursors.add(cursor);
          if (cursor != null) {
            return FakeBackend.json({
              'error': {
                'code': 'INVALID_CURSOR',
                'message': 'This page link is no longer valid. Please reload.',
              },
            }, 400);
          }
          firstPageTypes.add(type);
          likeFirst++;
          if (likeFirst == 2) {
            return FakeBackend.json({
              'error': {
                'code': 'DEPENDENCY_UNAVAILABLE',
                'message': 'Unavailable',
              },
            }, 503);
          }
          return {
            'items': [
              {
                'userId': likeFirst == 1 ? 'u-a' : 'u-b',
                'reactionType': 'LIKE',
                'reactedAt': '2026-01-01T00:00:00Z',
              },
            ],
            'nextCursor': likeFirst == 1 ? 'stale+opaque/cursor=' : null,
            'totalCount': likeFirst == 1 ? 2 : 1,
          };
        })
        ..on(
          'GET',
          '/api/v1/users/summaries',
          (_) => [
            {'userId': 'u-a', 'handle': 'asha', 'displayName': 'Asha'},
            {'userId': 'u-b', 'handle': 'bilal', 'displayName': 'Bilal'},
          ],
        );
      await pumpCard(tester, harness, samplePost(reactions: 3));
      final l10n = await english();
      await tester.tap(find.text(l10n.countReactions(3)));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.reactionsTab(l10n.reactionsLike, 2)));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reactions-load-more')));
      await tester.pumpAndSettle();

      expect(cursors, [null, 'stale+opaque/cursor=']);
      expect(find.text('Asha'), findsOneWidget);
      expect(find.text(l10n.reactionsTotalCount(2)), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsNothing);
      expect(find.byKey(const Key('reactions-load-more')), findsNothing);
      await tester.tap(find.text(l10n.communityOwnPendingRefresh));
      await tester.pumpAndSettle();
      expect(cursors, [null, 'stale+opaque/cursor=', null]);
      expect(find.text('Asha'), findsOneWidget);
      expect(find.text(l10n.reactionsTotalCount(2)), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsNothing);
      expect(find.byKey(const Key('reactions-load-more')), findsNothing);
      await tester.tap(find.text(l10n.communityOwnPendingRefresh));
      await tester.pumpAndSettle();
      expect(cursors, [null, 'stale+opaque/cursor=', null, null]);
      expect(firstPageTypes, ['LIKE', 'LIKE', 'LIKE']);
      expect(find.text('Asha'), findsNothing);
      expect(find.text('Bilal'), findsOneWidget);
      expect(find.text(l10n.reactionsTotalCount(1)), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsOneWidget);
    },
  );

  testWidgets(
    'transient and non-cursor failures explicitly retry the same opaque cursor',
    (tester) async {
      final harness = await ready();
      final cursors = <String?>[];
      const token = 'opaque+/=token';
      var pageAttempts = 0;
      harness.backend
        ..on(
          'GET',
          '/api/v1/reactions/POST/p1',
          (_) => {
            'total': 2,
            'breakdown': {'LIKE': 2},
          },
        )
        ..on('GET', '/api/v1/reactions/POST/p1/actors/page', (request) {
          final cursor = request.url.queryParameters['cursor'];
          cursors.add(cursor);
          if (cursor == null) {
            return {
              'items': [
                {
                  'userId': 'u-a',
                  'reactionType': 'LIKE',
                  'reactedAt': '2026-01-01T00:00:00Z',
                },
              ],
              'nextCursor': token,
              'totalCount': 2,
            };
          }
          pageAttempts++;
          final (code, status) = switch (pageAttempts) {
            1 => ('DEPENDENCY_UNAVAILABLE', 503),
            2 => ('RATE_LIMITED', 429),
            3 => ('VALIDATION_FAILED', 400),
            _ => ('', 200),
          };
          if (status != 200) {
            return FakeBackend.json({
              'error': {'code': code, 'message': 'Try again'},
            }, status);
          }
          return {
            'items': [
              {
                'userId': 'u-b',
                'reactionType': 'LIKE',
                'reactedAt': '2026-01-01T00:00:00Z',
              },
            ],
            'nextCursor': null,
            'totalCount': null,
          };
        })
        ..on(
          'GET',
          '/api/v1/users/summaries',
          (_) => [
            {'userId': 'u-a', 'handle': 'asha', 'displayName': 'Asha'},
            {'userId': 'u-b', 'handle': 'bilal', 'displayName': 'Bilal'},
          ],
        );
      await pumpCard(tester, harness, samplePost(reactions: 2));
      final l10n = await english();
      await tester.tap(find.text(l10n.countReactions(2)));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('reactions-load-more')));
      await tester.pumpAndSettle();
      for (var i = 0; i < 3; i++) {
        expect(cursors, [null, ...List.filled(i + 1, token)]);
        expect(find.text('Asha'), findsOneWidget);
        expect(find.text(l10n.reactionsTotalCount(2)), findsOneWidget);
        expect(find.text(l10n.reactionsEnd), findsNothing);
        expect(find.byKey(const Key('reactions-reload')), findsNothing);
        await tester.tap(find.text(l10n.stateLoadMoreFailed));
        await tester.pumpAndSettle();
      }
      expect(cursors, [null, token, token, token, token]);
      expect(find.text('Asha'), findsOneWidget);
      expect(find.text('Bilal'), findsOneWidget);
      expect(find.text(l10n.reactionsEnd), findsOneWidget);
    },
  );

  testWidgets(
    'an empty page with a retired cursor does not become a false terminal empty state',
    (tester) async {
      final harness = await ready();
      final cursors = <String?>[];
      harness.backend
        ..on(
          'GET',
          '/api/v1/reactions/POST/p1',
          (_) => {
            'total': 2,
            'breakdown': {'LIKE': 2},
          },
        )
        ..on('GET', '/api/v1/reactions/POST/p1/actors/page', (request) {
          final cursor = request.url.queryParameters['cursor'];
          cursors.add(cursor);
          if (cursor != null) {
            return FakeBackend.json({
              'error': {'code': 'INVALID_CURSOR', 'message': 'Reload'},
            }, 400);
          }
          return {
            'items': [],
            'nextCursor': cursors.length == 1 ? 'empty-window' : null,
            'totalCount': null,
          };
        })
        ..on('GET', '/api/v1/users/summaries', (_) => []);
      await pumpCard(tester, harness, samplePost(reactions: 2));
      final l10n = await english();
      await tester.tap(find.text(l10n.countReactions(2)));
      await tester.pumpAndSettle();
      expect(find.text(l10n.reactionsEmpty), findsNothing);
      await tester.tap(find.byKey(const Key('reactions-load-more')));
      await tester.pumpAndSettle();
      expect(cursors, [null, 'empty-window']);
      expect(find.text(l10n.reactionsEmpty), findsNothing);
      expect(find.text(l10n.reactionsEnd), findsNothing);
      await tester.tap(find.byKey(const Key('reactions-reload')));
      await tester.pumpAndSettle();
      expect(cursors, [null, 'empty-window', null]);
      expect(find.text(l10n.reactionsEmpty), findsOneWidget);
      expect(find.byKey(const Key('reactions-reload')), findsNothing);
    },
  );
}
