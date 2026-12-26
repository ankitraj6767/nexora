import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/search/search_screen.dart';
import 'package:nexora_mobile/src/services/discovery_service.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const endpoint = '/api/v1/search/recent';
Map<String, Object?> row(String query) => {
  'query': query,
  'searchedAt': '2026-12-12T09:00:00Z',
};

Future<TestHarness> fixture() async {
  final h = TestHarness();
  h.backend
    ..on('GET', endpoint, (_) => [row('Synthetic previous search')])
    ..on('GET', '/api/v1/search/trending', (_) => {'terms': <Object>[]})
    ..on('DELETE', endpoint, (_) => http.Response('', 204));
  await h.boot();
  return h;
}

void main() {
  test(
    'exact empty204 confirms both copies and old in-flight read cannot repopulate',
    () async {
      final h = await fixture();
      final service = h.services.discovery;
      expect(await service.recentSearches(), ['Synthetic previous search']);
      final held = Completer<Object?>();
      h.backend.on('GET', endpoint, (_) => held.future);
      final pending = service.recentSearches();
      await Future<void>.delayed(Duration.zero);
      expect(
        await service.clearRecentSearches(),
        RecentSearchClearOutcome.confirmed,
      );
      held.complete([row('Retired in-flight search')]);
      expect(await pending, isEmpty);
      expect(
        await h.services.store.readRecentSearches(viewerId: 'u-me'),
        isEmpty,
      );
      expect(service.recentClearReview, isNull);
      expect(h.backend.calls('DELETE', endpoint), hasLength(1));
    },
  );

  for (final response in [
    http.Response('{}', 200),
    http.Response('unexpected', 204),
    http.Response('error', 503),
  ]) {
    test(
      'nonexact ${response.statusCode} local clear no false server claim, review only exact own GET',
      () async {
        final h = await fixture();
        final service = h.services.discovery;
        await service.recentSearches();
        h.backend.on('DELETE', endpoint, (_) => response);
        expect(
          await service.clearRecentSearches(),
          RecentSearchClearOutcome.localOnly,
        );
        expect(service.recentClearReview, RecentSearchClearOutcome.localOnly);
        final before = h.backend.calls('GET', endpoint).length;
        expect(await service.recentSearches(), isEmpty);
        expect(h.backend.calls('GET', endpoint), hasLength(before));
        expect(await service.recentSearches(requireServer: true), [
          'Synthetic previous search',
        ]);
        expect(
          await h.services.store.readRecentSearches(viewerId: 'u-me'),
          isEmpty,
        );
        expect(h.backend.calls('DELETE', endpoint), hasLength(1));
        h.backend.on('GET', endpoint, (_) => <Object>[]);
        expect(await service.recentSearches(requireServer: true), isEmpty);
        expect(service.recentClearReview, isNull);
      },
    );
  }

  test(
    'server exact clear can succeed when local storage write fails; no local false claim',
    () async {
      final h = await fixture();
      final data = <String, String>{};
      final storage = inMemorySecureStorage(data);
      final local = LocalStore(storage);
      await local.writeRecentSearches(
        ['Private cached fixture'],
        viewerId: 'u-me',
        generation: local.privatePageGeneration,
      );
      when(
        () => storage.write(
          key: 'nx_recent_searches',
          value: any(named: 'value'),
        ),
      ).thenThrow(StateError('fixture storage failure'));
      final service = DiscoveryService(
        h.services.api,
        local,
        () => h.services.session.profileCacheOwner,
      );
      expect(
        await service.clearRecentSearches(),
        RecentSearchClearOutcome.serverOnly,
      );
      expect(service.recentClearReview, RecentSearchClearOutcome.serverOnly);
      expect(await local.readRecentSearches(viewerId: 'u-me'), [
        'Private cached fixture',
      ]);
      expect(await service.recentSearches(), isEmpty);
    },
  );

  test(
    'malformed server read cannot replace local review with invented empty state',
    () async {
      final h = await fixture();
      final service = h.services.discovery;
      h.backend.on('DELETE', endpoint, (_) => http.Response('', 503));
      expect(
        await service.clearRecentSearches(),
        RecentSearchClearOutcome.localOnly,
      );
      for (final value in [
        {},
        [
          {'query': 'missing timestamp'},
        ],
        http.Response('[]', 206, headers: {'content-type': 'application/json'}),
      ]) {
        h.backend.on('GET', endpoint, (_) => value);
        await expectLater(
          service.recentSearches(requireServer: true),
          throwsA(anything),
        );
        expect(service.recentClearReview, RecentSearchClearOutcome.localOnly);
      }
    },
  );

  testWidgets(
    'local clear failure notice persists, review does not send another DELETE',
    (t) async {
      final h = await fixture();
      final l = await english();
      await pumpScreen(t, h, const SearchScreen());
      await t.pumpAndSettle();
      expect(find.text('Synthetic previous search'), findsOneWidget);
      h.backend.on(
        'DELETE',
        endpoint,
        (_) => http.Response('no confirmation', 503),
      );
      await t.tap(find.text(l.eventCreateClear));
      await t.pumpAndSettle();
      expect(find.text('Synthetic previous search'), findsNothing);
      expect(find.text(l.searchRecentClearedLocalOnly), findsOneWidget);
      expect(find.text(l.searchRecentCleared), findsNothing);
      await t.tap(find.text(l.searchRecentReviewServer));
      await t.pumpAndSettle();
      expect(find.text('Synthetic previous search'), findsOneWidget);
      expect(h.backend.calls('DELETE', endpoint), hasLength(1));
      h.backend.on('DELETE', endpoint, (_) => http.Response('', 204));
      await t.tap(find.text(l.eventCreateClear));
      await t.pumpAndSettle();
      expect(find.text(l.searchRecentClearedLocalOnly), findsNothing);
      expect(find.text('Synthetic previous search'), findsNothing);
      expect(h.backend.calls('DELETE', endpoint), hasLength(2));
    },
  );

  testWidgets(
    'late old-account clear acknowledgement cannot clear replacement history or announce success',
    (t) async {
      final h = await fixture();
      final l = await english();
      final held = Completer<Object?>();
      h.backend.on('DELETE', endpoint, (_) => held.future);
      await pumpScreen(t, h, const SearchScreen());
      await t.pumpAndSettle();
      await t.tap(find.text(l.eventCreateClear));
      await t.pump();
      h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': 'new-synthetic-owner'},
        )
        ..on('GET', endpoint, (_) => [row('Replacement current history')]);
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      held.complete(http.Response('', 204));
      await t.pumpAndSettle();
      expect(find.text('Replacement current history'), findsOneWidget);
      expect(find.text(l.searchRecentCleared), findsNothing);
      expect(find.text(l.searchRecentClearedLocalOnly), findsNothing);
      expect(h.backend.calls('DELETE', endpoint), hasLength(1));
    },
  );
}
