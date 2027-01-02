import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/profile/requests_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';

import 'support/harness.dart';

const base = '/api/v1/graph/friend-requests';
const outgoing = '$base/outgoing/page';
const legacy = '$base/outgoing';
const incoming = '$base/incoming/page';
const follows = '/api/v1/graph/follow-requests/page';
const summaries = '/api/v1/users/summaries';
const token = 'opaque+/=%?Ω';
const next = 'next+opaque/signed=';
String id(int n) => '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';
String request(int n) => id(100 + n);
String user(int n) => id(200 + n);
String name(int n) => 'Synthetic person $n';

Map<String, Object?> row(
  int n, {
  String date = '2026-12-01T00:00:00.123456Z',
  String? message = 'Synthetic note',
}) => {
  'requestId': request(n),
  'userId': user(n),
  'createdAt': date,
  'message': message,
  'displayName': 'Untrusted inline name',
  'handle': 'untrusted_inline',
};
Map<String, Object?> follow(int n) => {
  'followId': id(300 + n),
  'userId': user(n),
  'requestedAt': '2026-12-01T00:00:00.123456Z',
};
Map<String, Object?> page(List<Object?> rows, {String? cursor}) => {
  'items': rows,
  'nextCursor': cursor,
  'totalCount': null,
  'empty': rows.isEmpty,
};
Object error(int status, String code) => FakeBackend.json({
  'error': {'code': code, 'message': 'Synthetic request read error'},
}, status);

class Fixture {
  Fixture() {
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET', outgoing, (_) => page([]))
      ..on('GET', legacy, (_) => <Object>[])
      ..on('GET', incoming, (_) => page([]))
      ..on('GET', follows, (_) => page([]))
      ..on(
        'GET',
        summaries,
        (r) => [
          for (final n in [1, 2, 3, 4, 5, 6])
            if (r.url.queryParametersAll['ids']!.contains(user(n)) &&
                !masked.contains(n))
              {
                'userId': user(n),
                'handle': 'fixture_$n',
                'displayName': name(n),
              },
        ],
      );
  }
  final h = TestHarness();
  final masked = <int>{};

  Future<void> open(WidgetTester t, {bool settle = true}) async {
    await bootApp(t, h);
    await t.pumpAndSettle();
    GoRouter.of(t.element(find.byType(HomeShell))).push('/requests');
    await t.pump();
    await t.pump(const Duration(milliseconds: 400));
    if (settle) await t.pumpAndSettle();
    expect(find.byType(RequestsScreen), findsOneWidget);
  }

  List<String?> get cursors => h.backend
      .calls('GET', outgoing)
      .map((r) => r.url.queryParameters['cursor'])
      .toList();
}

Future<void> tap(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  expect(f.hitTestable(), findsOneWidget);
  await t.tap(f);
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'registered outgoing queue follows signed native continuation independently of incoming and follow lists',
    (t) async {
      final f = Fixture();
      f.h.backend
        ..on('GET', outgoing, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) {
            expect(r.url.queryParameters, {'limit': '30'});
            return page([row(3)], cursor: token);
          }
          expect(r.url.queryParameters, {'limit': '30', 'cursor': token});
          return page([row(2)]);
        })
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', follows, (_) => page([follow(5)]));
      await f.open(t);
      final l = await english();
      expect(f.cursors, [null]);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      expect(find.text(name(3)), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(find.text('Untrusted inline name'), findsNothing);
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(name(2)), findsOneWidget);
      expect(find.text(name(3)), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', follows), hasLength(1));
      expect(find.text(l.ownListLoadMore), findsNothing);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'exact native Page rejects malformed envelope/rows/order and never falls back',
    () async {
      final f = Fixture();
      await f.h.boot();
      final valid = page([row(3), row(2)], cursor: token);
      final invalid = <Object>[
        [row(3)],
        {...valid}..remove('nextCursor'),
        {...valid}..remove('totalCount'),
        {...valid}..remove('empty'),
        {...valid, 'totalCount': 2},
        {...valid, 'empty': true},
        {...valid, 'empty': 'false'},
        {...valid, 'nextCursor': ' '},
        {...valid, 'nextCursor': 3},
        page([row(3), row(3)]),
        page([row(2), row(3)]),
        page([
          row(3),
          {...row(2), 'userId': user(3)},
        ]),
        page([
          {'requestId': request(3)},
        ]),
        page([row(3, date: '2026-02-30T00:00:00Z')]),
        page([row(3, message: List.filled(301, 'x').join())]),
        page([for (var n = 31; n > 0; n--) row(n)]),
      ];
      for (final raw in invalid) {
        f.h.backend.on('GET', outgoing, (_) => raw);
        await expectLater(
          f.h.services.social.readOwnOutgoingFriendRequestPage('u-me'),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', outgoing, (_) => valid);
      final result = await f.h.services.social.readOwnOutgoingFriendRequestPage(
        'u-me',
      );
      expect(result.items.map((r) => r.requestId), [request(3), request(2)]);
      expect(
        result.items.every((r) => r.displayName == null && r.handle == null),
        isTrue,
      );
      expect(result.nextCursor, token);
      f.h.backend.on('GET', outgoing, (_) => page([], cursor: token));
      await expectLater(
        f.h.services.social.readOwnOutgoingFriendRequestPage(
          'u-me',
          cursor: token,
        ),
        throwsFormatException,
      );
      final before = f.cursors.length;
      await expectLater(
        f.h.services.social.readOwnOutgoingFriendRequestPage(
          'u-me',
          scopeCurrent: () => false,
        ),
        throwsFormatException,
      );
      expect(f.cursors, hasLength(before));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'sparse empty outgoing window continues; withheld identity never exposes note or accept',
    (t) async {
      final f = Fixture();
      f.masked.add(2);
      f.h.backend.on(
        'GET',
        outgoing,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], cursor: token)
            : page([row(2, message: 'Withheld private note')]),
      );
      await f.open(t);
      final l = await english();
      expect(find.text(l.requestsNone), findsNothing);
      expect(f.h.backend.calls('GET', summaries), isEmpty);
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(l.ownListUnavailable), findsOneWidget);
      expect(find.text('Withheld private note'), findsNothing);
      expect(find.text(l.requestsAccept), findsNothing);
      expect(find.text(l.actionCancel), findsOneWidget);
      expect(find.text(user(2)), findsNothing);
      expect(
        f.h.backend
            .calls('GET', summaries)
            .single
            .url
            .queryParametersAll['ids'],
        [user(2)],
      );
    },
  );

  testWidgets(
    'transient outgoing failures retry same token and invalid cursor refresh is outgoing-only, retaining rows on failure',
    (t) async {
      final f = Fixture();
      var reads = 0, attempts = 0;
      f.h.backend
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', follows, (_) => page([follow(5)]))
        ..on('GET', outgoing, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) {
            return switch (++reads) {
              1 => page([row(3)], cursor: token),
              2 => error(503, 'DEPENDENCY_UNAVAILABLE'),
              _ => page([row(2)]),
            };
          }
          expect(c, token);
          return switch (++attempts) {
            1 => error(503, 'DEPENDENCY_UNAVAILABLE'),
            2 => error(429, 'RATE_LIMITED'),
            _ => error(400, 'INVALID_CURSOR'),
          };
        });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(f.cursors, [null, token, token, token]);
      expect(find.text(name(3)), findsOneWidget);
      expect(find.text(l.requestsNone), findsNothing);
      final reload = find.byKey(const Key('friend-outgoing-reload'));
      await tap(t, reload);
      expect(f.cursors, [null, token, token, token, null]);
      expect(find.text(name(3)), findsOneWidget);
      await tap(t, reload);
      expect(f.cursors, [null, token, token, token, null, null]);
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(2)), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', follows), hasLength(1));
    },
  );

  testWidgets(
    'duplicate, out-of-order and repeated outgoing continuation receipts are not appended or hydrated',
    (t) async {
      final f = Fixture();
      var attempts = 0;
      f.h.backend.on('GET', outgoing, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) return page([row(3)], cursor: token);
        expect(c, token);
        return switch (++attempts) {
          1 => page([row(3)], cursor: next),
          2 => page([row(4)], cursor: next),
          3 => page([], cursor: token),
          _ => page([row(2)]),
        };
      });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      for (var i = 0; i < 3; i++) {
        expect(find.text(name(3)), findsOneWidget);
        expect(find.text(name(4)), findsNothing);
        expect(f.h.backend.calls('GET', summaries), hasLength(1));
        await tap(t, find.text(l.stateLoadMoreFailed));
      }
      expect(f.cursors, [null, token, token, token, token]);
      expect(find.text(name(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', summaries), hasLength(2));
    },
  );

  testWidgets(
    'held and then unavailable outgoing first page does not obscure incoming or follow decisions',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      f.h.backend
        ..on('GET', outgoing, (_) => held.future)
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', follows, (_) => page([follow(5)]));
      await f.open(t, settle: false);
      for (var i = 0; i < 8; i++) {
        await t.pump(const Duration(milliseconds: 50));
      }
      final l = await english();
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(find.text(l.requestsNone), findsNothing);
      held.complete(error(404, 'NOT_FOUND'));
      await t.pumpAndSettle();
      expect(
        find.byKey(const Key('outgoing-friend-requests-retry')),
        findsOneWidget,
      );
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(find.text(l.requestsAccept), findsOneWidget);
      expect(find.text(l.communityModerationApprove), findsOneWidget);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'outgoing continuation denial retires only that section; explicit retry starts fresh',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', follows, (_) => page([follow(5)]))
        ..on('GET', outgoing, (r) {
          if (r.url.queryParameters['cursor'] != null) {
            return error(403, 'FORBIDDEN');
          }
          return ++reads == 1 ? page([row(3)], cursor: token) : page([row(2)]);
        });
      await f.open(t);
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      await tap(t, find.byKey(const Key('outgoing-friend-requests-retry')));
      expect(f.cursors, [null, token, null]);
      expect(find.text(name(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', follows), hasLength(1));
    },
  );

  testWidgets(
    'contradictory current outgoing/incoming identities retire both friend sections but not follows',
    (t) async {
      final f = Fixture();
      f.h.backend
        ..on('GET', outgoing, (_) => page([row(3)]))
        ..on(
          'GET',
          incoming,
          (_) => page([
            {...row(4), 'userId': user(3)},
          ]),
        )
        ..on('GET', follows, (_) => page([follow(5)]));
      await f.open(t);
      final l = await english();
      expect(find.text(name(3)), findsNothing);
      expect(find.text(l.requestsAccept), findsNothing);
      expect(find.text(l.actionCancel), findsNothing);
      expect(
        find.byKey(const Key('outgoing-friend-requests-retry')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('friend-requests-retry')), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
    },
  );

  testWidgets(
    'late outgoing continuation after owner replacement cannot paint or carry token into new scope',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var replacement = false;
      f.h.backend.on('GET', outgoing, (r) {
        if (r.url.queryParameters['cursor'] != null) return held.future;
        return replacement ? page([row(1)]) : page([row(3)], cursor: token);
      });
      await f.open(t);
      final more = find.byKey(const Key('friend-outgoing-load-more'));
      await t.tap(more);
      await t.pump();
      expect(f.cursors, [null, token]);
      replacement = true;
      f.h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-outgoing-fixture'},
      );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-fixture',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      held.complete(page([row(2)]));
      await t.pumpAndSettle();
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(2)), findsNothing);
      expect(f.cursors, [null, token]);
      await tap(t, find.byKey(const Key('outgoing-friend-requests-retry')));
      expect(f.cursors, [null, token, null]);
      expect(find.text(name(1)), findsOneWidget);
    },
  );

  testWidgets(
    'exact later-page friend cancel uses selected request id, then existing fresh all-list review',
    (t) async {
      final f = Fixture();
      var acknowledged = false;
      f.h.backend
        ..on('GET', outgoing, (r) {
          if (acknowledged) return page([]);
          return r.url.queryParameters['cursor'] == null
              ? page([row(3)], cursor: token)
              : page([row(2)]);
        })
        ..on('DELETE', '$base/${request(2)}', (_) {
          acknowledged = true;
          return FakeBackend.json(null, 204);
        });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      final cancel = find.descendant(
        of: find.byKey(ValueKey('friend-outgoing-${request(2)}')),
        matching: find.widgetWithText(OutlinedButton, l.actionCancel),
      );
      await tap(t, cancel);
      expect(f.h.backend.calls('DELETE', '$base/${request(2)}'), hasLength(1));
      expect(f.h.backend.calls('DELETE', '$base/${request(3)}'), isEmpty);
      expect(f.cursors, [null, token, null]);
      expect(f.h.backend.calls('GET', incoming), hasLength(2));
      expect(f.h.backend.calls('GET', follows), hasLength(2));
      expect(find.text(l.requestsNone), findsOneWidget);
    },
  );

  testWidgets(
    'incoming failure is independently retryable without disturbing the outgoing continuation',
    (t) async {
      final f = Fixture();
      var incomingReads = 0;
      f.h.backend
        ..on(
          'GET',
          incoming,
          (_) => ++incomingReads == 1
              ? page([
                  {'userId': user(4)},
                ])
              : page([row(4)]),
        )
        ..on(
          'GET',
          outgoing,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([row(3)], cursor: token)
              : page([row(2)]),
        );
      await f.open(t);
      expect(find.text(name(3)), findsOneWidget);
      expect(find.byKey(const Key('friend-requests-retry')), findsOneWidget);
      await tap(t, find.byKey(const Key('friend-requests-retry')));
      expect(find.text(name(4)), findsOneWidget);
      expect(f.cursors, [null]);
      expect(f.h.backend.calls('GET', follows), hasLength(1));
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      expect(find.text(name(2)), findsOneWidget);
      expect(f.cursors, [null, token]);
      expect(incomingReads, 2);
    },
  );

  testWidgets(
    'Arabic 320x480 empty outgoing continuation remains accessible and terminal state is truthful',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      f.h.backend.on(
        'GET',
        outgoing,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], cursor: token)
            : page([]),
      );
      await f.open(t);
      final context = t.element(find.byType(RequestsScreen));
      final l = L10n.of(context);
      expect(Directionality.of(context), TextDirection.rtl);
      expect(find.text(l.requestsNone), findsNothing);
      expect(find.text(l.ownListLoadMore), findsOneWidget);
      await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(l.requestsNone), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );

  testWidgets(
    'incoming and outgoing simultaneous opaque continuations remain independently scoped',
    (t) async {
      final f = Fixture();
      const otherToken = 'incoming+/opaque=Ω';
      f.h.backend
        ..on('GET', incoming, (r) {
          final cursor = r.url.queryParameters['cursor'];
          if (cursor == null) return page([row(6)], cursor: otherToken);
          expect(cursor, otherToken);
          return page([row(5)]);
        })
        ..on('GET', outgoing, (r) {
          final cursor = r.url.queryParameters['cursor'];
          if (cursor == null) return page([row(3)], cursor: token);
          expect(cursor, token);
          return page([row(2)]);
        });
      await f.open(t);
      final incomingMore = find.byKey(const Key('friend-incoming-load-more'));
      final outgoingMore = find.byKey(const Key('friend-outgoing-load-more'));
      expect(incomingMore, findsOneWidget);
      expect(outgoingMore, findsOneWidget);
      await tap(t, outgoingMore);
      expect(f.cursors, [null, token]);
      expect(outgoingMore, findsNothing);
      expect(incomingMore, findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      await tap(t, incomingMore);
      expect(
        f.h.backend
            .calls('GET', incoming)
            .map((r) => r.url.queryParameters['cursor']),
        [null, otherToken],
      );
      expect(f.cursors, [null, token]);
      expect(incomingMore, findsNothing);
      expect(find.text(name(5)), findsOneWidget);
      expect(find.text(name(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      expect(f.h.backend.calls('GET', '$base/incoming'), isEmpty);
      expect(f.h.backend.calls('GET', follows), hasLength(1));
    },
  );

  test(
    'outgoing cancellation requires exact empty204, never retries a wrong receipt',
    () async {
      final f = Fixture();
      await f.h.boot();
      final path = '$base/${request(2)}';
      f.h.backend.on('DELETE', path, (_) => FakeBackend.json({}, 200));
      await expectLater(
        f.h.services.social.cancelFriendRequest(request(2)),
        throwsA(isA<ApiException>()),
      );
      expect(f.h.backend.calls('DELETE', path), hasLength(1));
      expect(f.h.backend.calls('GET', outgoing), isEmpty);
    },
  );
}
