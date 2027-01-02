import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/profile/creator_insights_screen.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/creator_insights.dart';
import 'package:nexora_mobile/src/services/creator_insights_service.dart';

import 'support/harness.dart';

const followerPath = '/api/v1/creators/me/followers/series';
const engagementPath = '/api/v1/creators/me/engagement/series';

String date(DateTime value) => value.toIso8601String().substring(0, 10);
Map<String, Object?> followers(int days, {int finalCount = 2}) {
  final start = DateTime.utc(2026, 12, 1);
  final points = <Map<String, Object?>>[];
  for (var i = 0; i < days; i++) {
    final gained = i == days - 2 ? 9 : 0;
    final lost = i == 0
        ? 10
        : i == days - 1
        ? 5
        : 0;
    points.add({
      'date': date(start.add(Duration(days: i))),
      'gained': gained,
      'lost': lost,
      'net': gained - lost,
      'total': i == days - 1
          ? finalCount
          : i == days - 2
          ? finalCount + 5
          : null,
    });
  }
  // The synthetic history becomes impossible before the gain spike:
  // newest total is 2, then 7, then -2 -> earlier totals withheld.
  return {
    'from': date(start),
    'to': date(start.add(Duration(days: days - 1))),
    'followers': finalCount,
    'days': points,
  };
}

Map<String, Object?> stableFollowers(int days, int count) {
  final start = DateTime.utc(2026, 12, 1);
  return {
    'from': date(start),
    'to': date(start.add(Duration(days: days - 1))),
    'followers': count,
    'days': [
      for (var i = 0; i < days; i++)
        {
          'date': date(start.add(Duration(days: i))),
          'gained': 0,
          'lost': 0,
          'net': 0,
          'total': count,
        },
    ],
  };
}

Map<String, Object?> engagement(
  int days, {
  int marker = 12,
  int covered = 500,
}) {
  final start = DateTime.utc(2026, 12, 1);
  final totals = {
    'reactions': marker,
    'comments': 4,
    'shares': 3,
    'impressions': 17,
  };
  return {
    'from': date(start),
    'to': date(start.add(Duration(days: days - 1))),
    'postsCovered': covered,
    'postsTruncated': covered == 500,
    'totals': totals,
    'days': [
      for (var i = 0; i < days; i++)
        {
          'date': date(start.add(Duration(days: i))),
          'reactions': i == days - 1 ? marker : 0,
          'comments': i == days - 1 ? 4 : 0,
          'shares': i == days - 1 ? 3 : 0,
          'impressions': i == days - 1 ? 17 : 0,
        },
    ],
  };
}

Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic insights error'},
}, status);

class Fixture {
  Fixture() {
    addTearDown(h.services.dispose);
    h.backend
      ..on(
        'GET',
        '/api/v1/posts/mine/page',
        (_) => {
          'items': <Object>[],
          'nextCursor': null,
          'totalCount': null,
          'empty': true,
        },
      )
      ..on(
        'GET',
        followerPath,
        (r) => followers(int.parse(r.url.queryParameters['days']!)),
      )
      ..on(
        'GET',
        engagementPath,
        (r) => engagement(int.parse(r.url.queryParameters['days']!)),
      );
  }
  final h = TestHarness();
  Future<void> profile(WidgetTester t) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    GoRouter.of(t.element(find.byType(HomeShell))).go('/me');
    await t.pumpAndSettle();
    expect(find.byType(ProfileScreen), findsOneWidget);
  }

  Future<void> open(WidgetTester t, {bool settle = true}) async {
    await profile(t);
    expect(h.backend.calls('GET', followerPath), isEmpty);
    expect(h.backend.calls('GET', engagementPath), isEmpty);
    final entry = find.byKey(const Key('profile-creator-insights'));
    if (entry.evaluate().isEmpty) {
      await t.drag(find.byType(NestedScrollView), const Offset(0, -230));
      await t.pumpAndSettle();
    }
    await t.ensureVisible(entry);
    await t.pumpAndSettle();
    expect(entry.hitTestable(), findsOneWidget);
    await t.tap(entry);
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    if (settle) await t.pumpAndSettle();
    expect(find.byType(CreatorInsightsScreen), findsOneWidget);
  }

  List<String?> periods(String path) => h.backend
      .calls('GET', path)
      .map((r) => r.url.queryParameters['days'])
      .toList();
}

Finder vertical() => find
    .descendant(
      of: find.byType(CreatorInsightsScreen),
      matching: find.byType(Scrollable),
    )
    .first;
Future<void> reveal(WidgetTester t, Finder f, {double delta = 200}) async {
  if (f.evaluate().isEmpty) {
    await t.scrollUntilVisible(f, delta, scrollable: vertical());
  }
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  expect(f.hitTestable(), findsOneWidget);
}

Future<void> tap(WidgetTester t, Finder f, {double delta = 200}) async {
  await reveal(t, f, delta: delta);
  await t.tap(f);
  await t.pumpAndSettle();
}

String metric(WidgetTester t, String key) =>
    t.widget<Text>(find.byKey(ValueKey(key))).data!;

void main() {
  testWidgets(
    'registered own profile has explicit insights entry without prefetch',
    (t) async {
      final f = Fixture();
      await f.open(t);
      expect(f.periods(followerPath), ['30']);
      expect(f.periods(engagementPath), ['30']);
      final l = await english();
      expect(find.text(l.creatorInsightsTitle), findsWidgets);
      expect(metric(t, 'creator-insights-follower-net'), '−6');
      expect(metric(t, 'creator-insights-follower-gained'), '9');
      expect(metric(t, 'creator-insights-follower-lost'), '15');
      final daily = find.descendant(
        of: find.byKey(const Key('creator-insights-follower-daily')),
        matching: find.widgetWithText(ListTile, l.pageInsightsDailyValues),
      );
      await tap(t, daily);
      expect(find.text(l.creatorInsightsHistoryUnknown), findsWidgets);
      await tap(t, daily, delta: -200);
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '12');
      await reveal(t, find.text(l.creatorInsightsCoverageBounded));
      expect(find.text(l.creatorInsightsPostsCovered(500)), findsOneWidget);
      expect(find.text(l.creatorInsightsCoverageBounded), findsOneWidget);
      expect(f.periods(followerPath), ['30']);
      expect(f.periods(engagementPath), ['30']);
      expect(
        f.h.backend.calls('GET', '/api/v1/creators/me/dashboard'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'other profile has no own insights entry and no background reads',
    (t) async {
      final f = Fixture();
      const other = '00000000-0000-4000-8000-000000000071';
      f.h.backend
        ..on(
          'GET',
          '/api/v1/users/fixture-other',
          (_) => {
            'userId': other,
            'handle': 'fixture_other',
            'displayName': 'Other fixture',
            'isSelf': false,
          },
        )
        ..on(
          'GET',
          '/api/v1/posts/by/$other/page',
          (_) => {
            'items': <Object>[],
            'nextCursor': null,
            'totalCount': null,
            'empty': true,
          },
        );
      await bootApp(t, f.h);
      await t.pumpAndSettle();
      GoRouter.of(t.element(find.byType(HomeShell))).go('/u/fixture-other');
      await t.pumpAndSettle();
      expect(find.byType(ProfileScreen), findsOneWidget);
      expect(find.byKey(const Key('profile-creator-insights')), findsNothing);
      expect(f.periods(followerPath), isEmpty);
      expect(f.periods(engagementPath), isEmpty);
    },
  );

  test(
    'native follower receipt validates exact dates, safe counts, signed net and nullable reconstructed history',
    () async {
      final f = Fixture();
      await f.h.boot();
      final api = CreatorInsightsService(f.h.services.api);
      final valid = followers(7);
      List<Map<String, Object?>> points() => (valid['days'] as List)
          .map((r) => Map<String, Object?>.from(r as Map))
          .toList();
      final invalid = <Object>[
        {...valid, 'to': '2026-02-30'},
        {...valid, 'days': points().skip(1).toList()},
        {...valid, 'followers': -1},
        {...valid, 'followers': 9007199254740992},
        {...valid, 'days': points()..[0]['date'] = '2026-12-02'},
        {...valid, 'days': points()..[0]['net'] = 0},
        {...valid, 'days': points()..[0]['gained'] = -1},
        {...valid, 'days': points()..[0]['total'] = 0},
        {...valid, 'days': points()..[6]['total'] = 3},
        http.Response(
          '{}',
          206,
          headers: {
            'content-type': 'application/json',
            'content-range': 'items 0-1/7',
          },
        ),
      ];
      for (final raw in invalid) {
        f.h.backend.on('GET', followerPath, (_) => raw);
        await expectLater(
          api.followers(CreatorInsightsPeriod.seven),
          raw is http.Response
              ? throwsA(isA<ApiException>())
              : throwsFormatException,
        );
      }
      f.h.backend.on('GET', followerPath, (_) => valid);
      final result = await api.followers(CreatorInsightsPeriod.seven);
      expect(result.net, -6);
      expect(result.gained, 9);
      expect(result.lost, 15);
      expect(result.days.first.total, isNull);
      expect(result.days.last.total, 2);
      expect(f.periods(followerPath), everyElement('7'));
    },
  );

  test(
    'native engagement receipt requires exact bounded coverage, actual totals, period and counts',
    () async {
      final f = Fixture();
      await f.h.boot();
      final api = CreatorInsightsService(f.h.services.api);
      final valid = engagement(7);
      List<Map<String, Object?>> points() => (valid['days'] as List)
          .map((r) => Map<String, Object?>.from(r as Map))
          .toList();
      final invalid = <Object>[
        {...valid, 'from': '2026-12-02'},
        {...valid, 'postsCovered': 501},
        {...valid, 'postsCovered': 500, 'postsTruncated': false},
        {...valid, 'postsCovered': 499, 'postsTruncated': true},
        {
          ...valid,
          'totals': {
            'reactions': 13,
            'comments': 4,
            'shares': 3,
            'impressions': 17,
          },
        },
        {
          ...valid,
          'totals': {
            'date': '2026-12-07',
            'reactions': 12,
            'comments': 4,
            'shares': 3,
            'impressions': 17,
          },
        },
        {...valid, 'days': points()..[0]['date'] = '2026-12-02'},
        {...valid, 'days': points()..[0]['shares'] = -1},
        {...valid, 'days': points().skip(1).toList()},
        http.Response(
          '{}',
          200,
          headers: {
            'content-type': 'application/json',
            'x-next-cursor': 'unexpected',
          },
        ),
      ];
      for (final raw in invalid) {
        f.h.backend.on('GET', engagementPath, (_) => raw);
        await expectLater(
          api.engagement(CreatorInsightsPeriod.seven),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', engagementPath, (_) => valid);
      final result = await api.engagement(CreatorInsightsPeriod.seven);
      expect(result.postsCovered, 500);
      expect(result.postsTruncated, isTrue);
      expect(result.totals.reactions, 12);
      expect(result.totals.impressions, 17);
      expect(f.periods(engagementPath), everyElement('7'));
    },
  );

  testWidgets(
    'period selection retires late previous window and has exact 7/30/90 UTC reads',
    (t) async {
      final f = Fixture();
      final old = Completer<Object?>();
      f.h.backend
        ..on(
          'GET',
          followerPath,
          (r) => stableFollowers(
            int.parse(r.url.queryParameters['days']!),
            int.parse(r.url.queryParameters['days']!),
          ),
        )
        ..on('GET', engagementPath, (r) {
          final days = int.parse(r.url.queryParameters['days']!);
          return days == 30
              ? old.future
              : engagement(days, marker: days, covered: 10);
        });
      await f.open(t, settle: false);
      for (var i = 0; i < 6; i++) {
        await t.pump(const Duration(milliseconds: 50));
      }
      expect(f.periods(followerPath), ['30']);
      expect(f.periods(engagementPath), ['30']);
      final seven = find.byKey(const Key('creator-insights-period-7'));
      expect(seven.hitTestable(), findsOneWidget);
      await t.tap(seven);
      await t.pumpAndSettle();
      expect(f.periods(followerPath), ['30', '7']);
      expect(f.periods(engagementPath), ['30', '7']);
      old.complete(engagement(30, marker: 999));
      await t.pumpAndSettle();
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '7');
      await tap(
        t,
        find.byKey(const Key('creator-insights-period-90')),
        delta: -200,
      );
      expect(f.periods(followerPath), ['30', '7', '90']);
      expect(f.periods(engagementPath), ['30', '7', '90']);
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '90');
    },
  );

  testWidgets(
    'denied follower panel and successful engagement remain independent; Retry is follower-only',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on(
        'GET',
        followerPath,
        (_) => ++reads == 1 ? error(403, 'FORBIDDEN') : followers(30),
      );
      await f.open(t);
      final l = await english();
      expect(find.text(l.creatorInsightsDeniedTitle), findsOneWidget);
      expect(
        find.byKey(const Key('creator-insights-follower-current')),
        findsNothing,
      );
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '12');
      await tap(
        t,
        find.byKey(const Key('creator-insights-followers-retry')),
        delta: -200,
      );
      expect(f.periods(followerPath), ['30', '30']);
      expect(f.periods(engagementPath), ['30']);
      expect(metric(t, 'creator-insights-follower-current'), '2');
    },
  );

  testWidgets(
    'malformed then transient engagement stays unavailable, never fabricates zero and exact Retry preserves follower panel',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend.on(
        'GET',
        engagementPath,
        (_) => switch (++reads) {
          1 => {'items': []},
          2 => error(503, 'DEPENDENCY_UNAVAILABLE'),
          _ => engagement(30, covered: 12),
        },
      );
      await f.open(t);
      final l = await english(),
          retry = find.byKey(const Key('creator-insights-engagement-retry'));
      await reveal(t, retry);
      expect(find.text(l.creatorInsightsUnavailable), findsOneWidget);
      expect(find.byKey(const Key('creator-insights-reactions')), findsNothing);
      await tap(t, retry);
      expect(find.byKey(const Key('creator-insights-reactions')), findsNothing);
      await tap(t, retry);
      expect(f.periods(engagementPath), ['30', '30', '30']);
      expect(f.periods(followerPath), ['30']);
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '12');
      expect(find.text(l.creatorInsightsCoverageBounded), findsNothing);
    },
  );

  testWidgets(
    'late previous-owner aggregate cannot paint after session replacement',
    (t) async {
      final f = Fixture();
      final oldFollowers = Completer<Object?>(),
          oldEngagement = Completer<Object?>();
      var replacement = false;
      f.h.backend
        ..on(
          'GET',
          followerPath,
          (_) => replacement ? stableFollowers(30, 42) : oldFollowers.future,
        )
        ..on(
          'GET',
          engagementPath,
          (_) => replacement
              ? engagement(30, marker: 43, covered: 10)
              : oldEngagement.future,
        );
      await f.open(t, settle: false);
      for (var i = 0; i < 6; i++) {
        await t.pump(const Duration(milliseconds: 50));
      }
      expect(f.periods(followerPath), ['30']);
      expect(f.periods(engagementPath), ['30']);
      replacement = true;
      f.h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-insights-owner'},
      );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-fixture',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      oldFollowers.complete(stableFollowers(30, 999));
      oldEngagement.complete(engagement(30, marker: 999));
      await t.pumpAndSettle();
      expect(f.periods(followerPath), ['30', '30']);
      expect(f.periods(engagementPath), ['30', '30']);
      expect(metric(t, 'creator-insights-follower-current'), '42');
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(metric(t, 'creator-insights-reactions'), '43');
      expect(find.text('999'), findsNothing);
    },
  );

  testWidgets(
    'Arabic 320x480 insights controls and counts remain reachable with RTL layout',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      await f.open(t);
      final context = t.element(find.byType(CreatorInsightsScreen));
      expect(Directionality.of(context), TextDirection.rtl);
      expect(find.text(L10n.of(context).creatorInsightsTitle), findsOneWidget);
      await tap(t, find.byKey(const Key('creator-insights-period-7')));
      expect(f.periods(followerPath), ['30', '7']);
      expect(f.periods(engagementPath), ['30', '7']);
      await reveal(t, find.byKey(const Key('creator-insights-reactions')));
      expect(
        find.byKey(const Key('creator-insights-reactions')),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'same-owner credential renewal retires old reads without losing selected period',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var replacement = false;
      f.h.backend
        ..on('GET', followerPath, (r) {
          final days = int.parse(r.url.queryParameters['days']!);
          return days == 7 && !replacement
              ? held.future
              : stableFollowers(days, replacement ? 44 : 30);
        })
        ..on(
          'GET',
          engagementPath,
          (r) => engagement(
            int.parse(r.url.queryParameters['days']!),
            marker: replacement ? 45 : 30,
          ),
        );
      await f.open(t);
      final seven = find.byKey(const Key('creator-insights-period-7'));
      await t.tap(seven);
      await t.pump();
      expect(f.periods(followerPath), ['30', '7']);
      replacement = true;
      final generation = f.h.services.api.sessionGeneration;
      var unrelatedReads = 0;
      const unrelated = '/api/v1/notifications/unread-count';
      f.h.backend
        ..on(
          'GET',
          unrelated,
          (_) =>
              ++unrelatedReads == 1 ? error(401, 'UNAUTHORIZED') : {'count': 1},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'renewed-fixture',
            'refreshToken': 'renewed-refresh',
          },
        );
      // Ordinary credential renewal preserves the session generation. A fresh
      // token adoption would instead retire validation until the new owner read.
      await f.h.services.api.get(unrelated);
      expect(f.h.services.api.sessionGeneration, generation);
      await t.pumpAndSettle();
      held.complete(stableFollowers(7, 999));
      await t.pumpAndSettle();
      expect(f.periods(followerPath), ['30', '7', '7']);
      expect(f.periods(engagementPath), ['30', '7', '7']);
      expect(t.widget<ChoiceChip>(seven).selected, isTrue);
      expect(metric(t, 'creator-insights-follower-current'), '44');
      expect(find.text('999'), findsNothing);
    },
  );
}
