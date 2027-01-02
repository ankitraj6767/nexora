import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/pages/pages_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/page_service.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'page_browse_scope_test.dart' as fixture;
import 'page_detail_owner_receipt_test.dart' show id, otherId;
import 'support/harness.dart';

const browse = fixture.browse;
const search = fixture.search;
const mine = fixture.mine;
const following = fixture.following;
const category = 'Tech & AI + हिन्दी';
const next = 'opaque+/%?=synthetic';
const secondCategory = 'Arts';
Map<String, Object?> result(
  String value, {
  String name = 'Filtered page',
  String target = id,
}) => {...fixture.publicRow(target: target, name: name), 'category': value};

Future<void> open(
  WidgetTester t,
  TestHarness h, {
  bool registered = false,
  Locale locale = const Locale('en'),
}) async {
  if (registered) {
    final router = buildRouter(h.services);
    addTearDown(router.dispose);
    router.go('/pages');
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
    await pumpScreen(t, h, const PagesScreen(), locale: locale);
  }
  await t.pumpAndSettle();
  expect(find.byType(PagesScreen), findsOneWidget);
}

Future<void> picker(WidgetTester t, String value) async {
  await t.tap(find.byKey(const Key('page-category-picker')));
  await t.pumpAndSettle();
  await t.enterText(find.byKey(const Key('page-category-input')), value);
  await t.pump();
}

Future<void> apply(WidgetTester t) async {
  await t.tap(find.byKey(const Key('page-category-apply')));
  await t.pumpAndSettle();
}

void main() {
  test(
    'native exact category trim, encoding, raw cursor and projection',
    () async {
      final h = await fixture.harness();
      const canonical = '$category\u00a0';
      expect(canonicalPageCategory(' \t$canonical\r '), canonical);
      h.backend.on('GET', browse, (r) {
        expect(r.url.queryParameters['category'], canonical);
        expect(r.url.queryParameters['cursor'], next);
        expect(r.url.queryParameters['limit'], '30');
        expect(r.url.queryParameters.containsKey('q'), isFalse);
        return fixture.page(items: [result(canonical)]);
      });
      final response = await h.services.pages.browseExact(
        'u-me',
        kind: 'discover',
        category: ' \t$canonical\r ',
        cursor: next,
      );
      expect(response.items.single.category, canonical);
      h.backend.on(
        'GET',
        browse,
        (_) => fixture.page(items: [result(canonical.toLowerCase())]),
      );
      await expectLater(
        h.services.pages.browseExact(
          'u-me',
          kind: 'discover',
          category: canonical,
        ),
        throwsFormatException,
      );
    },
  );

  test('invalid or mixed category requests fail without dispatch', () async {
    final h = await fixture.harness();
    for (final value in ['', ' \t ', 'x' * 49, '😀' * 25]) {
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'discover', category: value),
        throwsFormatException,
      );
    }
    for (final kind in ['search', 'mine', 'following']) {
      await expectLater(
        h.services.pages.browseExact(
          'u-me',
          kind: kind,
          query: kind == 'search' ? 'abc' : null,
          category: category,
        ),
        throwsFormatException,
      );
    }
    await expectLater(
      h.services.pages.browseExact(
        'u-me',
        kind: 'discover',
        query: 'abc',
        category: category,
      ),
      throwsFormatException,
    );
    for (final path in [browse, search, mine, following]) {
      expect(h.backend.calls('GET', path), isEmpty);
    }
  });

  testWidgets(
    'registered Discover explicit apply, empty continuation, clear and search',
    (t) async {
      final h = await fixture.harness();
      h.backend.on('GET', browse, (r) {
        final params = r.url.queryParameters;
        expect(params.containsKey('q'), isFalse);
        if (params['category'] == null) {
          return fixture.page(items: [fixture.publicRow()]);
        }
        expect(params['category'], category);
        if (params['cursor'] == null) return fixture.page(next: next);
        expect(params['cursor'], next);
        return fixture.page(items: [result(category)]);
      });
      h.backend.on('GET', search, (r) {
        expect(r.url.queryParameters['q'], 'synthetic');
        expect(r.url.queryParameters.containsKey('category'), isFalse);
        return [fixture.publicRow(name: 'Search result')];
      });
      await open(t, h, registered: true);
      final l = await english();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(h.backend.calls('GET', browse), hasLength(1));
      await picker(t, '  $category  ');
      expect(h.backend.calls('GET', browse), hasLength(1));
      await apply(t);
      expect(find.byKey(const Key('page-category-applied')), findsOneWidget);
      expect(find.byKey(const Key('page-browse-search')), findsNothing);
      expect(find.text(l.pageListCategoryEmptyTitle), findsNothing);
      await t.tap(find.byKey(const Key('page-list-load-more')));
      await t.pumpAndSettle();
      expect(find.text('Filtered page'), findsOneWidget);
      expect(h.backend.calls('GET', browse).last.url.queryParameters, {
        'limit': '30',
        'category': category,
        'cursor': next,
      });
      await t.tap(find.byTooltip(l.pageListCategoryClear));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(h.backend.calls('GET', browse).last.url.queryParameters, {
        'limit': '30',
      });
      final input = find.byKey(const Key('page-browse-search'));
      await t.enterText(input, 'synthetic');
      await t.pump(const Duration(milliseconds: 400));
      await t.pumpAndSettle();
      expect(find.text('Search result'), findsOneWidget);
      await picker(t, category);
      await apply(t);
      expect(find.text('Search result'), findsNothing);
      expect(h.backend.calls('GET', browse).last.url.queryParameters, {
        'limit': '30',
        'category': category,
      });
    },
  );

  testWidgets(
    'category-specific cursor invalid restart and transient same-token retry',
    (t) async {
      final h = await fixture.harness();
      int continuations = 0;
      h.backend.on('GET', browse, (r) {
        final params = r.url.queryParameters;
        if (params['category'] == null) return fixture.page();
        expect(params['category'], category);
        if (params['cursor'] == null) return fixture.page(next: next);
        expect(params['cursor'], next);
        continuations++;
        if (continuations == 1) {
          return FakeBackend.json({
            'error': {'code': 'DEPENDENCY_UNAVAILABLE', 'message': 'Temporary'},
          }, 503);
        }
        return FakeBackend.json({
          'error': {'code': 'INVALID_CURSOR', 'message': 'Restart'},
        }, 400);
      });
      await open(t, h);
      await picker(t, category);
      await apply(t);
      final load = find.byKey(const Key('page-list-load-more'));
      await t.tap(load);
      await t.pumpAndSettle();
      expect(load, findsOneWidget);
      await t.tap(load);
      await t.pumpAndSettle();
      expect(load, findsNothing);
      final reload = find.byKey(const Key('page-list-reload-first'));
      expect(reload, findsOneWidget);
      await t.tap(reload);
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', browse).last.url.queryParameters, {
        'limit': '30',
        'category': category,
      });
      expect(continuations, 2);
    },
  );

  testWidgets(
    'changed category while continuation held ignores stale rows and cursor',
    (t) async {
      final h = await fixture.harness();
      final held = Completer<Object?>();
      h.backend.on('GET', browse, (r) {
        final params = r.url.queryParameters;
        if (params['category'] == null) return fixture.page();
        if (params['category'] == secondCategory) {
          expect(params.containsKey('cursor'), isFalse);
          return fixture.page(
            items: [
              result(secondCategory, name: 'New category row', target: otherId),
            ],
          );
        }
        expect(params['category'], category);
        if (params['cursor'] == null) return fixture.page(next: next);
        return held.future;
      });
      await open(t, h);
      await picker(t, category);
      await apply(t);
      await t.tap(find.byKey(const Key('page-list-load-more')));
      await t.pump();
      await t.tap(find.byKey(const Key('page-category-picker')));
      await t.pump(const Duration(milliseconds: 400));
      await t.enterText(
        find.byKey(const Key('page-category-input')),
        secondCategory,
      );
      await t.pump();
      await t.tap(find.byKey(const Key('page-category-apply')));
      await t.pump(const Duration(milliseconds: 400));
      held.complete(
        fixture.page(
          items: [result(category, name: 'Stale category row')],
          next: 'stale-next',
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('New category row'), findsOneWidget);
      expect(find.text('Stale category row'), findsNothing);
      expect(find.byKey(const Key('page-list-load-more')), findsNothing);
      expect(
        h.backend.calls('GET', browse).last.url.queryParameters['category'],
        secondCategory,
      );
    },
  );

  testWidgets(
    'Mine and Following independent, terminal category empty truthful',
    (t) async {
      final h = await fixture.harness();
      h.backend.on('GET', browse, (r) => fixture.page());
      await open(t, h);
      final l = await english();
      await picker(t, category);
      await apply(t);
      expect(find.text(l.pageListCategoryEmptyTitle), findsOneWidget);
      expect(find.text(l.pageListEmptyTitle), findsNothing);
      await t.tap(find.text(l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(find.byKey(const Key('page-category-picker')), findsNothing);
      await t.tap(find.text(l.feedFollowing).first);
      await t.pumpAndSettle();
      expect(find.text(l.pageListFollowingEmptyTitle), findsOneWidget);
      for (final path in [mine, following]) {
        final calls = h.backend.calls('GET', path);
        expect(calls, isNotEmpty);
        expect(
          calls.every((r) => !r.url.queryParameters.containsKey('category')),
          true,
        );
      }
    },
  );

  testWidgets(
    'owner retirement while picker open prevents apply and restores default',
    (t) async {
      final h = await fixture.harness();
      await open(t, h);
      await picker(t, category);
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-owner'},
      );
      await h.services.session.adoptSession(
        const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
      );
      await t.pumpAndSettle();
      expect(find.byKey(const Key('page-category-apply')), findsNothing);
      expect(find.byKey(const Key('page-category-input')), findsNothing);
      final l = await english();
      await t.tap(find.text(l.actionCancel));
      await t.pumpAndSettle();
      expect(
        h.backend
            .calls('GET', browse)
            .every((r) => !r.url.queryParameters.containsKey('category')),
        true,
      );
      expect(find.byKey(const Key('page-browse-search')), findsOneWidget);
    },
  );

  testWidgets(
    'small Arabic explicit picker validates length and remains reachable',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final h = await fixture.harness();
      h.backend.on('GET', browse, (_) => fixture.page());
      const ar = Locale('ar');
      await open(t, h, locale: ar);
      final l = await L10n.delegate.load(ar);
      await picker(t, '😀' * 25);
      expect(find.text(l.pageListCategoryTooLong), findsOneWidget);
      expect(
        t
            .widget<FilledButton>(find.byKey(const Key('page-category-apply')))
            .onPressed,
        isNull,
      );
      await t.enterText(find.byKey(const Key('page-category-input')), 'تقنية');
      await t.pumpAndSettle();
      expect(
        Directionality.of(
          t.element(find.byKey(const Key('page-category-input'))),
        ),
        TextDirection.rtl,
      );
      await apply(t);
      expect(find.text(l.pageListCategoryEmptyTitle), findsOneWidget);
      expect(
        h.backend.calls('GET', browse).last.url.queryParameters['category'],
        'تقنية',
      );
      expect(t.takeException(), isNull);
    },
  );
}
