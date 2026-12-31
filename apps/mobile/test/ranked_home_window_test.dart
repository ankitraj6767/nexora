import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/features/home/feed_screen.dart';
import 'package:nexora_mobile/src/models/feed.dart';

import 'support/harness.dart';

const legacy = '/api/v1/feed';
const ranked = '/api/v1/feed/home/page';
const config = '/api/v1/meta/config';
const firstToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopq';
const secondToken = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const one = '00000000-0000-4000-8000-000000000001';
const two = '00000000-0000-4000-8000-000000000002';

Map<String, Object?> capability(bool enabled) => {
  'capabilities': {'rankedHomeContinuation': enabled},
};

Map<String, Object?> post(String id, String body) => {
  'id': id,
  'authorId': 'synthetic-author',
  'authorDisplayName': 'Synthetic author',
  'body': body,
  'audience': 'PUBLIC',
  'createdAt': '2026-12-12T09:07:06Z',
};

Map<String, Object?> page({
  List<Object?> rows = const [],
  String? cursor,
  String state = 'EXHAUSTED',
  int version = 3,
}) => {
  'kind': 'HOME',
  'items': rows,
  'nextCursor': cursor,
  'followedSharePercent': 40,
  'rankingVersion': version,
  'continuation': state,
};

Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic unavailable'},
}, status);

Future<TestHarness> fixture({bool enabled = true}) async {
  final h = TestHarness();
  h.backend
    ..on('GET', config, (_) => capability(enabled))
    ..on(
      'GET',
      legacy,
      (_) => {
        'kind': 'HOME',
        'items': [post(one, 'Legacy row')],
        'nextCursor': '2026-12-12T09:07:06Z',
        'followedSharePercent': 40,
        'rankingVersion': 3,
      },
    )
    ..on('GET', ranked, (_) => page());
  await h.boot();
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const FeedScreen());
  await t.pumpAndSettle();
}

void main() {
  test(
    'absent or false flag selects old timestamp path; same legacy chain never renegotiates',
    () async {
      final h = await fixture(enabled: false);
      h.backend.on('GET', config, (_) => <String, Object?>{});
      final first = await h.services.feed.homeWindow();
      expect(first.cursor, isA<LegacyHomeCursor>());
      final reads = h.backend.calls('GET', config).length;
      h.backend.on('GET', config, (_) => capability(true));
      h.backend.on('GET', legacy, (r) {
        expect(r.url.queryParameters['before'], '2026-12-12T09:07:06.000Z');
        return {
          'kind': 'HOME',
          'items': [post(two, 'Legacy later')],
          'nextCursor': null,
          'followedSharePercent': 40,
          'rankingVersion': 3,
        };
      });
      final later = await h.services.feed.homeWindow(cursor: first.cursor);
      expect(later.page.items.single.id, two);
      expect(later.cursor, isNull);
      expect(h.backend.calls('GET', config), hasLength(reads));
      expect(h.backend.calls('GET', ranked), isEmpty);
      h.backend.on(
        'GET',
        legacy,
        (_) => {
          'kind': 'HOME',
          'items': <Object>[],
          'nextCursor': null,
          'followedSharePercent': 40,
          'rankingVersion': 3,
        },
      );
      h.backend.on('GET', config, (_) => capability(false));
      final disabled = await h.services.feed.homeWindow();
      expect(disabled.rankedContinuation, isNull);
      final configCount = h.backend.calls('GET', config).length;
      await h.services.feed.home();
      expect(h.backend.calls('GET', config), hasLength(configCount));
      expect(h.backend.calls('GET', ranked), isEmpty);
    },
  );

  test(
    'true exact flag chooses ranked first and raw token; disabled flag later never changes chain',
    () async {
      final h = await fixture();
      h.backend.on('GET', ranked, (r) {
        final q = r.url.queryParameters;
        expect(q.containsKey('before'), isFalse);
        expect(q['limit'], '20');
        if (q['cursor'] == null) return page(cursor: firstToken, state: 'MORE');
        expect(q['cursor'], firstToken);
        return page(rows: [post(two, 'Ranked later')], state: 'RETAINED_LIMIT');
      });
      final first = await h.services.feed.homeWindow();
      expect(first.page.items, isEmpty);
      expect((first.cursor as RankedHomeCursor).token, firstToken);
      expect(first.rankedContinuation, RankedHomeContinuation.more);
      final reads = h.backend.calls('GET', config).length;
      h.backend.on('GET', config, (_) => capability(false));
      final later = await h.services.feed.homeWindow(cursor: first.cursor);
      expect(later.page.items.single.id, two);
      expect(later.rankedContinuation, RankedHomeContinuation.retainedLimit);
      expect(later.cursor, isNull);
      expect(h.backend.calls('GET', config), hasLength(reads));
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'future opaque nonblank token characters are transported without rewriting',
    () async {
      final h = await fixture();
      const token = ' opaque+/=token ';
      h.backend.on('GET', ranked, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page(cursor: token, state: 'MORE');
        }
        expect(r.url.queryParameters['cursor'], token);
        return page();
      });
      final first = await h.services.feed.homeWindow();
      expect((first.cursor as RankedHomeCursor).token, token);
      await h.services.feed.homeWindow(cursor: first.cursor);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'malformed capability and inconsistent v2 receipts never silently fall back',
    () async {
      final h = await fixture();
      h.backend.on(
        'GET',
        config,
        (_) => {
          'capabilities': {'rankedHomeContinuation': 'true'},
        },
      );
      await expectLater(h.services.feed.homeWindow(), throwsFormatException);
      expect(h.backend.calls('GET', legacy), isEmpty);
      h.backend.on('GET', config, (_) => capability(true));
      for (final invalid in [
        page(state: 'MORE'),
        page(cursor: firstToken),
        {...page(), 'kind': 'FOLLOWING'},
        {...page(), 'rankingVersion': null},
        {...page(), 'followedSharePercent': 101},
        page(rows: [post(one, 'First'), post(one, 'Repeat')]),
        ({...page()}..remove('nextCursor')),
      ]) {
        h.backend.on('GET', ranked, (_) => invalid);
        await expectLater(h.services.feed.homeWindow(), throwsFormatException);
      }
      h.backend.on(
        'GET',
        ranked,
        (_) => page(cursor: firstToken, state: 'MORE'),
      );
      await expectLater(
        h.services.feed.homeWindow(cursor: const RankedHomeCursor(firstToken)),
        throwsFormatException,
      );
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  for (final (status, code) in [
    (503, 'DEPENDENCY_UNAVAILABLE'),
    (429, 'RATE_LIMITED'),
  ]) {
    test(
      'ranked first-page $status stays an ordinary unavailable result; no legacy fallback',
      () async {
        final h = await fixture();
        h.backend.on('GET', ranked, (_) => error(status, code));
        await expectLater(
          h.services.feed.homeWindow(),
          throwsA(
            isA<ApiException>().having((e) => e.status, 'status', status),
          ),
        );
        expect(h.backend.calls('GET', legacy), isEmpty);
        expect(h.backend.calls('GET', ranked), hasLength(1));
      },
    );
  }

  testWidgets(
    'empty ranked page continues, finite retained limit is never caught up',
    (t) async {
      final h = await fixture();
      h.backend.on('GET', ranked, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page(cursor: firstToken, state: 'MORE');
        }
        expect(r.url.queryParameters['cursor'], firstToken);
        return page(
          rows: [post(two, 'Retained fixture')],
          state: 'RETAINED_LIMIT',
        );
      });
      await open(t, h);
      final l = await english();
      expect(find.text(l.feedCaughtUp), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Retained fixture'), findsOneWidget);
      expect(find.text(l.feedHomeWindowLimitBody), findsOneWidget);
      expect(find.text(l.feedCaughtUp), findsNothing);
      expect(find.text(l.ownListLoadMore), findsNothing);
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'empty retained window is not a no-posts or caught-up assertion',
    (t) async {
      final h = await fixture();
      h.backend.on('GET', ranked, (_) => page(state: 'RETAINED_LIMIT'));
      await open(t, h);
      final l = await english();
      expect(find.text(l.feedHomeWindowLimitTitle), findsOneWidget);
      expect(find.text(l.emptyFeedTitle), findsNothing);
      expect(find.text(l.feedCaughtUp), findsNothing);
    },
  );

  testWidgets(
    'expired ranked cursor requires explicit first restart, no silent fallback',
    (t) async {
      final h = await fixture();
      var fresh = false;
      h.backend.on('GET', ranked, (r) {
        if (r.url.queryParameters['cursor'] != null) {
          return error(400, 'INVALID_CURSOR');
        }
        return fresh
            ? page(rows: [post(two, 'Fresh ranked window')])
            : page(
                rows: [post(one, 'Initial ranked window')],
                cursor: firstToken,
                state: 'MORE',
              );
      });
      await open(t, h);
      final l = await english();
      await t.ensureVisible(find.text(l.ownListLoadMore));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.feedHomeReloadWindow), findsOneWidget);
      expect(h.backend.calls('GET', ranked), hasLength(2));
      expect(h.backend.calls('GET', legacy), isEmpty);
      fresh = true;
      await t.tap(find.text(l.feedHomeReloadWindow));
      await t.pumpAndSettle();
      expect(find.text('Fresh ranked window'), findsOneWidget);
      expect(find.text('Initial ranked window'), findsNothing);
      expect(
        h.backend.calls('GET', ranked).last.url.queryParameters['cursor'],
        isNull,
      );
    },
  );

  testWidgets('503 continuation stays same exact token on explicit retry', (
    t,
  ) async {
    final h = await fixture();
    var restored = false;
    h.backend.on('GET', ranked, (r) {
      if (r.url.queryParameters['cursor'] == null) {
        return page(cursor: firstToken, state: 'MORE');
      }
      expect(r.url.queryParameters['cursor'], firstToken);
      return restored
          ? page(rows: [post(two, 'Restored ranked')])
          : error(503, 'DEPENDENCY_UNAVAILABLE');
    });
    await open(t, h);
    final l = await english();
    await t.tap(find.text(l.ownListLoadMore));
    await t.pumpAndSettle();
    expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
    expect(h.backend.calls('GET', ranked), hasLength(2));
    restored = true;
    await t.tap(find.text(l.stateLoadMoreFailed));
    await t.pumpAndSettle();
    expect(find.text('Restored ranked'), findsOneWidget);
    expect(h.backend.calls('GET', ranked), hasLength(3));
    expect(h.backend.calls('GET', legacy), isEmpty);
  });

  testWidgets(
    'duplicate ranked page or changed version is unavailable, retry stays same token',
    (t) async {
      final h = await fixture();
      var attempts = 0;
      h.backend.on('GET', ranked, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page(
            rows: [post(one, 'Initial ranked')],
            cursor: firstToken,
            state: 'MORE',
          );
        }
        expect(r.url.queryParameters['cursor'], firstToken);
        switch (++attempts) {
          case 1:
            return page(
              rows: [post(one, 'Duplicate ranked')],
              cursor: secondToken,
              state: 'MORE',
            );
          case 2:
            return page(rows: [post(two, 'Changed version')], version: 4);
          default:
            return page(rows: [post(two, 'Valid later ranked')]);
        }
      });
      await open(t, h);
      final l = await english();
      await t.ensureVisible(find.text(l.ownListLoadMore));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      expect(find.text('Duplicate ranked'), findsNothing);
      await t.tap(find.text(l.stateLoadMoreFailed));
      await t.pumpAndSettle();
      expect(find.text(l.stateLoadMoreFailed), findsOneWidget);
      expect(find.text('Changed version'), findsNothing);
      await t.tap(find.text(l.stateLoadMoreFailed));
      await t.pumpAndSettle();
      expect(find.text('Valid later ranked'), findsOneWidget);
      expect(find.text(l.feedHomeWindowEnd), findsOneWidget);
      expect(h.backend.calls('GET', ranked), hasLength(4));
      expect(h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'fresh explicit refresh renegotiates; delayed old continuation cannot append',
    (t) async {
      final h = await fixture();
      final pending = Completer<Object?>();
      h.backend.on('GET', ranked, (r) {
        if (r.url.queryParameters['cursor'] == null) {
          return page(
            rows: [post(one, 'Old ranked fixture')],
            cursor: firstToken,
            state: 'MORE',
          );
        }
        expect(r.url.queryParameters['cursor'], firstToken);
        return pending.future;
      });
      await open(t, h);
      final l = await english();
      await t.ensureVisible(find.text(l.ownListLoadMore));
      await t.tap(find.text(l.ownListLoadMore));
      await t.pump();
      expect(h.backend.calls('GET', ranked), hasLength(2));
      h.backend
        ..on('GET', config, (_) => capability(false))
        ..on(
          'GET',
          legacy,
          (_) => {
            'kind': 'HOME',
            'items': [post(two, 'New legacy fixture')],
            'nextCursor': null,
            'followedSharePercent': 40,
            'rankingVersion': 3,
          },
        );
      final refresh = t
          .widget<RefreshIndicator>(find.byType(RefreshIndicator).first)
          .onRefresh();
      await t.pump();
      await refresh;
      pending.complete(page(rows: [post(two, 'Late ranked fixture')]));
      await t.pumpAndSettle();
      expect(find.text('New legacy fixture'), findsOneWidget);
      expect(find.text('Old ranked fixture'), findsNothing);
      expect(find.text('Late ranked fixture'), findsNothing);
      expect(h.backend.calls('GET', legacy), hasLength(1));
    },
  );

  test('retired capability read never opens either feed route', () async {
    final h = await fixture();
    final pending = Completer<Object?>();
    final started = Completer<void>();
    h.backend.on('GET', config, (_) {
      started.complete();
      return pending.future;
    });
    var current = true;
    final read = expectLater(
      h.services.feed.homeWindow(scopeCurrent: () => current),
      throwsFormatException,
    );
    await started.future;
    current = false;
    pending.complete(capability(true));
    await read;
    expect(h.backend.calls('GET', ranked), isEmpty);
    expect(h.backend.calls('GET', legacy), isEmpty);
  });
}
