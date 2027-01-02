import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/features/search/search_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/search.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'people_search_filters_test.dart' show initial, tapKey;
import 'search_test.dart' show hits, userHit;
import 'support/harness.dart';

const meta = '/api/v1/meta/config';
const users = '/api/v1/search/users';
const creators = '/api/v1/search/creators';
const peoplePage = '$users/page';
const creatorPage = '$creators/page';
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const third = '33333333-3333-4333-8333-333333333333';
const tokenA = 'a0123456789012345678901234567890123456789012';
const tokenB = 'b0123456789012345678901234567890123456789012';
const tokenC = 'c0123456789012345678901234567890123456789012';

Map<String, Object?> hit(
  String id,
  String name, {
  String? kind,
  bool verified = false,
}) => {
  'id': id,
  'type': 'USER',
  'handle': '${name.toLowerCase()}_handle',
  'title': name,
  'verified': verified,
  'matchedTerms': ['query'],
  'popularity': 2,
  'accountKind': kind,
};
Map<String, Object?> page({
  List<Object?> rows = const [],
  String? next,
  String continuation = 'EXHAUSTED',
}) => {'results': rows, 'nextCursor': next, 'continuation': continuation};

class Fixture {
  final h = TestHarness();
  Object config = {
    'capabilities': {'peopleSearchContinuation': true},
  };
  Completer<Object?>? heldConfig;
  int configReads = 0;
  Fixture() {
    initial(h);
    h.backend
      ..on('GET', meta, (_) {
        configReads++;
        return heldConfig?.future ?? config;
      })
      ..on(
        'GET',
        users,
        (_) => hits([userHit('legacy', 'legacy')], hasMore: true),
      )
      ..on(
        'GET',
        creators,
        (_) => hits([
          userHit('legacy', 'legacy', accountKind: 'CREATOR'),
        ], hasMore: true),
      )
      ..on('GET', peoplePage, (_) => page())
      ..on('GET', creatorPage, (_) => page());
  }

  Future<void> open(
    WidgetTester t, {
    bool registered = false,
    Locale locale = const Locale('en'),
  }) async {
    await h.boot();
    if (registered) {
      final router = buildRouter(h.services);
      addTearDown(router.dispose);
      router.go('/search?q=query');
      await t.pumpWidget(
        NexoraScope(
          services: h.services,
          child: MaterialApp.router(
            theme: nexoraLightTheme,
            locale: locale,
            localizationsDelegates: L10n.localizationsDelegates,
            supportedLocales: L10n.supportedLocales,
            routerConfig: router,
          ),
        ),
      );
    } else {
      await pumpScreen(
        t,
        h,
        const SearchScreen(initialQuery: 'query'),
        locale: locale,
      );
    }
    await t.pumpAndSettle();
    expect(find.byType(SearchScreen), findsOneWidget);
  }
}

final more = find.byKey(const Key('search-load-more'));
final restart = find.byKey(const Key('search-people-restart'));

Future<void> next(WidgetTester t) async {
  await t.ensureVisible(more);
  await t.tap(more);
  await t.pumpAndSettle();
}

void main() {
  test(
    'absent or false capability only uses legacy bounded first page; malformed or failed does not downgrade',
    () async {
      final f = Fixture();
      await f.h.boot();
      for (final value in <Object>[
        {},
        {'capabilities': {}},
        {
          'capabilities': {'peopleSearchContinuation': false},
        },
      ]) {
        f.config = value;
        final response = await f.h.services.discovery.searchPeopleWindow(
          'query',
        );
        expect(response.peopleContinuation, isNull);
        expect(response.hasMore, true);
        expect(response.nextCursor, isNull);
      }
      final calls = f.h.backend.calls('GET', users).length;
      for (final value in <Object>[
        {'capabilities': null},
        {
          'capabilities': {'peopleSearchContinuation': 'true'},
        },
      ]) {
        f.config = value;
        await expectLater(
          f.h.services.discovery.searchPeopleWindow('query'),
          throwsFormatException,
        );
      }
      f.config = FakeBackend.json({}, 503);
      await expectLater(
        f.h.services.discovery.searchPeopleWindow('query'),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 503)),
      );
      expect(f.h.backend.calls('GET', users), hasLength(calls));
      expect(f.h.backend.calls('GET', peoplePage), isEmpty);
    },
  );

  test(
    'true capability exact native route filters and cursor chain; malformed pages fail',
    () async {
      final f = Fixture();
      await f.h.boot();
      f.h.backend.on('GET', creatorPage, (r) {
        expect(r.url.queryParameters, {
          'q': 'Aa & B + हिन्दी',
          'limit': '20',
          'verified': 'true',
          'kind': 'business',
        });
        return page(
          rows: [hit(first, 'First', kind: 'BUSINESS', verified: true)],
          next: tokenA,
          continuation: 'MORE',
        );
      });
      final response = await f.h.services.discovery.searchPeopleWindow(
        'Aa & B + हिन्दी',
        creatorsOnly: true,
        verifiedOnly: true,
        kind: SearchPeopleKind.business,
      );
      expect(response.peopleContinuation, PeopleSearchContinuation.more);
      expect(response.nextCursor, tokenA);
      final before = f.configReads;
      f.config = {
        'capabilities': {'peopleSearchContinuation': false},
      };
      f.h.backend.on('GET', creatorPage, (r) {
        expect(r.url.queryParameters, {
          'q': 'Aa & B + हिन्दी',
          'limit': '20',
          'verified': 'true',
          'kind': 'business',
          'cursor': tokenA,
        });
        return page(next: tokenB, continuation: 'MORE');
      });
      final continuation = await f.h.services.discovery.searchPeopleWindow(
        'Aa & B + हिन्दी',
        creatorsOnly: true,
        verifiedOnly: true,
        kind: SearchPeopleKind.business,
        cursor: tokenA,
      );
      expect(continuation.results, isEmpty);
      expect(continuation.nextCursor, tokenB);
      expect(f.configReads, before);
      // Exact shape and closed native result kind; never drop individual malformed rows into false empty.
      for (final invalid in <Object>[
        {'results': [], 'continuation': 'EXHAUSTED'},
        page(next: null, continuation: 'MORE'),
        page(next: tokenA, continuation: 'MORE'),
        page(next: tokenB, continuation: 'RETAINED_LIMIT'),
        page(continuation: 'UNKNOWN'),
        page(
          rows: [
            hit(first, 'First', kind: 'BUSINESS', verified: true),
            hit(first, 'First', kind: 'BUSINESS', verified: true),
          ],
        ),
        page(rows: [hit(first, 'First', kind: 'CREATOR', verified: true)]),
        page(rows: [hit(first, 'First', kind: 'BUSINESS')]),
        page(
          rows: [
            {
              ...hit(first, 'First', kind: 'BUSINESS', verified: true),
              'type': 'POST',
            },
          ],
        ),
      ]) {
        f.h.backend.on('GET', creatorPage, (_) => invalid);
        await expectLater(
          f.h.services.discovery.searchPeopleWindow(
            'Aa & B + हिन्दी',
            creatorsOnly: true,
            verifiedOnly: true,
            kind: SearchPeopleKind.business,
            cursor: tokenA,
          ),
          throwsFormatException,
        );
      }
      expect(f.configReads, before);
      expect(f.h.backend.calls('GET', creators), isEmpty);
    },
  );

  testWidgets(
    'registered People sparse MORE, exact same filters and retained terminal',
    (t) async {
      final f = Fixture();
      f.h.backend.on('GET', peoplePage, (r) {
        final q = r.url.queryParameters;
        if (q['kind'] != 'creator' || q['verified'] != 'true') return page();
        expect(q['q'], 'query');
        expect(q['limit'], '25');
        if (q['cursor'] == null) {
          return page(next: tokenA, continuation: 'MORE');
        }
        if (q['cursor'] == tokenA) {
          return page(
            rows: [hit(first, 'First', kind: 'CREATOR', verified: true)],
            next: tokenB,
            continuation: 'MORE',
          );
        }
        expect(q['cursor'], tokenB);
        return page(continuation: 'RETAINED_LIMIT');
      });
      await f.open(t, registered: true);
      final l = await english();
      await tapKey(t, 'search-tab-people');
      await tapKey(t, 'search-people-kind-creator');
      await tapKey(t, 'search-people-verified');
      expect(find.text(l.emptySearchNoResults('query')), findsNothing);
      expect(more, findsOneWidget);
      final before = f.configReads;
      f.config = {
        'capabilities': {'peopleSearchContinuation': false},
      };
      await next(t);
      expect(find.text('First'), findsOneWidget);
      await next(t);
      expect(find.text('First'), findsOneWidget);
      expect(more, findsNothing);
      expect(find.text(l.searchPeopleRetainedLimit), findsOneWidget);
      expect(f.configReads, before);
      expect(f.h.backend.calls('GET', users), isEmpty);
    },
  );

  testWidgets(
    'empty retained-limit is distinct from exhausted and from legacy bounded',
    (t) async {
      final f = Fixture();
      f.h.backend.on(
        'GET',
        peoplePage,
        (_) => page(continuation: 'RETAINED_LIMIT'),
      );
      f.h.backend.on(
        'GET',
        creatorPage,
        (_) => page(rows: [hit(first, 'First', kind: 'BUSINESS')]),
      );
      await f.open(t);
      final l = await english();
      await tapKey(t, 'search-tab-people');
      expect(find.text(l.searchPeopleRetainedLimit), findsOneWidget);
      expect(find.text(l.emptySearchNoResults('query')), findsNothing);
      await tapKey(t, 'search-tab-creators');
      expect(find.text('First'), findsOneWidget);
      expect(find.text(l.searchPeopleExhausted), findsOneWidget);
      expect(more, findsNothing);
      f.config = {};
      await tapKey(t, 'search-tab-people');
      expect(find.text(l.searchMoreExist), findsOneWidget);
      expect(more, findsNothing);
    },
  );

  testWidgets(
    'transient same cursor retry, invalid exact restart, explicit new capability choice',
    (t) async {
      final f = Fixture();
      int attempts = 0;
      f.h.backend.on('GET', peoplePage, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) {
          return page(
            rows: [hit(first, 'First')],
            next: tokenA,
            continuation: 'MORE',
          );
        }
        expect(cursor, tokenA);
        attempts++;
        return switch (attempts) {
          1 => FakeBackend.json({
            'error': {'code': 'DEPENDENCY_UNAVAILABLE', 'message': 'Temporary'},
          }, 503),
          2 => FakeBackend.json({
            'error': {'code': 'RATE_LIMITED', 'message': 'Wait'},
          }, 429),
          _ => FakeBackend.json({
            'error': {'code': 'INVALID_CURSOR', 'message': 'Restart'},
          }, 400),
        };
      });
      await f.open(t);
      await tapKey(t, 'search-tab-people');
      final before = f.configReads;
      f.config = {
        'capabilities': {'peopleSearchContinuation': false},
      };
      await next(t);
      expect(find.text('First'), findsOneWidget);
      expect(more, findsOneWidget);
      expect(restart, findsOneWidget);
      await next(t);
      expect(more, findsOneWidget);
      await next(t);
      expect(more, findsNothing);
      expect(restart, findsOneWidget);
      expect(find.text('First'), findsOneWidget);
      expect(f.configReads, before);
      expect(f.h.backend.calls('GET', users), isEmpty);
      await t.ensureVisible(restart);
      await t.tap(restart);
      await t.pumpAndSettle();
      expect(f.configReads, before + 1);
      expect(f.h.backend.calls('GET', users), hasLength(1));
      expect(find.text('First'), findsNothing);
      expect(find.text((await english()).searchMoreExist), findsOneWidget);
    },
  );

  testWidgets(
    'duplicate and cyclic continuation retain prior rows and identical retry key',
    (t) async {
      final f = Fixture();
      int attempts = 0;
      f.h.backend.on('GET', peoplePage, (r) {
        return switch (r.url.queryParameters['cursor']) {
          null => page(
            rows: [hit(first, 'First')],
            next: tokenA,
            continuation: 'MORE',
          ),
          tokenA => page(
            rows: [hit(second, 'Second')],
            next: tokenB,
            continuation: 'MORE',
          ),
          tokenB => switch (++attempts) {
            1 => page(
              rows: [hit(first, 'Duplicate')],
              next: tokenC,
              continuation: 'MORE',
            ),
            2 => page(next: tokenA, continuation: 'MORE'),
            _ => page(rows: [hit(third, 'Third')]),
          },
          _ => throw StateError('invented cursor'),
        };
      });
      await f.open(t);
      await tapKey(t, 'search-tab-people');
      await next(t);
      await next(t);
      expect(find.text('Duplicate'), findsNothing);
      expect(find.text((await english()).searchLoadMoreFailed), findsOneWidget);
      await next(t);
      expect(find.text((await english()).searchLoadMoreFailed), findsOneWidget);
      await next(t);
      expect(find.text('Third'), findsOneWidget);
      expect(more, findsNothing);
      final calls = f.h.backend.calls('GET', peoplePage);
      expect(calls.map((r) => r.url.queryParameters['cursor']).toList(), [
        null,
        tokenA,
        tokenB,
        tokenB,
        tokenB,
      ]);
    },
  );

  testWidgets(
    'new filter retires old cursor and callback; old page cannot adopt',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      f.h.backend.on('GET', peoplePage, (r) {
        final q = r.url.queryParameters;
        if (q['kind'] == 'business') {
          return page(rows: [hit(second, 'New', kind: 'BUSINESS')]);
        }
        if (q['cursor'] == null) {
          return page(next: tokenA, continuation: 'MORE');
        }
        return held.future;
      });
      await f.open(t);
      await tapKey(t, 'search-tab-people');
      final stale = t.widget<OutlinedButton>(more).onPressed!;
      await t.tap(more);
      await t.pump();
      final filter = find.byKey(const Key('search-people-kind-business'));
      await t.ensureVisible(filter);
      await t.tap(filter);
      await t.pumpAndSettle();
      held.complete(
        page(rows: [hit(first, 'Old')], next: tokenB, continuation: 'MORE'),
      );
      await t.pumpAndSettle();
      expect(find.text('New'), findsOneWidget);
      expect(find.text('Old'), findsNothing);
      final before = f.h.backend.calls('GET', peoplePage).length;
      stale();
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', peoplePage), hasLength(before));
    },
  );

  testWidgets(
    'editing query retires held capability before any additive or legacy dispatch',
    (t) async {
      final f = Fixture();
      await f.open(t);
      f.heldConfig = Completer<Object?>();
      await t.tap(find.byKey(const Key('search-tab-people')));
      await t.pump();
      await t.enterText(
        find.byKey(const Key('search-field')),
        'different query',
      );
      await t.pump();
      f.heldConfig!.complete(f.config);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', peoplePage), isEmpty);
      expect(f.h.backend.calls('GET', users), isEmpty);
      await t.enterText(find.byKey(const Key('search-field')), 'query');
      await t.pumpAndSettle();
      expect(restart, findsOneWidget);
    },
  );

  testWidgets('owner replacement retires pending continuation and prior rows', (
    t,
  ) async {
    final f = Fixture();
    final held = Completer<Object?>();
    f.h.backend.on(
      'GET',
      peoplePage,
      (r) => r.url.queryParameters['cursor'] == null
          ? page(rows: [hit(first, 'Old')], next: tokenA, continuation: 'MORE')
          : held.future,
    );
    await f.open(t);
    await tapKey(t, 'search-tab-people');
    await t.tap(more);
    await t.pump();
    f.h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement'},
    );
    await f.h.services.session.adoptSession(
      const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
    );
    held.complete(page(rows: [hit(second, 'Late')]));
    await t.pumpAndSettle();
    expect(find.text('Old'), findsNothing);
    expect(find.text('Late'), findsNothing);
    expect(more, findsNothing);
    expect(f.h.backend.calls('GET', users), isEmpty);
  });

  testWidgets('small Arabic empty MORE and retained limit are reachable', (
    t,
  ) async {
    t.view.physicalSize = const Size(320, 480);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final f = Fixture();
    f.h.backend.on(
      'GET',
      peoplePage,
      (r) => r.url.queryParameters['cursor'] == null
          ? page(next: tokenA, continuation: 'MORE')
          : page(continuation: 'RETAINED_LIMIT'),
    );
    const ar = Locale('ar');
    await f.open(t, locale: ar);
    await tapKey(t, 'search-tab-people');
    await next(t);
    final l = await L10n.delegate.load(ar);
    expect(find.text(l.searchPeopleRetainedLimit), findsOneWidget);
    expect(
      Directionality.of(t.element(find.text(l.searchPeopleRetainedLimit))),
      TextDirection.rtl,
    );
    expect(t.takeException(), isNull);
  });
  testWidgets(
    'same owner credential renewal retires chain before delayed continuation',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      f.h.backend.on(
        'GET',
        peoplePage,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(
                rows: [hit(first, 'First')],
                next: tokenA,
                continuation: 'MORE',
              )
            : held.future,
      );
      await f.open(t);
      await tapKey(t, 'search-tab-people');
      await t.tap(more);
      await t.pump();
      final session = f.h.services.api.sessionGeneration;
      final epoch = f.h.services.api.credentialEpoch;
      var reads = 0;
      const unrelated = '/api/v1/synthetic-renew-probe';
      f.h.backend
        ..on(
          'GET',
          unrelated,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 1},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {'accessToken': 'renewed', 'refreshToken': 'renewed-refresh'},
        );
      await f.h.services.api.get(unrelated);
      await t.pump();
      expect(f.h.services.api.sessionGeneration, session);
      expect(f.h.services.api.credentialEpoch, isNot(epoch));
      held.complete(page(rows: [hit(second, 'Late')]));
      await t.pumpAndSettle();
      expect(find.text('First'), findsNothing);
      expect(find.text('Late'), findsNothing);
      expect(more, findsNothing);
      expect(restart, findsOneWidget);
      final before = f.configReads;
      f.h.backend.on('GET', peoplePage, (r) {
        expect(r.url.queryParameters.containsKey('cursor'), isFalse);
        return page(rows: [hit(third, 'Fresh')]);
      });
      await t.tap(restart);
      await t.pumpAndSettle();
      expect(find.text('Fresh'), findsOneWidget);
      expect(f.configReads, before + 1);
    },
  );
}
