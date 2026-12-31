import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/search/search_screen.dart';
import 'package:nexora_mobile/src/models/search.dart';

import 'support/harness.dart';
import 'search_test.dart' show hits, userHit, postHit;

const users = '/api/v1/search/users';
const creators = '/api/v1/search/creators';

Future<void> tapKey(WidgetTester tester, String key) async {
  final control = find.byKey(Key(key));
  await tester.ensureVisible(control);
  await tester.tap(control);
  await tester.pumpAndSettle();
}

Map<String, String> lastQuery(TestHarness h, String path) =>
    h.backend.calls('GET', path).last.url.queryParameters;

void initial(TestHarness h) {
  h.backend
    ..on(
      'GET',
      '/api/v1/search',
      (_) => hits([postHit('first', 'All initial result')]),
    )
    ..on('GET', '/api/v1/search/recent', (_) => <Object>[])
    ..on('GET', '/api/v1/search/trending', (_) => {'terms': <Object>[]});
}

void main() {
  test(
    'immutable account filter copies preserve the other selected dimension',
    () {
      const base = SearchPeopleFilters(kind: SearchPeopleKind.business);
      final next = base.withVerified(true);
      expect(base.verifiedOnly, isFalse);
      expect(next.kind, SearchPeopleKind.business);
      expect(next.withKind(null).verifiedOnly, isTrue);
      expect(SearchPeopleFilters.none.isActive, isFalse);
    },
  );

  testWidgets(
    'People controls issue exact server filters and clear back to native default',
    (t) async {
      final h = TestHarness();
      initial(h);
      h.backend.on('GET', users, (r) {
        final q = r.url.queryParameters;
        return hits([
          userHit(
            'person-${q['kind'] ?? 'all'}',
            '${q['kind'] ?? 'all'}-result',
            accountKind: q['kind']?.toUpperCase(),
          ),
        ], hasMore: true);
      });
      await h.boot();
      await pumpScreen(t, h, const SearchScreen(initialQuery: 'jaipur'));
      await t.pumpAndSettle();
      final l = await english();
      await tapKey(t, 'search-tab-people');
      expect(lastQuery(h, users), {'q': 'jaipur', 'limit': '25'});
      expect(find.text(l.searchFilterAnyAccount), findsOneWidget);
      await tapKey(t, 'search-people-verified');
      expect(lastQuery(h, users), {
        'q': 'jaipur',
        'limit': '25',
        'verified': 'true',
      });
      await tapKey(t, 'search-people-kind-creator');
      expect(lastQuery(h, users), {
        'q': 'jaipur',
        'limit': '25',
        'verified': 'true',
        'kind': 'creator',
      });
      await tapKey(t, 'search-people-kind-business');
      expect(lastQuery(h, users), {
        'q': 'jaipur',
        'limit': '25',
        'verified': 'true',
        'kind': 'business',
      });
      expect(find.text('Priya business-result'), findsOneWidget);
      expect(find.text(l.searchMoreExist), findsOneWidget);
      expect(find.byKey(const Key('search-load-more')), findsNothing);
      // No client-side filtering of an already returned page; current server
      // results are shown as returned, even if a projected badge is absent.
      expect(find.text('Priya creator-result'), findsNothing);
      await tapKey(t, 'search-people-clear');
      expect(lastQuery(h, users), {'q': 'jaipur', 'limit': '25'});
      expect(
        t
            .widget<ChoiceChip>(
              find.byKey(const Key('search-people-kind-default')),
            )
            .selected,
        isTrue,
      );
      expect(
        t
            .widget<FilterChip>(find.byKey(const Key('search-people-verified')))
            .selected,
        isFalse,
      );
      expect(h.backend.calls('GET', creators), isEmpty);
      expect(h.backend.calls('GET', '/api/v1/search/users/suggest'), isEmpty);
      await tapKey(t, 'search-people-kind-default');
      expect(h.backend.calls('GET', users), hasLength(5));
    },
  );

  testWidgets(
    'Creators default stays professional; each tab retains its own explicit filters',
    (t) async {
      final h = TestHarness();
      initial(h);
      h.backend
        ..on('GET', users, (_) => hits([userHit('person', 'person')]))
        ..on(
          'GET',
          creators,
          (_) => hits([userHit('maker', 'maker', accountKind: 'CREATOR')]),
        );
      await h.boot();
      await pumpScreen(t, h, const SearchScreen(initialQuery: 'music'));
      await t.pumpAndSettle();
      final l = await english();
      await tapKey(t, 'search-tab-people');
      await tapKey(t, 'search-people-kind-business');
      await tapKey(t, 'search-people-verified');
      await tapKey(t, 'search-tab-creators');
      expect(lastQuery(h, creators), {'q': 'music', 'limit': '25'});
      expect(find.text(l.searchFilterAllProfessionals), findsOneWidget);
      expect(find.text(l.searchPeopleReturned), findsOneWidget);
      expect(find.byKey(const Key('search-load-more')), findsNothing);
      await tapKey(t, 'search-people-kind-creator');
      expect(lastQuery(h, creators), {
        'q': 'music',
        'limit': '25',
        'kind': 'creator',
      });
      await tapKey(t, 'search-tab-people');
      expect(lastQuery(h, users), {
        'q': 'music',
        'limit': '25',
        'kind': 'business',
        'verified': 'true',
      });
      await tapKey(t, 'search-tab-creators');
      expect(lastQuery(h, creators), {
        'q': 'music',
        'limit': '25',
        'kind': 'creator',
      });
      await tapKey(t, 'search-people-clear');
      expect(lastQuery(h, creators), {'q': 'music', 'limit': '25'});
      await tapKey(t, 'search-tab-all');
      expect(find.byKey(const Key('search-people-verified')), findsNothing);
      expect(lastQuery(h, '/api/v1/search'), {'q': 'music', 'limit': '25'});
    },
  );

  testWidgets(
    'late unfiltered response cannot replace newer filter or query result',
    (t) async {
      final h = TestHarness();
      initial(h);
      final held = Completer<Object?>();
      h.backend.on('GET', users, (r) {
        final q = r.url.queryParameters;
        if (q['verified'] == null) return held.future;
        return hits([userHit('current', 'current')]);
      });
      await h.boot();
      await pumpScreen(t, h, const SearchScreen(initialQuery: 'old query'));
      await t.pumpAndSettle();
      final people = find.byKey(const Key('search-tab-people'));
      await t.tap(people);
      await t.pump();
      await t.pump(const Duration(milliseconds: 100));
      final verified = find.byKey(const Key('search-people-verified'));
      await t.ensureVisible(verified);
      await t.tap(verified);
      await t.pumpAndSettle();
      held.complete(hits([userHit('retired', 'old-result')]));
      await t.pumpAndSettle();
      expect(find.text('Priya current'), findsOneWidget);
      expect(find.text('Priya old-result'), findsNothing);
      final stale = t.widget<FilterChip>(verified).onSelected!;
      final before = h.backend.calls('GET', users).length;
      await t.enterText(find.byKey(const Key('search-field')), 'new query');
      await t.pump();
      stale(false);
      await t.pump();
      expect(h.backend.calls('GET', users), hasLength(before));
    },
  );

  testWidgets(
    'unexpected People cursor is a read error; explicit filter clear starts from first native page',
    (t) async {
      final h = TestHarness();
      initial(h);
      h.backend.on('GET', users, (r) {
        if (r.url.queryParameters['kind'] == 'creator') {
          return hits([userHit('bad', 'bad')], nextCursor: 'unexpected/+');
        }
        return hits([userHit('ok', 'ok')]);
      });
      await h.boot();
      await pumpScreen(t, h, const SearchScreen(initialQuery: 'terms'));
      await t.pumpAndSettle();
      await tapKey(t, 'search-tab-people');
      await tapKey(t, 'search-people-kind-creator');
      expect(find.text('Priya bad'), findsNothing);
      expect(find.byKey(const Key('search-load-more')), findsNothing);
      expect(find.byKey(const Key('search-people-clear')), findsOneWidget);
      await tapKey(t, 'search-people-clear');
      expect(lastQuery(h, users), {'q': 'terms', 'limit': '25'});
      expect(find.text('Priya ok'), findsOneWidget);
      expect(h.backend.calls('GET', users), hasLength(3));
    },
  );

  testWidgets(
    'owner replacement retires old People filter callback and reopens unfiltered',
    (t) async {
      final h = TestHarness();
      initial(h);
      h.backend.on('GET', users, (_) => hits([userHit('one', 'person')]));
      await h.boot();
      await pumpScreen(t, h, const SearchScreen(initialQuery: 'first'));
      await t.pumpAndSettle();
      await tapKey(t, 'search-tab-people');
      await tapKey(t, 'search-people-kind-business');
      final stale = t
          .widget<FilterChip>(find.byKey(const Key('search-people-verified')))
          .onSelected!;
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'new-owner'},
      );
      await h.services.api.setTokens(
        const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
      );
      await h.services.session.refreshProfile();
      await t.pumpAndSettle();
      final calls = h.backend.calls('GET', users).length;
      stale(true);
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', users), hasLength(calls));
      await t.enterText(find.byKey(const Key('search-field')), 'second');
      await t.testTextInput.receiveAction(TextInputAction.search);
      await t.pumpAndSettle();
      await tapKey(t, 'search-tab-people');
      expect(lastQuery(h, users), {'q': 'second', 'limit': '25'});
    },
  );

  testWidgets(
    'small RTL viewport scrolls real account filters and clears current route',
    (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 480);
      addTearDown(t.view.resetDevicePixelRatio);
      addTearDown(t.view.resetPhysicalSize);
      final h = TestHarness();
      initial(h);
      h.backend.on(
        'GET',
        creators,
        (_) => hits([userHit('maker', 'maker', accountKind: 'BUSINESS')]),
      );
      await h.boot();
      await pumpScreen(
        t,
        h,
        const SearchScreen(initialQuery: 'jaipur'),
        locale: const Locale('ar'),
      );
      await t.pumpAndSettle();
      await tapKey(t, 'search-tab-creators');
      await tapKey(t, 'search-people-kind-business');
      await tapKey(t, 'search-people-verified');
      expect(lastQuery(h, creators), {
        'q': 'jaipur',
        'limit': '25',
        'kind': 'business',
        'verified': 'true',
      });
      await tapKey(t, 'search-people-clear');
      expect(lastQuery(h, creators), {'q': 'jaipur', 'limit': '25'});
      expect(t.takeException(), isNull);
    },
  );
}
