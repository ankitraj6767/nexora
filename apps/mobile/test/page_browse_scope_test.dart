import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/pages/pages_screen.dart';
import 'package:nexora_mobile/src/core/token_store.dart';

import 'page_detail_owner_receipt_test.dart' as f;
import 'page_detail_owner_receipt_test.dart' show id, otherId, replace;
import 'support/harness.dart';

const browse = '/api/v1/pages',
    search = '$browse/search',
    mine = '$browse/mine',
    following = '$browse/following';
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Map<String, Object?> publicRow({
  String target = id,
  String name = 'Synthetic discover',
}) => {
  ...f.page(target: target, name: name, role: null),
  'ownerUserId': 'u-other',
};
Map<String, Object?> privateRow({String name = 'Synthetic joined'}) => f.page(
  target: otherId,
  name: name,
  state: 'DRAFT',
  followers: 0,
  cta: null,
  phone: null,
);
Future<TestHarness> harness() async {
  final h = TestHarness();
  h.backend
    ..on('GET', browse, (_) => page(items: [publicRow()]))
    ..on('GET', search, (_) => <Object>[])
    ..on('GET', mine, (_) => page(items: [privateRow()]))
    ..on('GET', following, (_) => page());
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const PagesScreen());
  await t.pumpAndSettle();
}

void main() {
  test(
    'discover signed page, search bare bounded array, mine current own membership and no hidden count',
    () async {
      final h = await harness();
      h.backend.on('GET', browse, (_) => page(next: 'opaque'));
      final discovery = await h.services.pages.browseExact(
        'u-me',
        kind: 'discover',
      );
      expect(discovery.items, isEmpty);
      expect(discovery.nextCursor, 'opaque');
      h.backend.on('GET', search, (r) {
        expect(r.url.queryParameters['q'], 'synthetic');
        expect(r.url.queryParameters.containsKey('cursor'), isFalse);
        return [publicRow()];
      });
      final found = await h.services.pages.browseExact(
        'u-me',
        kind: 'search',
        query: 'synthetic',
      );
      expect(found.items.single.id, id);
      expect(found.nextCursor, isNull);
      h.backend.on('GET', search, (_) => page(items: [publicRow()]));
      await expectLater(
        h.services.pages.browseExact(
          'u-me',
          kind: 'search',
          query: 'synthetic',
        ),
        throwsFormatException,
      );
      final joined = await h.services.pages.browseExact('u-me', kind: 'mine');
      expect(joined.items.single.state, 'DRAFT');
      expect(joined.nextCursor, isNull);
      h.backend.on('GET', mine, (_) => page(items: [publicRow()]));
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'mine'),
        throwsFormatException,
      );
      h.backend.on('GET', browse, (_) => page(items: [privateRow()]));
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'discover'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        browse,
        (_) => page(
          items: [
            {...publicRow(), 'viewerRole': 'OWNER'},
          ],
        ),
      );
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'discover'),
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
      expect(find.text(l.pageListEmptyTitle), findsNothing);
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(
        h.backend.calls('GET', browse).last.url.queryParameters['cursor'],
        'opaque',
      );
      expect(find.text(l.pageListLoadMore), findsNothing);
    },
  );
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
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(find.text(l.pageListBoundedWindow), findsOneWidget);
      expect(find.text(l.pageListLoadMore), findsNothing);
      h.backend.on('GET', mine, (_) => page());
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsNothing);
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text(l.pageListMineEmptyTitle), findsOneWidget);
    },
  );
  testWidgets(
    'late old owner mine response cannot render in replacement session',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on('GET', mine, (_) => delayed.future);
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pump();
      await t.pump(const Duration(milliseconds: 350));
      expect(h.backend.calls('GET', mine), hasLength(1));
      h.backend.on('GET', mine, (_) => page());
      await replace(h);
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
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsNothing);
      expect(find.text(l.pageListEmptyTitle), findsNothing);
    },
  );
  testWidgets(
    'unvalidated/signed-out direct screen never sends own list reads',
    (t) async {
      final h = TestHarness(signedIn: false);
      await h.boot();
      await open(t, h);
      final l = await english();
      expect(find.text(l.pageListUnavailableTitle), findsOneWidget);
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
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      expect(find.text(l.pageListEmptyTitle), findsNothing);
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
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text(l.pageListMineEmptyTitle), findsNothing);
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic joined'), findsOneWidget);
      expect(
        h.backend.calls('GET', mine).last.url.queryParameters['cursor'],
        'own-cursor',
      );
      expect(find.text(l.pageListLoadMore), findsNothing);
    },
  );
  test(
    'following requires exact current own edge and accepts role-visible unpublished pages',
    () async {
      final h = await harness();
      h.backend.on('GET', following, (_) => page(items: [publicRow()]));
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'following'),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        following,
        (_) => page(
          items: [
            {...publicRow(), 'viewerFollows': true},
            {...privateRow(), 'state': 'UNPUBLISHED', 'viewerFollows': true},
          ],
        ),
      );
      final result = await h.services.pages.browseExact(
        'u-me',
        kind: 'following',
      );
      expect(result.items.map((p) => p.id), [id, otherId]);
      expect(result.items.last.isUnpublished, isTrue);
      expect(result.nextCursor, isNull);
      h.backend.on(
        'GET',
        following,
        (_) => {'items': [], 'nextCursor': null, 'totalCount': 9},
      );
      await expectLater(
        h.services.pages.browseExact('u-me', kind: 'following'),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'following current owned scope independent of discover and managed; role-visible unpublished label',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        following,
        (_) => page(
          items: [
            {
              ...privateRow(name: 'Followed unpublished page'),
              'state': 'UNPUBLISHED',
              'viewerFollows': true,
            },
          ],
        ),
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.feedFollowing));
      await t.pumpAndSettle();
      expect(find.text('Followed unpublished page'), findsOneWidget);
      expect(find.text(l.pagesUnpublished), findsOneWidget);
      expect(find.text('Synthetic discover'), findsNothing);
      expect(find.text('Synthetic joined'), findsNothing);
      h.backend.on('GET', following, (_) => page());
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Followed unpublished page'), findsNothing);
      await t.tap(find.widgetWithText(Tab, l.feedFollowing));
      await t.pumpAndSettle();
      expect(find.text(l.pageListFollowingEmptyTitle), findsOneWidget);
    },
  );
  for (final tab in [mine, following]) {
    testWidgets(
      'current own $tab rejected signed cursor requires explicit first-page reload',
      (t) async {
        final h = await harness();
        var firstReads = 0;
        final row = tab == mine
            ? privateRow(name: 'Current reload row')
            : {...publicRow(name: 'Current reload row'), 'viewerFollows': true};
        h.backend.on('GET', tab, (r) {
          if (r.url.queryParameters['cursor'] == null) {
            return ++firstReads == 1
                ? page(next: 'retired+cursor/opaque=')
                : page(items: [row]);
          }
          expect(r.url.queryParameters['cursor'], 'retired+cursor/opaque=');
          return FakeBackend.json({
            'error': {'code': 'INVALID_CURSOR'},
          }, 400);
        });
        await open(t, h);
        final l = await english();
        await t.tap(
          find.widgetWithText(
            Tab,
            tab == mine ? l.eventListTabYours : l.feedFollowing,
          ),
        );
        await t.pumpAndSettle();
        await t.tap(find.text(l.pageListLoadMore));
        await t.pumpAndSettle();
        expect(find.text(l.pageListReloadPages), findsOneWidget);
        expect(find.text(l.pageListLoadMore), findsNothing);
        expect(find.text(l.pageListMineEmptyTitle), findsNothing);
        expect(find.text(l.pageListFollowingEmptyTitle), findsNothing);
        expect(
          h.backend
              .calls('GET', tab)
              .map((r) => r.url.queryParameters['cursor']),
          [null, 'retired+cursor/opaque='],
        );
        await t.pump(const Duration(seconds: 2));
        expect(h.backend.calls('GET', tab), hasLength(2));
        await t.tap(find.text(l.pageListReloadPages));
        await t.pumpAndSettle();
        expect(find.text('Current reload row'), findsOneWidget);
        expect(find.text(l.pageListReloadPages), findsNothing);
        expect(
          h.backend
              .calls('GET', tab)
              .map((r) => r.url.queryParameters['cursor']),
          [null, 'retired+cursor/opaque=', null],
        );
      },
    );
  }

  testWidgets(
    'following honors exact current order across short and empty continuation, no creation-time sort',
    (t) async {
      final h = await harness();
      h.backend.on(
        'GET',
        following,
        (r) => switch (r.url.queryParameters['cursor']) {
          null => page(
            items: [
              {
                ...privateRow(name: 'First current followed'),
                'viewerFollows': true,
              },
            ],
            next: 'first',
          ),
          'first' => page(next: 'second'),
          'second' => page(
            items: [
              {
                ...publicRow(name: 'Last current followed'),
                'viewerFollows': true,
              },
            ],
          ),
          _ => throw StateError('Unexpected cursor'),
        },
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.feedFollowing));
      await t.pumpAndSettle();
      expect(find.text('First current followed'), findsOneWidget);
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('First current followed'), findsOneWidget);
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Last current followed'), findsOneWidget);
      expect(
        t.getTopLeft(find.text('First current followed')).dy,
        lessThan(t.getTopLeft(find.text('Last current followed')).dy),
      );
      expect(find.text(l.pageListLoadMore), findsNothing);
      expect(
        h.backend
            .calls('GET', following)
            .map((r) => r.url.queryParameters['cursor']),
        [null, 'first', 'second'],
      );
    },
  );

  testWidgets(
    'other bad request does not discard an otherwise unconfirmed continuation',
    (t) async {
      final h = await harness();
      var calls = 0;
      h.backend.on('GET', browse, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page(next: 'current');
        }
        return ++calls == 1
            ? FakeBackend.json({
                'error': {'code': 'VALIDATION_FAILED'},
              }, 400)
            : page(items: [publicRow()]);
      });
      await open(t, h);
      final l = await english();
      await t.tap(find.text(l.pageListLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      expect(find.text(l.pageListReloadPages), findsNothing);
      await t.tap(find.text(l.stateLoadMoreFailed));
      await t.pumpAndSettle();
      expect(find.text('Synthetic discover'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', browse)
            .map((r) => r.url.queryParameters['cursor']),
        [null, 'current', 'current'],
      );
    },
  );

  testWidgets(
    'late invalid-cursor response cannot affect replacement owner list',
    (t) async {
      final h = await harness(), delayed = Completer<Object?>();
      h.backend.on(
        'GET',
        mine,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'old-cursor')
            : delayed.future,
      );
      await open(t, h);
      final l = await english();
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pumpAndSettle();
      await t.tap(find.text(l.pageListLoadMore));
      await t.pump();
      expect(h.backend.calls('GET', mine), hasLength(2));
      h.backend.on('GET', mine, (_) => page());
      await replace(h);
      delayed.complete(
        FakeBackend.json({
          'error': {'code': 'INVALID_CURSOR'},
        }, 400),
      );
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(Tab, l.eventListTabYours));
      await t.pumpAndSettle();
      expect(find.text(l.pageListMineEmptyTitle), findsOneWidget);
      expect(find.text(l.pageListReloadPages), findsNothing);
      expect(
        h.backend
            .calls('GET', mine)
            .map((r) => r.url.queryParameters['cursor']),
        [null, 'old-cursor', null],
      );
    },
  );
}
