import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/search/search_screen.dart';
import 'package:nexora_mobile/src/models/search.dart';

import 'support/harness.dart';

Map<String, Object?> hits(
  List<Map<String, Object?>> results, {
  String? nextCursor,
  bool hasMore = false,
}) => {
  'results': results,
  'hasMore': hasMore || nextCursor != null,
  'nextCursor': nextCursor,
  'degraded': false,
};

Map<String, Object?> postHit(String id, String snippet, {String? mediaKind}) =>
    {
      'type': 'POST',
      'id': id,
      'snippet': snippet,
      'matchedTerms': const <String>[],
      'verified': false,
      'popularity': 0,
      'mediaKind': mediaKind,
    };

Map<String, Object?> userHit(String id, String handle, {String? accountKind}) =>
    {
      'type': 'USER',
      'id': id,
      'handle': handle,
      'title': 'Priya $handle',
      'matchedTerms': const <String>[],
      'verified': false,
      'popularity': 0,
      'accountKind': accountKind,
    };

void main() {
  group('SearchPostFilters', () {
    test('no filters send nothing', () {
      expect(
        SearchPostFilters.none.toQuery().values.whereType<Object>(),
        isEmpty,
      );
      expect(SearchPostFilters.none.isActive, isFalse);
    });

    test(
      'dates are calendar days from the date\'s own fields, zero-padded',
      () {
        final query = SearchPostFilters(
          since: DateTime(2026, 3, 1),
          until: DateTime(2026, 3, 9, 23, 30),
        ).toQuery();

        expect(query['since'], '2026-03-01');
        expect(query['until'], '2026-03-09');
      },
    );

    test('a backwards range is sent the right way round', () {
      final query = SearchPostFilters(
        since: DateTime(2026, 5, 10),
        until: DateTime(2026, 5, 2),
      ).toQuery();

      expect(query['since'], '2026-05-02');
      expect(query['until'], '2026-05-10');
    });

    test(
      'media and sort map to the API parameters; videos never send hasMedia',
      () {
        const filters = SearchPostFilters(hasMedia: false, recent: true);

        expect(filters.toQuery(), containsPair('hasMedia', false));
        expect(filters.toQuery(), containsPair('sort', 'recent'));
        expect(filters.toQuery(videos: true)['hasMedia'], isNull);
        expect(
          const SearchPostFilters().withRecent(false).toQuery()['sort'],
          isNull,
        );
      },
    );

    test('copies replace one field and keep the rest', () {
      final base = SearchPostFilters(
        since: DateTime(2026, 1, 1),
        hasMedia: true,
        recent: true,
      );

      final cleared = base.withDates(null, null);
      expect(cleared.since, isNull);
      expect(cleared.hasMedia, isTrue);
      expect(cleared.recent, isTrue);
      expect(base.withMedia(null).since, DateTime(2026, 1, 1));
    });
  });

  group('SearchResult', () {
    test('reads the media and account kinds', () {
      expect(
        SearchResult.fromJson(
          postHit('p1', 'x', mediaKind: 'SHORT_VIDEO'),
        ).mediaKind,
        'SHORT_VIDEO',
      );
      expect(
        SearchResult.fromJson(
          userHit('u1', 'priya', accountKind: 'CREATOR'),
        ).accountKind,
        'CREATOR',
      );
      expect(SearchResult.fromJson(postHit('p2', 'y')).mediaKind, isNull);
    });
  });

  group('SearchScreen', () {
    testWidgets(
      'typing suggests people from the prefix index and never runs a search',
      (tester) async {
        final harness = TestHarness();
        harness.backend
          ..on(
            'GET',
            '/api/v1/search/users/suggest',
            (_) => [userHit('u1', 'priya')],
          )
          ..on(
            'GET',
            '/api/v1/search',
            (_) => hits([postHit('p1', 'hello priya')]),
          );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const SearchScreen());

        await tester.enterText(find.byKey(const Key('search-field')), 'pri');
        await tester.pump(const Duration(milliseconds: 300));
        await tester.pump();

        final suggest = harness.backend.calls(
          'GET',
          '/api/v1/search/users/suggest',
        );
        expect(suggest, hasLength(1));
        expect(suggest.single.url.queryParameters['q'], 'pri');
        expect(harness.backend.calls('GET', '/api/v1/search'), isEmpty);
        expect(find.text('Priya priya'), findsOneWidget);

        // The "Search for…" row runs the search for the typed text.
        await tester.tap(find.text(l10n.searchFor('pri')));
        await tester.pumpAndSettle();
        expect(
          harness.backend
              .calls('GET', '/api/v1/search')
              .single
              .url
              .queryParameters['q'],
          'pri',
        );
        expect(find.text('hello priya'), findsOneWidget);
      },
    );

    testWidgets('a new prefix immediately hides completed suggestions', (
      tester,
    ) async {
      final harness = TestHarness();
      const endpoint = '/api/v1/search/users/suggest';
      final newer = Completer<List<Map<String, Object?>>>();
      harness.backend.on('GET', endpoint, (request) {
        return switch (request.url.queryParameters['q']) {
          'pri' => [userHit('u1', 'priya')],
          'ali' => newer.future,
          _ => throw StateError('Unexpected suggestion prefix'),
        };
      });
      await harness.boot();
      await pumpScreen(tester, harness, const SearchScreen());
      final field = find.byKey(const Key('search-field'));

      await tester.enterText(field, 'pri');
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump();
      expect(find.text('Priya priya'), findsOneWidget);

      await tester.enterText(field, 'ali');
      await tester.pump();
      expect(harness.backend.calls('GET', endpoint), hasLength(1));
      expect(find.text('Priya priya'), findsNothing);

      await tester.pump(const Duration(milliseconds: 300));
      expect(
        harness.backend.calls('GET', endpoint).last.url.queryParameters['q'],
        'ali',
      );
      expect(find.text('Priya priya'), findsNothing);
      newer.complete([userHit('u2', 'alia')]);
      await tester.pumpAndSettle();

      expect(find.text('Priya alia'), findsOneWidget);
      expect(find.text('Priya priya'), findsNothing);
      expect(harness.backend.calls('GET', endpoint), hasLength(2));
      expect(harness.backend.calls('GET', '/api/v1/search'), isEmpty);
    });

    for (final stoppedPrefix in ['', 'p', '#planet']) {
      testWidgets(
        'editing to "$stoppedPrefix" ignores late people suggestions',
        (tester) async {
          final harness = TestHarness();
          const endpoint = '/api/v1/search/users/suggest';
          final older = Completer<List<Map<String, Object?>>>();
          harness.backend.on('GET', endpoint, (_) => older.future);
          await harness.boot();
          await pumpScreen(tester, harness, const SearchScreen());
          final field = find.byKey(const Key('search-field'));

          await tester.enterText(field, 'pri');
          await tester.pump(const Duration(milliseconds: 300));
          expect(
            harness.backend
                .calls('GET', endpoint)
                .single
                .url
                .queryParameters['q'],
            'pri',
          );

          await tester.enterText(field, stoppedPrefix);
          await tester.pump();
          older.complete([userHit('u1', 'priya')]);
          await tester.pump(const Duration(milliseconds: 300));
          await tester.pump();
          expect(find.text('Priya priya'), findsNothing);

          // Empty input hides the typeahead. Enter a valid prefix without
          // reaching the debounce, then cancel it; the stale row must not flash.
          if (stoppedPrefix.isEmpty) {
            await tester.enterText(field, 'ali');
            await tester.pump();
            expect(find.text('Priya priya'), findsNothing);
            await tester.enterText(field, '');
            await tester.pump();
          }
          expect(harness.backend.calls('GET', endpoint), hasLength(1));
          expect(harness.backend.calls('GET', '/api/v1/search'), isEmpty);
        },
      );
    }

    testWidgets('a single character asks for no suggestions', (tester) async {
      final harness = TestHarness();
      await harness.boot();
      await pumpScreen(tester, harness, const SearchScreen());

      await tester.enterText(find.byKey(const Key('search-field')), 'p');
      await tester.pump(const Duration(milliseconds: 300));

      expect(
        harness.backend.calls('GET', '/api/v1/search/users/suggest'),
        isEmpty,
      );
    });

    testWidgets('each tab is its own endpoint', (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/search', (_) => hits(const []))
        ..on(
          'GET',
          '/api/v1/search/videos',
          (_) => hits([postHit('v1', 'a reel', mediaKind: 'SHORT_VIDEO')]),
        )
        ..on(
          'GET',
          '/api/v1/search/creators',
          (_) => hits([userHit('u2', 'maker', accountKind: 'CREATOR')]),
        )
        ..on(
          'GET',
          '/api/v1/events/search',
          (_) => {'items': const [], 'nextCursor': null},
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        const SearchScreen(initialQuery: 'jaipur'),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('search-tab-videos')));
      await tester.pumpAndSettle();
      expect(
        harness.backend
            .calls('GET', '/api/v1/search/videos')
            .single
            .url
            .queryParameters['q'],
        'jaipur',
      );
      expect(
        find.text('${l10n.searchShortVideoLabel} · a reel'),
        findsOneWidget,
      );

      await tester.ensureVisible(find.byKey(const Key('search-tab-creators')));
      await tester.tap(find.byKey(const Key('search-tab-creators')));
      await tester.pumpAndSettle();
      expect(
        harness.backend.calls('GET', '/api/v1/search/creators'),
        hasLength(1),
      );
      expect(find.text('${l10n.searchCreatorLabel} · @maker'), findsOneWidget);

      await tester.ensureVisible(find.byKey(const Key('search-tab-events')));
      await tester.tap(find.byKey(const Key('search-tab-events')));
      await tester.pumpAndSettle();
      final events = harness.backend.calls('GET', '/api/v1/events/search');
      expect(
        events.single.url.queryParameters.containsKey('upcoming'),
        isFalse,
      );

      await tester.tap(find.byKey(const Key('search-filter-include-past')));
      await tester.pumpAndSettle();
      expect(
        harness.backend
            .calls('GET', '/api/v1/events/search')
            .last
            .url
            .queryParameters['upcoming'],
        'false',
      );
    });

    testWidgets('post filters are server-side and a cursor pages with them', (
      tester,
    ) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/search', (_) => hits(const []))
        ..on('GET', '/api/v1/search/posts', (request) {
          final cursor = request.url.queryParameters['cursor'];
          return cursor == null
              ? hits([postHit('p1', 'first page')], nextCursor: 'c-1')
              : hits([postHit('p2', 'second page')]);
        });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        const SearchScreen(initialQuery: 'chai'),
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('search-tab-posts')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(
        find.byKey(const Key('search-filter-text-only')),
      );
      await tester.tap(find.byKey(const Key('search-filter-text-only')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('search-sort-recent')));
      await tester.tap(find.byKey(const Key('search-sort-recent')));
      await tester.pumpAndSettle();

      final filtered = harness.backend
          .calls('GET', '/api/v1/search/posts')
          .last
          .url
          .queryParameters;
      expect(filtered['sort'], 'recent');
      expect(filtered['hasMedia'], 'false');
      expect(filtered.containsKey('cursor'), isFalse);
      expect(find.text('first page'), findsOneWidget);

      await tester.tap(find.byKey(const Key('search-load-more')));
      await tester.pumpAndSettle();
      final next = harness.backend
          .calls('GET', '/api/v1/search/posts')
          .last
          .url
          .queryParameters;
      expect(next['cursor'], 'c-1');
      // The cursor is bound to the filters, so they travel with it.
      expect(next['sort'], 'recent');
      expect(next['hasMedia'], 'false');
      expect(find.text('first page'), findsOneWidget);
      expect(find.text('second page'), findsOneWidget);
      expect(find.text(l10n.searchEndOfResults), findsOneWidget);
    });

    testWidgets('an empty cursor page keeps the exact continuation control', (
      tester,
    ) async {
      final harness = TestHarness();
      const cursor = 'opaque+search/cursor';
      harness.backend
        ..on('GET', '/api/v1/search', (_) => hits(const []))
        ..on('GET', '/api/v1/search/posts', (request) {
          final params = request.url.queryParameters;
          expect(params['q'], 'chai');
          if (params['cursor'] == null) {
            return hits(const [], nextCursor: cursor);
          }
          expect(params['cursor'], cursor);
          return hits([postHit('p2', 'Second page result')]);
        });
      await harness.boot();
      final l = await english();
      await pumpScreen(
        tester,
        harness,
        const SearchScreen(initialQuery: 'chai'),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('search-tab-posts')));
      await tester.pumpAndSettle();
      expect(find.text(l.emptySearchNoResults('chai')), findsNothing);
      await tester.tap(find.byKey(const Key('search-load-more')));
      await tester.pumpAndSettle();
      expect(find.text('Second page result'), findsOneWidget);
      expect(find.byKey(const Key('search-load-more')), findsNothing);
      expect(find.text(l.searchEndOfResults), findsOneWidget);
      expect(
        harness.backend.calls('GET', '/api/v1/search/posts'),
        hasLength(2),
      );
    });

    testWidgets(
      'a single-page surface says more exist instead of offering a dead button',
      (tester) async {
        final harness = TestHarness();
        harness.backend.on(
          'GET',
          '/api/v1/search',
          (_) => hits([postHit('p1', 'one')], hasMore: true),
        );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(
          tester,
          harness,
          const SearchScreen(initialQuery: 'chai'),
        );
        await tester.pumpAndSettle();

        expect(find.byKey(const Key('search-load-more')), findsNothing);
        expect(find.text(l10n.searchMoreExist), findsOneWidget);
      },
    );
  });
}
