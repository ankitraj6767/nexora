import 'package:flutter/material.dart';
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

Map<String, Object?> feedPage(
  List<Map<String, Object?>> items, {
  String? nextCursor,
}) => {
  'kind': 'DISCOVER',
  'items': items,
  'nextCursor': ?nextCursor,
  'followedSharePercent': 0,
  'rankingVersion': 3,
};

void main() {
  group('Discover trending snapshot', () {
    const route = '/api/v1/search/trending';
    const time = '2026-12-12T09:07:06Z';
    Future<TestHarness> fixture(Object body) async {
      final h = TestHarness();
      h.backend.on('GET', route, (r) {
        expect(r.url.queryParameters['limit'], '8');
        return body;
      });
      h.backend.on(
        'GET',
        '/api/v1/feed/discover',
        (_) => feedPage([postJson('p1')]),
      );
      await h.boot();
      return h;
    }

    testWidgets(
      'actual author volumes and transparency note appear with recommended posts',
      (t) async {
        final h = await fixture({
          'computedAt': time,
          'terms': [
            {'term': 'synthetic', 'volume': 23, 'computedAt': time},
          ],
        });
        await pumpScreen(t, h, const DiscoverScreen());
        await t.pumpAndSettle();
        final l = await english();
        expect(find.text(l.discoverTrendingTransparency), findsOneWidget);
        expect(
          find.text('#synthetic · ${l.discoverTrendingAuthors(23)}'),
          findsOneWidget,
        );
        expect(find.textContaining('Calculated'), findsOneWidget);
        expect(find.text(l.discoverTrendingEmpty), findsNothing);
        expect(find.text(l.discoverTrendingNotReady), findsNothing);
        expect(find.text('recommended p1'), findsOneWidget);
        expect(h.backend.calls('GET', route), hasLength(1));
      },
    );

    testWidgets(
      'missing computation is distinct from a computed empty snapshot',
      (t) async {
        final h = await fixture({'terms': <Object>[]});
        await pumpScreen(t, h, const DiscoverScreen());
        await t.pumpAndSettle();
        final l = await english();
        expect(find.text(l.discoverTrendingNotReady), findsOneWidget);
        expect(find.text(l.discoverTrendingEmpty), findsNothing);
        await t.pumpWidget(const SizedBox.shrink());
        h.backend.on(
          'GET',
          route,
          (_) => {'terms': <Object>[], 'computedAt': time},
        );
        await pumpScreen(t, h, const DiscoverScreen());
        await t.pumpAndSettle();
        expect(find.text(l.discoverTrendingEmpty), findsOneWidget);
        expect(find.text(l.discoverTrendingNotReady), findsNothing);
        expect(find.text(l.discoverTrendingUnavailable), findsNothing);
      },
    );

    testWidgets('small Arabic viewport scrolls full trending header to feed', (
      t,
    ) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final h = await fixture({
        'computedAt': time,
        'terms': [
          for (var i = 0; i < 8; i++)
            {'term': 'syntheticlongtag$i', 'volume': i + 1, 'computedAt': time},
        ],
      });
      await pumpScreen(
        t,
        h,
        const DiscoverScreen(),
        locale: const Locale('ar'),
      );
      await t.pumpAndSettle();
      expect(find.byType(CustomScrollView), findsOneWidget);
      await t.scrollUntilVisible(
        find.text('recommended p1'),
        160,
        scrollable: find
            .descendant(
              of: find.byType(CustomScrollView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('recommended p1').hitTestable(), findsOneWidget);
    });

    testWidgets(
      'malformed snapshot is unknown, explicit retry only trending keeps feed',
      (t) async {
        final h = await fixture({
          'terms': [
            {'term': 'synthetic', 'computedAt': time},
          ],
          'computedAt': time,
        });
        await pumpScreen(t, h, const DiscoverScreen());
        await t.pumpAndSettle();
        final l = await english();
        expect(find.text(l.discoverTrendingUnavailable), findsOneWidget);
        expect(find.text(l.discoverTrendingEmpty), findsNothing);
        expect(find.text('recommended p1'), findsOneWidget);
        final feedReads = h.backend
            .calls('GET', '/api/v1/feed/discover')
            .length;
        h.backend.on(
          'GET',
          route,
          (_) => {'terms': <Object>[], 'computedAt': time},
        );
        await t.tap(find.text(l.actionRetry));
        await t.pumpAndSettle();
        expect(find.text(l.discoverTrendingEmpty), findsOneWidget);
        expect(find.text(l.discoverTrendingUnavailable), findsNothing);
        expect(h.backend.calls('GET', route), hasLength(2));
        expect(
          h.backend.calls('GET', '/api/v1/feed/discover').length,
          feedReads,
        );
      },
    );
  });
  group('discover: recommended posts', () {
    testWidgets(
      'the list is GET /feed/discover, under an honest heading, not the public chronological list',
      (tester) async {
        final harness = TestHarness();
        harness.backend.on(
          'GET',
          '/api/v1/feed/discover',
          (_) => feedPage([postJson('p1')]),
        );
        await harness.boot();
        final l10n = await english();

        await pumpScreen(tester, harness, const DiscoverScreen());
        await tester.pumpAndSettle();

        expect(find.text(l10n.discoverRecommendedPosts), findsOneWidget);
        expect(find.text(l10n.discoverRecommendedPostsNote), findsOneWidget);
        expect(find.text('recommended p1'), findsOneWidget);
        expect(
          harness.backend.calls('GET', '/api/v1/feed/discover'),
          hasLength(1),
        );
        expect(harness.backend.calls('GET', '/api/v1/posts/public'), isEmpty);
      },
    );

    testWidgets(
      'an empty window with a cursor offers explicit continuation rather than a false end',
      (tester) async {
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
        expect(
          harness.backend.calls('GET', '/api/v1/feed/discover'),
          hasLength(1),
        );
        await tester.tap(find.text(l10n.ownListLoadMore));
        await tester.pumpAndSettle();
        expect(find.text('recommended p2'), findsOneWidget);
        expect(
          harness.backend.calls('GET', '/api/v1/feed/discover'),
          hasLength(2),
        );
      },
    );

    testWidgets('nothing to recommend is an empty state, not an error', (
      tester,
    ) async {
      final harness = TestHarness();
      harness.backend.on(
        'GET',
        '/api/v1/feed/discover',
        (_) => feedPage(const []),
      );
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
        (_) => http.Response(
          '{"error":{"code":"INTERNAL","message":"boom"}}',
          500,
          headers: {'content-type': 'application/json'},
        ),
      );
      await harness.boot();

      await pumpScreen(tester, harness, const DiscoverScreen());
      await tester.pumpAndSettle();

      expect(find.byType(ErrorStateView), findsOneWidget);
    });
  });
}
