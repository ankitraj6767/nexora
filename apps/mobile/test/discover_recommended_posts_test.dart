import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/discover/discover_screen.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

Map<String, Object?> postJson(String id) => {
      'id': id,
      'authorId': 'u-priya',
      'authorHandle': 'priya',
      'authorDisplayName': 'Priya',
      'body': 'recommended $id',
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': false,
      'reactionCount': 0,
      'canReply': true,
    };

Map<String, Object?> feedPage(List<Map<String, Object?>> items, {String? nextCursor}) => {
      'kind': 'DISCOVER',
      'items': items,
      'nextCursor': ?nextCursor,
      'followedSharePercent': 0,
      'rankingVersion': 3,
    };

void main() {
  group('discover: recommended posts', () {
    testWidgets('the list is GET /feed/discover, under an honest heading, not the public chronological list',
        (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/feed/discover', (_) => feedPage([postJson('p1')]));
      await harness.boot();
      final l10n = await english();

      await pumpScreen(tester, harness, const DiscoverScreen());
      await tester.pumpAndSettle();

      expect(find.text(l10n.discoverRecommendedPosts), findsOneWidget);
      expect(find.text(l10n.discoverRecommendedPostsNote), findsOneWidget);
      expect(find.text('recommended p1'), findsOneWidget);
      expect(harness.backend.calls('GET', '/api/v1/feed/discover'), hasLength(1));
      expect(harness.backend.calls('GET', '/api/v1/posts/public'), isEmpty);
    });

    testWidgets('an empty window with a cursor offers explicit continuation rather than a false end', (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/feed/discover', (request) {
        final before = request.url.queryParameters['before'];
        return before == null
            ? feedPage(const [], nextCursor: '2026-05-01T10:00:00Z')
            : feedPage([postJson('p2')]);
      });
      await harness.boot();

      await pumpScreen(tester, harness, const DiscoverScreen());
      await tester.pumpAndSettle();

      final l10n = await english();
      expect(find.text(l10n.discoverRecommendedEmptyTitle), findsNothing);
      expect(harness.backend.calls('GET','/api/v1/feed/discover'),hasLength(1));
      await tester.tap(find.text(l10n.ownListLoadMore));
      await tester.pumpAndSettle();
      expect(find.text('recommended p2'), findsOneWidget);
      expect(harness.backend.calls('GET', '/api/v1/feed/discover'), hasLength(2));
    });

    testWidgets('nothing to recommend is an empty state, not an error', (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/feed/discover', (_) => feedPage(const []));
      await harness.boot();
      final l10n = await english();

      await pumpScreen(tester, harness, const DiscoverScreen());
      await tester.pumpAndSettle();

      expect(find.text(l10n.discoverRecommendedEmptyTitle), findsOneWidget);
      expect(find.byType(ErrorStateView), findsNothing);
    });

    testWidgets('a failed load is an error state with a retry', (tester) async {
      final harness = TestHarness();
      harness.backend.on(
          'GET',
          '/api/v1/feed/discover',
          (_) => http.Response('{"error":{"code":"INTERNAL","message":"boom"}}', 500,
              headers: {'content-type': 'application/json'}));
      await harness.boot();

      await pumpScreen(tester, harness, const DiscoverScreen());
      await tester.pumpAndSettle();

      expect(find.byType(ErrorStateView), findsOneWidget);
    });
  });
}
