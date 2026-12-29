import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/communities_screen.dart';
import 'package:nexora_mobile/src/core/token_store.dart';

import 'community_shell_report_receipt_test.dart'
    show id, otherId, shell, switchOwner;
import 'support/harness.dart';

const browse = '/api/v1/communities',
    search = '$browse/search',
    mine = '$browse/mine';
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Map<String, Object?> publicRow({
  String target = id,
  String name = 'Synthetic discover',
}) => shell(target: target, name: name);
Map<String, Object?> privateRow({String name = 'Synthetic joined'}) =>
    shell(target: otherId, name: name, visibility: 'PRIVATE', role: 'MEMBER');
Future<TestHarness> harness() async {
  final h = TestHarness();
  h.backend
    ..on('GET', browse, (_) => page(items: [publicRow()]))
    ..on('GET', search, (_) => <Object>[])
    ..on('GET', mine, (_) => page(items: [privateRow()]))
    ..on('GET', '$browse/invites/count', (_) => {'pending': 0});
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunitiesScreen());
  await t.pumpAndSettle();
}

void main() {
  test(
    'discover signed page, search bare bounded array, mine current own membership and no hidden count',
    () async {
      final h = await harness();
      h.backend.on('GET', browse, (_) => page(next: 'opaque'));
      final discovery = await h.services.communities.browseExact(
        'u-me',
        mine: false,
      );
      expect(discovery.items, isEmpty);
      expect(discovery.nextCursor, 'opaque');
      h.backend.on('GET', search, (r) {
        expect(r.url.queryParameters['q'], 'synthetic');
        expect(r.url.queryParameters.containsKey('cursor'), isFalse);
        return [publicRow()];
      });
      final found = await h.services.communities.browseSearchExact(
        'u-me',
        'synthetic',
      );
      expect(found.items.single.id, id);
      expect(found.nextCursor, isNull);
      h.backend.on('GET', search, (_) => page(items: [publicRow()]));
      await expectLater(
        h.services.communities.browseSearchExact('u-me', 'synthetic'),
        throwsFormatException,
      );
      final joined = await h.services.communities.browseExact(
        'u-me',
        mine: true,
      );
      expect(joined.items.single.visibility, 'PRIVATE');
      expect(joined.nextCursor, isNull);
      h.backend.on('GET', mine, (_) => page(items: [publicRow()]));
      await expectLater(
        h.services.communities.browseExact('u-me', mine: true),
        throwsFormatException,
      );
      h.backend.on('GET', browse, (_) => page(items: [privateRow()]));
      await expectLater(
        h.services.communities.browseExact('u-me', mine: false),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        browse,
        (_) => page(
          items: [
            {...publicRow(), 'quarantined': true},
          ],
        ),
      );
      await expectLater(
        h.services.communities.browseExact('u-me', mine: false),
        throwsFormatException,
      );
    },
  );
  testWidgets(
    'discovery empty with raw continuation loads next, no invented empty',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        browse,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque')
            : page(items: [publicRow()]),
      );
      await open(t, h);
      final l = await english();
      expect(find.text(l.communityListEmptyTitle), findsNothing);
      await t.tap(find.text(l.communityListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(
        h.backend.calls('GET', browse).last.url.queryParameters['cursor'],
        'opaque',
      );
      expect(find.text(l.communityListLoadMore), findsNothing);
    },
  );
  testWidgets(
    'Discover category filters exact pages and clears to unfiltered first page',
    (t) async {
      final h = await harness();
      const category = 'Science & art';
      h.backend.on('GET', browse, (r) {
        final q = r.url.queryParameters;
        if (q['category'] == null) {
          expect(q['cursor'], isNull);
          return page(
            items: [
              {...publicRow(), 'category': category},
            ],
          );
        }
        expect(q['category'], category);
        if (q['cursor'] == null) return page(next: 'category+opaque/cursor');
        expect(q['cursor'], 'category+opaque/cursor');
        return page(
          items: [
            {...publicRow(name: 'Filtered result'), 'category': category},
          ],
        );
      });
      await open(t, h);
      final l = await english();
      expect(
        find.widgetWithText(
          ActionChip,
          l.communityListCategoryFilter(category),
        ),
        findsOneWidget,
      );
      await t.tap(
        find.widgetWithText(
          ActionChip,
          l.communityListCategoryFilter(category),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsNothing);
      expect(
        find.text(l.communityListCategoryFilter(category)),
        findsOneWidget,
      );
      expect(find.text(l.communityListNoMatchesTitle), findsNothing);
      await t.tap(find.text(l.communityListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Filtered result'), findsOneWidget);
      await t.tap(find.text(l.searchFilterClear));
      await t.pumpAndSettle();
      expect(find.text('Filtered result'), findsNothing);
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(h.backend.calls('GET', browse).last.url.queryParameters, {
        'limit': '30',
      });
    },
  );

  testWidgets(
    'category filtered empty is explicit and search and Mine are distinct',
    (t) async {
      final h = await harness();
      const category = 'Science';
      h.backend.on(
        'GET',
        browse,
        (r) => r.url.queryParameters['category'] == null
            ? page(
                items: [
                  {...publicRow(), 'category': category},
                ],
              )
            : page(),
      );
      h.backend.on('GET', mine, (r) {
        expect(r.url.queryParameters.containsKey('category'), isFalse);
        return page(items: [privateRow()]);
      });
      h.backend.on('GET', search, (r) {
        expect(r.url.queryParameters, {'q': 'science', 'limit': '30'});
        return [publicRow(name: 'Search result')];
      });
      await open(t, h);
      final l = await english();
      await t.tap(
        find.widgetWithText(
          ActionChip,
          l.communityListCategoryFilter(category),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(l.communityListCategoryEmpty), findsOneWidget);
      await t.tap(find.widgetWithText(Tab, l.communitiesMine));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(find.text(l.searchFilterClear), findsNothing);
      await t.tap(find.widgetWithText(Tab, l.communitiesDiscover));
      await t.pumpAndSettle();
      expect(find.text(l.communityListCategoryEmpty), findsOneWidget);
      await t.enterText(find.byType(TextField), 'science');
      await t.pump(const Duration(milliseconds: 350));
      await t.pumpAndSettle();
      expect(find.text('Search result'), findsOneWidget);
      expect(find.text(l.searchFilterClear), findsNothing);
    },
  );

  test('category reply cannot silently include a different category', () async {
    final h = await harness();
    h.backend.on(
      'GET',
      browse,
      (_) => page(
        items: [
          {...publicRow(), 'category': 'Other'},
        ],
      ),
    );
    await expectLater(
      h.services.communities.browseExact(
        'u-me',
        mine: false,
        category: 'Science',
      ),
      throwsFormatException,
    );
  });

  testWidgets(
    'query immediately retires old rows; stale result cannot adopt newer query',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on(
        'GET',
        search,
        (r) => r.url.queryParameters['q'] == 'older'
            ? delayed.future
            : [publicRow(name: 'New query result')],
      );
      await open(t, h);
      expect(find.text('Synthetic discover'), findsOneWidget);
      final input = find.byType(TextField);
      await t.enterText(input, 'older');
      await t.pump();
      expect(find.text('Synthetic discover'), findsNothing);
      expect(h.backend.calls('GET', search), isEmpty);
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', search), hasLength(1));
      await t.enterText(input, 'newer');
      await t.pump(const Duration(milliseconds: 350));
      await t.pumpAndSettle();
      expect(find.text('New query result'), findsOneWidget);
      delayed.complete([publicRow(name: 'Retired old result')]);
      await t.pumpAndSettle();
      expect(find.text('Retired old result'), findsNothing);
      expect(find.text('New query result'), findsOneWidget);
    },
  );
  testWidgets('one-character query shows instruction without dispatch', (
    t,
  ) async {
    final h = await harness();
    await open(t, h);
    final l = await english();
    await t.enterText(find.byType(TextField), 'a');
    await t.pumpAndSettle();
    expect(find.text(l.communityListSearchMoreTitle), findsOneWidget);
    expect(h.backend.calls('GET', search), isEmpty);
    expect(find.text('Synthetic discover'), findsNothing);
  });
  testWidgets(
    'mine bounded current membership, old owner private projection retires immediately',
    (t) async {
      final h = await harness();
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.communitiesMine));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(find.text(l.communityListBoundedWindow), findsOneWidget);
      expect(find.text(l.communityListLoadMore), findsNothing);
      h.backend.on('GET', mine, (_) => page());
      await switchOwner(h);
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsNothing);
      await t.tap(find.widgetWithText(Tab, l.communitiesMine));
      await t.pumpAndSettle();
      expect(find.text(l.communityListMineEmptyTitle), findsOneWidget);
    },
  );
  testWidgets(
    'late old owner mine response cannot render in replacement session',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on('GET', mine, (_) => delayed.future);
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.communitiesMine));
      await t.pump();
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', mine), hasLength(1));
      h.backend.on('GET', mine, (_) => page());
      await switchOwner(h);
      delayed.complete(page(items: [privateRow(name: 'Old private result')]));
      await t.pumpAndSettle();
      expect(find.text('Old private result'), findsNothing);
    },
  );
  testWidgets(
    'definitive next-page denial retires visible old rows, not empty success',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        browse,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(items: [publicRow()], next: 'cursor')
            : http.Response('{}', 403),
      );
      await open(t, h);
      final l = await english();
      expect(find.text('Synthetic discover'), findsOneWidget);
      await t.tap(find.text(l.communityListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsNothing);
      expect(find.text(l.communityListEmptyTitle), findsNothing);
    },
  );
  testWidgets(
    'unvalidated/signed-out direct screen never sends own list reads',
    (t) async {
      final h = TestHarness(signedIn: false);
      await h.boot();
      await open(t, h);
      final l = await english();
      expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
      expect(h.backend.calls('GET', browse), isEmpty);
      expect(h.backend.calls('GET', mine), isEmpty);
    },
  );

  testWidgets(
    'same owner credential replacement retires pending old query without dispatch',
    (t) async {
      final h = await harness();
      await open(t, h);
      await t.enterText(find.byType(TextField), 'private old query');
      await t.pump();
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'fixture-new-access',
          refreshToken: 'fixture-new-refresh',
        ),
      );
      await h.services.session.refreshProfile();
      await t.pumpAndSettle();
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', search), isEmpty);
      expect(
        t.widget<TextField>(find.byType(TextField)).controller?.text,
        isEmpty,
      );
      expect(find.text('Synthetic discover'), findsOneWidget);
    },
  );
  testWidgets(
    'repeated continuation is unavailable not a terminal page; current rows retained',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        browse,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(items: [publicRow()], next: 'cursor')
            : page(next: 'cursor'),
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.text(l.communityListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      expect(find.text(l.communityListEmptyTitle), findsNothing);
    },
  );

  testWidgets(
    'mine follows an actual supplied opaque continuation without guessing one',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        mine,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'own-cursor')
            : page(items: [privateRow()]),
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.communitiesMine));
      await t.pumpAndSettle();
      expect(find.text(l.communityListMineEmptyTitle), findsNothing);
      await t.tap(find.text(l.communityListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(
        h.backend.calls('GET', mine).last.url.queryParameters['cursor'],
        'own-cursor',
      );
      expect(find.text(l.communityListLoadMore), findsNothing);
    },
  );
}
