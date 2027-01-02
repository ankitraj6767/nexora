import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/feed_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/feed.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/widgets/paged_list.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'ranked_home_window_test.dart'
    show error, post, one, two, legacy, config, ranked, capability;
import 'support/harness.dart';

const following = '/api/v1/feed/following';
const friends = '/api/v1/feed/friends';
const followingPage = '$following/page';
const friendsPage = '$friends/page';
const communities = '/api/v1/feed/communities';
const communitiesPage = '$communities/page';
const discover = '/api/v1/feed/discover';
const tokenA = 'opaque+/%?=old.synthetic';
const tokenB = 'second_token.Ω+raw';
const tokenC = 'third_opaque_cursor';
const three = '00000000-0000-4000-8000-000000000003';

Map<String, Object?> page({
  required String kind,
  List<Object?> rows = const [],
  String? cursor,
  int version = 0,
  int? followed,
}) => {
  'kind': kind,
  'items': rows,
  'nextCursor': cursor,
  'followedSharePercent': followed ?? (kind == 'COMMUNITIES' ? 0 : 100),
  'rankingVersion': version,
};

Future<TestHarness> fixture() async {
  final h = TestHarness();
  h.backend
    ..on('GET', config, (_) => capability(false))
    ..on(
      'GET',
      legacy,
      (_) => page(kind: 'HOME', rows: [post(one, 'Legacy Home')], version: 3),
    )
    ..on('GET', followingPage, (_) => page(kind: 'FOLLOWING'))
    ..on('GET', friendsPage, (_) => page(kind: 'FRIENDS'))
    ..on('GET', communitiesPage, (_) => page(kind: 'COMMUNITIES'))
    ..on('GET', discover, (_) => page(kind: 'DISCOVER'));
  await h.boot();
  return h;
}

Future<void> open(
  WidgetTester t,
  TestHarness h, {
  bool registered = false,
  Locale locale = const Locale('en'),
}) async {
  if (registered) {
    final router = buildRouter(h.services);
    addTearDown(router.dispose);
    router.go('/feed');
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
    await pumpScreen(t, h, const FeedScreen(), locale: locale);
  }
  await t.pumpAndSettle();
  expect(find.byType(FeedScreen), findsOneWidget);
}

Future<void> tab(WidgetTester t, String label) async {
  final finder = find.descendant(
    of: find.byType(TabBar),
    matching: find.text(label),
  );
  await t.ensureVisible(finder);
  await t.tap(finder);
  await t.pumpAndSettle();
}

Future<void> more(WidgetTester t, String label) async {
  final button = find.text(label);
  await t.ensureVisible(button);
  await t.tap(button);
  await t.pumpAndSettle();
}

void main() {
  for (final kind in ChronologicalFeedKind.values) {
    final route = '/api/v1/feed/${kind.name}/page';
    test(
      'exact native ${kind.name} signed raw cursor, tag and no legacy fallback',
      () async {
        final h = await fixture();
        h.backend.on('GET', route, (r) {
          expect(r.url.queryParameters, {'limit': '20'});
          return page(kind: kind.name.toUpperCase(), cursor: tokenA);
        });
        final first = await h.services.feed.chronologicalWindow(kind);
        expect(first.cursor?.kind, kind);
        expect(first.cursor?.token, tokenA);
        expect(first.page.items, isEmpty);
        expect(first.page.rankingVersion, 0);
        expect(first.page.metadataConfirmed, true);
        h.backend.on('GET', route, (r) {
          expect(r.url.queryParameters, {'limit': '20', 'cursor': tokenA});
          return page(
            kind: kind.name.toUpperCase(),
            rows: [post(two, 'Later')],
          );
        });
        final later = await h.services.feed.chronologicalWindow(
          kind,
          cursor: first.cursor,
        );
        expect(later.page.items.single.id, two);
        expect(later.cursor, isNull);
        final otherKind = kind == ChronologicalFeedKind.following
            ? ChronologicalFeedKind.friends
            : ChronologicalFeedKind.following;
        final before = h.backend.calls('GET', route).length;
        await expectLater(
          h.services.feed.chronologicalWindow(
            kind,
            cursor: ChronologicalFeedCursor(otherKind, tokenA),
          ),
          throwsFormatException,
        );
        expect(h.backend.calls('GET', route), hasLength(before));
        expect(h.backend.calls('GET', '/api/v1/feed/${kind.name}'), isEmpty);
      },
    );
  }

  test(
    'exact malformed chronological receipts are unavailable, not empty or legacy',
    () async {
      final h = await fixture();
      const kind = ChronologicalFeedKind.following;
      final valid = page(kind: 'FOLLOWING');
      for (final invalid in <Object>[
        {...valid}..remove('nextCursor'),
        page(kind: 'FRIENDS'),
        page(kind: 'FOLLOWING', cursor: ' '),
        page(kind: 'FOLLOWING', version: 1),
        page(kind: 'FOLLOWING', followed: 101),
        page(
          kind: 'FOLLOWING',
          rows: [post(one, 'Duplicate 1'), post(one, 'Duplicate 2')],
        ),
        {...valid, 'nextCursor': 0},
        {...valid, 'followedSharePercent': null},
        {
          ...valid,
          'items': [null],
        },
        page(kind: 'FOLLOWING', cursor: tokenA),
      ]) {
        h.backend.on('GET', followingPage, (_) => invalid);
        await expectLater(
          h.services.feed.chronologicalWindow(
            kind,
            cursor: const ChronologicalFeedCursor(kind, tokenA),
          ),
          throwsFormatException,
        );
      }
      h.backend.on(
        'GET',
        followingPage,
        (_) => page(kind: 'FOLLOWING', rows: [post(one, 'A'), post(two, 'B')]),
      );
      await expectLater(
        h.services.feed.chronologicalWindow(kind, limit: 1),
        throwsFormatException,
      );
      expect(h.backend.calls('GET', following), isEmpty);
    },
  );

  test(
    'old server missing route and transient statuses never silently read legacy',
    () async {
      final h = await fixture();
      for (final (status, code) in [
        (404, 'NOT_FOUND'),
        (503, 'DEPENDENCY_UNAVAILABLE'),
        (429, 'RATE_LIMITED'),
      ]) {
        h.backend.on('GET', followingPage, (_) => error(status, code));
        await expectLater(
          h.services.feed.chronologicalWindow(ChronologicalFeedKind.following),
          throwsA(
            isA<ApiException>().having((e) => e.status, 'status', status),
          ),
        );
      }
      expect(h.backend.calls('GET', followingPage), hasLength(3));
      expect(h.backend.calls('GET', following), isEmpty);
      // Legacy methods remain available to known old callers, unchanged.
      h.backend.on('GET', following, (r) {
        expect(r.url.queryParameters['before'], '2026-12-12T09:07:06.000Z');
        return page(kind: 'FOLLOWING');
      });
      final old = await h.services.feed.following(
        before: DateTime.utc(2026, 12, 12, 9, 7, 6),
      );
      expect(old.nextCursor, isNull);
    },
  );

  testWidgets(
    'registered feed tabs use separate following/friends/communities raw cursors and legacy Discover',
    (t) async {
      final h = await fixture();
      h.backend
        ..on('GET', followingPage, (r) {
          if (r.url.queryParameters['cursor'] == null) {
            return page(kind: 'FOLLOWING', cursor: tokenA);
          }
          expect(r.url.queryParameters, {'limit': '20', 'cursor': tokenA});
          return page(kind: 'FOLLOWING', rows: [post(two, 'Following result')]);
        })
        ..on('GET', friendsPage, (r) {
          if (r.url.queryParameters['cursor'] == null) {
            return page(kind: 'FRIENDS', cursor: tokenB);
          }
          expect(r.url.queryParameters, {'limit': '20', 'cursor': tokenB});
          return page(kind: 'FRIENDS', rows: [post(three, 'Friends result')]);
        })
        ..on('GET', communitiesPage, (r) {
          if (r.url.queryParameters['cursor'] == null) {
            return page(kind: 'COMMUNITIES', cursor: tokenC);
          }
          expect(r.url.queryParameters, {'limit': '20', 'cursor': tokenC});
          return page(
            kind: 'COMMUNITIES',
            rows: [post(two, 'Community result')],
          );
        });
      await open(t, h, registered: true);
      final l = await english();
      expect(find.text('Legacy Home'), findsOneWidget);
      await tab(t, l.feedFollowing);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      await more(t, l.ownListLoadMore);
      expect(find.text('Following result'), findsOneWidget);
      expect(find.text(l.feedCaughtUp), findsOneWidget);
      await tab(t, l.feedFriends);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      await more(t, l.ownListLoadMore);
      expect(find.text('Friends result'), findsOneWidget);
      expect(find.text('Following result'), findsNothing);
      await tab(t, l.feedCommunities);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      await more(t, l.ownListLoadMore);
      expect(find.text('Community result'), findsOneWidget);
      expect(find.text('Friends result'), findsNothing);
      expect(h.backend.calls('GET', communities), isEmpty);
      await tab(t, l.feedDiscoverTab);
      expect(h.backend.calls('GET', discover), isNotEmpty);
      expect(h.backend.calls('GET', following), isEmpty);
      expect(h.backend.calls('GET', friends), isEmpty);
      expect(h.backend.calls('GET', ranked), isEmpty);
    },
  );

  testWidgets(
    'exact invalid cursor restart and transient same-token retry, no fallback',
    (t) async {
      final h = await fixture();
      int attempts = 0;
      h.backend.on('GET', followingPage, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return attempts < 3
              ? page(kind: 'FOLLOWING', cursor: tokenA)
              : page(kind: 'FOLLOWING', rows: [post(two, 'Fresh following')]);
        }
        expect(r.url.queryParameters['cursor'], tokenA);
        return switch (++attempts) {
          1 => error(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => error(429, 'RATE_LIMITED'),
          _ => error(400, 'INVALID_CURSOR'),
        };
      });
      await open(t, h);
      final l = await english();
      await tab(t, l.feedFollowing);
      await more(t, l.ownListLoadMore);
      await more(t, l.stateLoadMoreFailed);
      await more(t, l.stateLoadMoreFailed);
      expect(find.text(l.feedHomeReloadWindow), findsOneWidget);
      expect(find.text(l.feedCaughtUp), findsNothing);
      await more(t, l.feedHomeReloadWindow);
      expect(find.text('Fresh following'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', followingPage)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, tokenA, tokenA, tokenA, null],
      );
      expect(h.backend.calls('GET', following), isEmpty);
    },
  );

  testWidgets(
    'duplicate and cyclic chronological pages cannot append or move cursor',
    (t) async {
      final h = await fixture();
      int attempts = 0;
      h.backend.on('GET', friendsPage, (r) {
        return switch (r.url.queryParameters['cursor']) {
          null => page(
            kind: 'FRIENDS',
            rows: [post(one, 'First friend')],
            cursor: tokenA,
          ),
          tokenA => page(
            kind: 'FRIENDS',
            rows: [post(two, 'Second friend')],
            cursor: tokenB,
          ),
          tokenB => switch (++attempts) {
            1 => page(
              kind: 'FRIENDS',
              rows: [post(one, 'Duplicate')],
              cursor: tokenC,
            ),
            2 => page(kind: 'FRIENDS', cursor: tokenA),
            _ => page(kind: 'FRIENDS', rows: [post(three, 'Third friend')]),
          },
          _ => throw StateError('Unexpected cursor'),
        };
      });
      await open(t, h);
      final l = await english();
      await tab(t, l.feedFriends);
      await more(t, l.ownListLoadMore);
      await more(t, l.ownListLoadMore);
      expect(find.text('Duplicate'), findsNothing);
      await more(t, l.stateLoadMoreFailed);
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      await more(t, l.stateLoadMoreFailed);
      expect(find.text('Third friend'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', friendsPage)
            .map((r) => r.url.queryParameters['cursor'])
            .toList(),
        [null, tokenA, tokenB, tokenB, tokenB],
      );
    },
  );

  testWidgets('refresh while old continuation held retires exact old chain', (
    t,
  ) async {
    final h = await fixture();
    final held = Completer<Object?>();
    var fresh = false;
    h.backend.on(
      'GET',
      followingPage,
      (r) => r.url.queryParameters['cursor'] == null
          ? fresh
                ? page(kind: 'FOLLOWING', rows: [post(two, 'New following')])
                : page(
                    kind: 'FOLLOWING',
                    rows: [post(one, 'Old following')],
                    cursor: tokenA,
                  )
          : held.future,
    );
    await open(t, h);
    final l = await english();
    await tab(t, l.feedFollowing);
    final footer = find.text(l.ownListLoadMore);
    final followingRefresh = find.ancestor(
      of: footer,
      matching: find.byType(RefreshIndicator),
    );
    expect(followingRefresh, findsOneWidget);
    final currentList = find.ancestor(
      of: footer,
      matching: find.byType(PagedListView<Post>),
    );
    expect(currentList, findsOneWidget);
    final list = t.state<PagedListViewState<Post>>(currentList);
    expect(list.items.map((row) => row.id), [one]);
    final refreshCurrentPane = t
        .widget<RefreshIndicator>(followingRefresh)
        .onRefresh;
    await t.ensureVisible(footer);
    await t.tap(footer);
    await t.pump();
    expect(h.backend.calls('GET', followingPage), hasLength(2));
    fresh = true;
    final refresh = refreshCurrentPane();
    await t.pump();
    await refresh;
    expect(h.backend.calls('GET', followingPage), hasLength(3));
    expect(h.backend.calls('GET', followingPage).last.url.queryParameters, {
      'limit': '20',
    });
    expect(list.items.map((row) => row.id), [two]);
    held.complete(
      page(kind: 'FOLLOWING', rows: [post(three, 'Late following')]),
    );
    await t.pumpAndSettle();
    expect(list.items.map((row) => row.id), [two]);
    expect(find.text('New following'), findsOneWidget);
    expect(find.text('Old following'), findsNothing);
    expect(find.text('Late following'), findsNothing);
  });

  testWidgets(
    'owner replacement during pending signed continuation retires old rows and token',
    (t) async {
      final h = await fixture();
      final held = Completer<Object?>();
      h.backend.on(
        'GET',
        friendsPage,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(
                kind: 'FRIENDS',
                rows: [post(one, 'Old owner friend')],
                cursor: tokenA,
              )
            : held.future,
      );
      await open(t, h);
      final l = await english();
      await tab(t, l.feedFriends);
      await t.ensureVisible(find.text(l.ownListLoadMore));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pump();
      h.backend
        ..on(
          'GET',
          '/api/v1/users/me',
          (_) => {...viewerProfile, 'userId': 'new-owner'},
        )
        ..on('GET', friendsPage, (r) {
          expect(r.url.queryParameters.containsKey('cursor'), isFalse);
          return page(kind: 'FRIENDS', rows: [post(two, 'New owner friend')]);
        });
      await h.services.session.adoptSession(
        const TokenPair(accessToken: 'new-access', refreshToken: 'new-refresh'),
      );
      held.complete(
        page(kind: 'FRIENDS', rows: [post(three, 'Late old friend')]),
      );
      await t.pumpAndSettle();
      expect(find.text('Old owner friend'), findsNothing);
      expect(find.text('Late old friend'), findsNothing);
      expect(find.text('New owner friend'), findsOneWidget);
    },
  );
  testWidgets(
    'missing additive route is visible unavailable and only retries same endpoint',
    (t) async {
      final h = await fixture();
      h.backend.on('GET', followingPage, (_) => error(404, 'NOT_FOUND'));
      await open(t, h);
      final l = await english();
      await tab(t, l.feedFollowing);
      expect(find.text(l.stateErrorTitle), findsOneWidget);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      expect(h.backend.calls('GET', following), isEmpty);
      h.backend.on('GET', followingPage, (r) {
        expect(r.url.queryParameters, {'limit': '20'});
        return page(kind: 'FOLLOWING', rows: [post(two, 'Restored following')]);
      });
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text('Restored following'), findsOneWidget);
      expect(h.backend.calls('GET', followingPage), hasLength(2));
      expect(h.backend.calls('GET', following), isEmpty);
    },
  );

  testWidgets(
    'Discover remains on timestamp before; legacy Communities method remains compatible',
    (t) async {
      final h = await fixture();
      const before = '2026-12-12T09:07:06.123456Z';
      h.backend.on('GET', discover, (r) {
        final q = r.url.queryParameters;
        expect(q.containsKey('cursor'), isFalse);
        if (q['before'] == null) return page(kind: 'DISCOVER', cursor: before);
        expect(q['before'], before);
        return page(
          kind: 'DISCOVER',
          rows: [post(two, 'DISCOVER legacy result')],
        );
      });
      await open(t, h);
      final l = await english();
      await tab(t, l.feedDiscoverTab);
      await more(t, l.ownListLoadMore);
      expect(find.text('DISCOVER legacy result'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', discover)
            .map((r) => r.url.queryParameters['before']),
        [null, before],
      );
      expect(h.backend.calls('GET', communities), isEmpty);
      h.backend.on('GET', communities, (r) {
        expect(r.url.queryParameters, {'limit': '20', 'before': before});
        return page(kind: 'COMMUNITIES');
      });
      final old = await h.services.feed.communities(
        before: DateTime.parse(before),
      );
      expect(old.kind, 'COMMUNITIES');
      expect(old.nextCursor, isNull);
    },
  );

  testWidgets('small Arabic signed empty continuation remains reachable', (
    t,
  ) async {
    t.view.physicalSize = const Size(320, 480);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final h = await fixture();
    h.backend.on(
      'GET',
      followingPage,
      (r) => r.url.queryParameters['cursor'] == null
          ? page(kind: 'FOLLOWING', cursor: tokenA)
          : page(kind: 'FOLLOWING', rows: [post(two, 'Arabic fixture')]),
    );
    const ar = Locale('ar');
    await open(t, h, locale: ar);
    final l = await L10n.delegate.load(ar);
    await tab(t, l.feedFollowing);
    await more(t, l.ownListLoadMore);
    expect(find.text('Arabic fixture'), findsOneWidget);
    expect(
      Directionality.of(t.element(find.text('Arabic fixture'))),
      TextDirection.rtl,
    );
    expect(t.takeException(), isNull);
  });

  test(
    'Community page requires exact zero share and rank, with no legacy fallback',
    () async {
      final h = await fixture();
      for (final invalid in [
        page(kind: 'COMMUNITIES', followed: 1),
        page(kind: 'COMMUNITIES', version: 1),
        page(kind: 'FRIENDS'),
        page(kind: 'COMMUNITIES')..remove('nextCursor'),
        page(kind: 'COMMUNITIES', cursor: ' '),
      ]) {
        h.backend.on('GET', communitiesPage, (_) => invalid);
        await expectLater(
          h.services.feed.chronologicalWindow(
            ChronologicalFeedKind.communities,
          ),
          throwsFormatException,
        );
      }
      expect(h.backend.calls('GET', communities), isEmpty);
      h.backend.on('GET', communitiesPage, (_) => page(kind: 'COMMUNITIES'));
      final result = await h.services.feed.chronologicalWindow(
        ChronologicalFeedKind.communities,
      );
      expect(result.page.metadataConfirmed, isTrue);
      expect(result.page.followedSharePercent, 0);
      expect(result.page.rankingVersion, 0);
      expect(result.cursor, isNull);
    },
  );

  testWidgets(
    'Community transient failures retry same exact token; stale cursor explicitly restarts only this tab',
    (t) async {
      final h = await fixture();
      var attempts = 0;
      h.backend.on('GET', communitiesPage, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return attempts < 3
              ? page(
                  kind: 'COMMUNITIES',
                  rows: [post(one, 'Original community')],
                  cursor: tokenA,
                )
              : page(kind: 'COMMUNITIES', rows: [post(two, 'Fresh community')]);
        }
        expect(r.url.queryParameters, {'limit': '20', 'cursor': tokenA});
        return switch (++attempts) {
          1 => error(503, 'DEPENDENCY_UNAVAILABLE'),
          2 => error(429, 'RATE_LIMITED'),
          _ => error(400, 'INVALID_CURSOR'),
        };
      });
      await open(t, h, registered: true);
      final l = await english();
      await tab(t, l.feedCommunities);
      await more(t, l.ownListLoadMore);
      expect(find.text('Original community'), findsOneWidget);
      await more(t, l.stateLoadMoreFailed);
      await more(t, l.stateLoadMoreFailed);
      expect(find.text(l.feedHomeReloadWindow), findsOneWidget);
      expect(find.text(l.feedCaughtUp), findsNothing);
      await more(t, l.feedHomeReloadWindow);
      expect(find.text('Fresh community'), findsOneWidget);
      expect(find.text('Original community'), findsNothing);
      expect(
        h.backend
            .calls('GET', communitiesPage)
            .map((r) => r.url.queryParameters['cursor']),
        [null, tokenA, tokenA, tokenA, null],
      );
      expect(h.backend.calls('GET', communities), isEmpty);
    },
  );

  testWidgets(
    'Community missing additive route is unavailable, not a legacy fallback',
    (t) async {
      final h = await fixture();
      h.backend.on('GET', communitiesPage, (_) => error(404, 'NOT_FOUND'));
      await open(t, h, registered: true);
      final l = await english();
      await tab(t, l.feedCommunities);
      expect(find.text(l.stateErrorTitle), findsOneWidget);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      h.backend.on('GET', communitiesPage, (r) {
        expect(r.url.queryParameters, {'limit': '20'});
        return page(
          kind: 'COMMUNITIES',
          rows: [post(two, 'Restored community')],
        );
      });
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text('Restored community'), findsOneWidget);
      expect(h.backend.calls('GET', communitiesPage), hasLength(2));
      expect(h.backend.calls('GET', communities), isEmpty);
    },
  );

  testWidgets(
    'Community owner replacement while signed continuation is held retires old rows and token',
    (t) async {
      final h = await fixture();
      final held = Completer<Object?>();
      var replacement = false;
      h.backend.on('GET', communitiesPage, (r) {
        if (r.url.queryParameters['cursor'] != null) return held.future;
        return replacement
            ? page(
                kind: 'COMMUNITIES',
                rows: [post(two, 'Current owner community')],
              )
            : page(
                kind: 'COMMUNITIES',
                rows: [post(one, 'Old owner community')],
                cursor: tokenA,
              );
      });
      await open(t, h);
      final l = await english();
      await tab(t, l.feedCommunities);
      final button = find.text(l.ownListLoadMore);
      await t.ensureVisible(button);
      await t.tap(button);
      await t.pump();
      expect(h.backend.calls('GET', communitiesPage), hasLength(2));
      replacement = true;
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-owner'},
      );
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-access',
          refreshToken: 'replacement-refresh',
        ),
      );
      held.complete(
        page(kind: 'COMMUNITIES', rows: [post(three, 'Late old community')]),
      );
      await t.pumpAndSettle();
      expect(find.text('Old owner community'), findsNothing);
      expect(find.text('Late old community'), findsNothing);
      expect(find.text('Current owner community'), findsOneWidget);
      expect(
        h.backend
            .calls('GET', communitiesPage)
            .map((r) => r.url.queryParameters['cursor']),
        [null, tokenA, null],
      );
      expect(h.backend.calls('GET', communities), isEmpty);
    },
  );
}
