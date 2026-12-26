import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/feed_screen.dart';
import 'package:nexora_mobile/src/widgets/impression_tracker.dart';

import 'support/harness.dart';

const _feed = '/api/v1/feed';
const _impressions = '$_feed/impressions';
const _id = '00000000-0000-4000-8000-000000000001';
const _newId = '00000000-0000-4000-8000-000000000002';

Map<String, Object?> _post(String id, String body) => {
  'id': id,
  'authorId': 'synthetic-author',
  'authorDisplayName': 'Fixture author',
  'body': body,
  'audience': 'PUBLIC',
  'createdAt': '2026-12-12T09:07:06Z',
};

Map<String, Object?> _page(List<Object?> items, {String? cursor}) => {
  'kind': 'HOME',
  'items': items,
  'nextCursor': cursor,
  'followedSharePercent': 0,
  'rankingVersion': 3,
};

Map<String, Object?> _consent(bool grant) => {
  'settings': [
    {
      'key': 'privacy.data.analytics_telemetry',
      'kind': 'BOOLEAN',
      'value': '$grant',
      'defaultValue': 'true',
      'explicit': true,
    },
  ],
  'minor': false,
};

Future<TestHarness> _boot() async {
  final h = TestHarness();
  h.backend
    ..on('GET', '/api/v1/privacy/settings', (_) => _consent(true))
    ..on('GET', _feed, (_) => _page([_post(_id, 'Old feed fixture')]))
    ..on('POST', _impressions, (_) => http.Response('', 204));
  await h.boot();
  expect(h.services.analytics.mayCollectFeedTelemetry, isTrue);
  return h;
}

Future<void> _replace(TestHarness h) async {
  h.backend
    ..on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'second-synthetic-owner'},
    )
    ..on('GET', _feed, (_) => _page([_post(_newId, 'New feed fixture')]));
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'new-test-token',
      refreshToken: 'new-test-refresh',
    ),
  );
}

void main() {
  test(
    'exact feed requires valid rows, cursor and complete200; optional metadata never confirms absent values',
    () async {
      final h = await _boot();
      h.backend.on(
        'GET',
        _feed,
        (_) => {
          'items': [_post(_id, 'current')],
        },
      );
      final legacy = await h.services.feed.home();
      expect(legacy.metadataConfirmed, isFalse);
      expect(legacy.items.single.id, _id);
      for (final value in [
        _page([], cursor: 'not-a-timestamp'),
        {'kind': 'DISCOVER', 'items': []},
        {
          'items': [null],
        },
        {'kind': 'HOME'},
        http.Response(
          '{"items":[]}',
          206,
          headers: {'content-type': 'application/json'},
        ),
        http.Response(
          '{"items":[]}',
          200,
          headers: {
            'content-type': 'application/json',
            'content-range': 'items 0-0/10',
          },
        ),
      ]) {
        h.backend.on('GET', _feed, (_) => value);
        await expectLater(h.services.feed.home(), throwsA(anything));
      }
      h.backend.on(
        'GET',
        _feed,
        (_) => _page([], cursor: '2026-12-12T09:07:06Z'),
      );
      await expectLater(
        h.services.feed.home(before: DateTime.utc(2026, 12, 12, 9, 7, 6)),
        throwsA(anything),
      );
    },
  );

  testWidgets(
    'fetched rows alone do not report; actual current dwell qualifies then exact204',
    (tester) async {
      final h = await _boot();
      var clock = Duration.zero;
      await pumpScreen(tester, h, FeedScreen(impressionNow: () => clock));
      await tester.pumpAndSettle();
      expect(find.text('Old feed fixture'), findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
      expect(h.backend.calls('POST', _impressions), isEmpty);
      clock += const Duration(seconds: 2);
      final batcher = tester
          .widget<ViewportImpression>(find.byType(ViewportImpression).first)
          .batcher;
      batcher.pause();
      await tester.pump(const Duration(seconds: 2));
      expect(h.backend.calls('POST', _impressions), hasLength(1));
      expect(jsonDecode(h.backend.calls('POST', _impressions).single.body), {
        'postIds': [_id],
      });
      expect(
        h.services.analytics.queued.where(
          (e) => e['name'] == 'post_impression',
        ),
        hasLength(1),
      );
    },
  );

  testWidgets(
    'late previous owner viewport marker and rows cannot enter replacement session',
    (tester) async {
      final h = await _boot();
      var clock = Duration.zero;
      await pumpScreen(tester, h, FeedScreen(impressionNow: () => clock));
      await tester.pumpAndSettle();
      clock += const Duration(seconds: 2);
      final batcher = tester
          .widget<ViewportImpression>(find.byType(ViewportImpression).first)
          .batcher;
      batcher.pause();
      await _replace(h);
      await tester.pumpAndSettle();
      await tester.pump(const Duration(seconds: 3));
      expect(find.text('Old feed fixture'), findsNothing);
      expect(find.text('New feed fixture'), findsOneWidget);
      expect(h.backend.calls('POST', _impressions), isEmpty);
      batcher.flush();
      expect(
        h.services.analytics.queued.where(
          (e) => e['name'] == 'feed_impression',
        ),
        isEmpty,
      );
    },
  );

  testWidgets(
    'late previous owner exact feed read cannot paint replacement feed',
    (tester) async {
      final h = await _boot();
      final late = Completer<Object?>();
      h.backend.on('GET', _feed, (_) => late.future);
      await pumpScreen(tester, h, const FeedScreen());
      await tester.pump();
      await _replace(h);
      await tester.pumpAndSettle();
      late.complete(_page([_post(_id, 'Old feed fixture')]));
      await tester.pumpAndSettle();
      expect(find.text('Old feed fixture'), findsNothing);
      expect(find.text('New feed fixture'), findsOneWidget);
      expect(h.backend.calls('POST', _impressions), isEmpty);
    },
  );

  testWidgets(
    'consent changes discard prior dwell and scheduled operational markers',
    (tester) async {
      final h = await _boot();
      var clock = Duration.zero;
      await pumpScreen(tester, h, FeedScreen(impressionNow: () => clock));
      await tester.pumpAndSettle();
      clock += const Duration(seconds: 2);
      final batcher = tester
          .widget<ViewportImpression>(find.byType(ViewportImpression).first)
          .batcher;
      h.backend.on('GET', '/api/v1/privacy/settings', (_) => _consent(false));
      await h.services.analytics.refreshConsent();
      batcher.pause();
      h.backend.on('GET', '/api/v1/privacy/settings', (_) => _consent(true));
      await h.services.analytics.refreshConsent();
      batcher.resume();
      batcher.pause();
      await tester.pump(const Duration(seconds: 3));
      expect(h.backend.calls('POST', _impressions), isEmpty);
      expect(
        h.services.analytics.queued.where(
          (e) => e['name'] == 'post_impression',
        ),
        isEmpty,
      );
      batcher.resume();
      clock += const Duration(seconds: 2);
      batcher.pause();
      h.backend.on('GET', '/api/v1/privacy/settings', (_) => _consent(false));
      await h.services.analytics.refreshConsent();
      await tester.pump(const Duration(seconds: 3));
      expect(h.backend.calls('POST', _impressions), isEmpty);
    },
  );

  testWidgets(
    'empty feed window has explicit continuation and no caught-up claim',
    (tester) async {
      final h = await _boot();
      h.backend.on(
        'GET',
        _feed,
        (r) => r.url.queryParameters['before'] == null
            ? _page([], cursor: '2026-12-12T09:07:06Z')
            : _page([_post(_newId, 'Continuation fixture')]),
      );
      await pumpScreen(tester, h, const FeedScreen());
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.feedCaughtUp), findsNothing);
      await tester.tap(find.text(words.ownListLoadMore));
      await tester.pumpAndSettle();
      expect(find.text('Continuation fixture'), findsOneWidget);
      expect(
        h.backend.calls('GET', _feed).last.url.queryParameters['before'],
        '2026-12-12T09:07:06.000Z',
      );
    },
  );
  testWidgets(
    'a later inconsistent ranker version cannot relabel earlier rows',
    (tester) async {
      final h = await _boot();
      h.backend.on(
        'GET',
        _feed,
        (r) => r.url.queryParameters['before'] == null
            ? _page([
                _post(_id, 'Old feed fixture'),
              ], cursor: '2026-12-12T09:07:06Z')
            : {
                ..._page([_post(_newId, 'Continuation fixture')]),
                'rankingVersion': 4,
              },
      );
      var clock = Duration.zero;
      await pumpScreen(tester, h, FeedScreen(impressionNow: () => clock));
      await tester.pumpAndSettle();
      final batcher = tester
          .widget<ViewportImpression>(find.byType(ViewportImpression).first)
          .batcher;
      clock += const Duration(seconds: 2);
      final words = await english();
      await tester.ensureVisible(find.text(words.ownListLoadMore));
      await tester.tap(find.text(words.ownListLoadMore));
      await tester.pumpAndSettle();
      expect(find.text('Continuation fixture'), findsOneWidget);
      expect(batcher.eligible, isFalse);
      expect(find.byType(ViewportImpression), findsNothing);
    },
  );
}
