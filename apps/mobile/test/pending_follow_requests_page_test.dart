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
const legacy = '/api/v1/graph/follow-requests';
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
      .calls('GET', follows)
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
    'registered pending follows uses signed native page independently of both friend queues',
    (t) async {
      final f = Fixture();
      f.h.backend
        ..on('GET', follows, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) {
            expect(r.url.queryParameters, {'limit': '30'});
            return page([follow(3)], cursor: token);
          }
          expect(r.url.queryParameters, {'limit': '30', 'cursor': token});
          return page([follow(2)]);
        })
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', outgoing, (_) => page([row(5)]));
      await f.open(t);
      expect(f.cursors, [null]);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
      expect(find.text(name(3)), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      await tap(t, find.byKey(const Key('follow-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(name(2)), findsOneWidget);
      expect(find.text(name(3)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', outgoing), hasLength(1));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  test(
    'exact native follow Page validates envelope, identity and order without fallback',
    () async {
      final f = Fixture();
      await f.h.boot();
      final valid = page([follow(3), follow(2)], cursor: token);
      final invalid = <Object>[
        [follow(3)],
        {...valid}..remove('nextCursor'),
        {...valid}..remove('totalCount'),
        {...valid}..remove('empty'),
        {...valid, 'totalCount': 2},
        {...valid, 'empty': true},
        {...valid, 'nextCursor': ' '},
        {...valid, 'nextCursor': 3},
        page([follow(3), follow(3)]),
        page([follow(2), follow(3)]),
        page([
          follow(3),
          {...follow(2), 'userId': user(3)},
        ]),
        page([
          {...follow(3), 'requestedAt': '2026-02-30T00:00:00Z'},
        ]),
        page([
          {...follow(3), 'requestedAt': '2026-12-01T00:00:00.1234567Z'},
        ]),
        page([
          {...follow(3), 'userId': user(1)},
        ]),
        page([for (var n = 31; n > 0; n--) follow(n)]),
      ];
      for (final raw in invalid) {
        f.h.backend.on('GET', follows, (_) => raw);
        await expectLater(
          f.h.services.social.readOwnPendingFollowRequestPage(user(1)),
          throwsFormatException,
        );
      }
      f.h.backend.on('GET', follows, (_) => valid);
      final result = await f.h.services.social.readOwnPendingFollowRequestPage(
        user(1),
      );
      expect(result.items.map((r) => r.followId), [id(303), id(302)]);
      expect(
        result.items.every((r) => r.displayName == null && r.handle == null),
        isTrue,
      );
      expect(result.nextCursor, token);
      final reads = f.cursors.length;
      await expectLater(
        f.h.services.social.readOwnPendingFollowRequestPage(
          user(1),
          scopeCurrent: () => false,
        ),
        throwsFormatException,
      );
      expect(f.cursors, hasLength(reads));
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'empty follow continuation has truthful state and preserves masked exact owner actions',
    (t) async {
      final f = Fixture();
      f.masked.add(2);
      f.h.backend.on(
        'GET',
        follows,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], cursor: token)
            : page([
                {...follow(2), 'handle': 'forged_inline'},
              ]),
      );
      await f.open(t);
      final l = await english();
      expect(find.text(l.requestsNone), findsNothing);
      expect(f.h.backend.calls('GET', summaries), isEmpty);
      await tap(t, find.byKey(const Key('follow-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(l.ownListUnavailable), findsOneWidget);
      expect(find.text('forged_inline'), findsNothing);
      expect(find.text(l.communityModerationApprove), findsOneWidget);
      expect(find.text(l.communityModerationDeny), findsOneWidget);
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
    'follow 503 and 429 retry same token; INVALID_CURSOR reload is follow-only and retains known rows on failure',
    (t) async {
      final f = Fixture();
      var reads = 0, attempts = 0;
      f.h.backend
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', outgoing, (_) => page([row(5)]))
        ..on('GET', follows, (r) {
          final c = r.url.queryParameters['cursor'];
          if (c == null) {
            return switch (++reads) {
              1 => page([follow(3)], cursor: token),
              2 => error(503, 'DEPENDENCY_UNAVAILABLE'),
              _ => page([follow(2)]),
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
      await tap(t, find.byKey(const Key('follow-load-more')));
      await tap(t, find.text(l.stateLoadMoreFailed));
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(f.cursors, [null, token, token, token]);
      expect(find.text(name(3)), findsOneWidget);
      final reload = find.byKey(const Key('follow-reload'));
      await tap(t, reload);
      expect(find.text(name(3)), findsOneWidget);
      await tap(t, reload);
      expect(f.cursors, [null, token, token, token, null, null]);
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(2)), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', outgoing), hasLength(1));
    },
  );

  testWidgets(
    'duplicate, newer and cursor-cycle receipts cannot append follow rows',
    (t) async {
      final f = Fixture();
      var attempts = 0;
      f.h.backend.on('GET', follows, (r) {
        final c = r.url.queryParameters['cursor'];
        if (c == null) return page([follow(3)], cursor: token);
        expect(c, token);
        return switch (++attempts) {
          1 => page([follow(3)], cursor: next),
          2 => page([follow(4)], cursor: next),
          3 => page([], cursor: token),
          _ => page([follow(2)]),
        };
      });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('follow-load-more')));
      for (var n = 0; n < 3; n++) {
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
    'follow continuation definitive unavailable retires only follow projection; explicit Retry starts fresh',
    (t) async {
      final f = Fixture();
      var reads = 0;
      f.h.backend
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', outgoing, (_) => page([row(5)]))
        ..on('GET', follows, (r) {
          if (r.url.queryParameters['cursor'] != null) {
            return error(403, 'FORBIDDEN');
          }
          return ++reads == 1
              ? page([follow(3)], cursor: token)
              : page([follow(2)]);
        });
      await f.open(t);
      await tap(t, find.byKey(const Key('follow-load-more')));
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      await tap(t, find.byKey(const Key('follow-requests-retry')));
      expect(f.cursors, [null, token, null]);
      expect(find.text(name(2)), findsOneWidget);
      expect(f.h.backend.calls('GET', incoming), hasLength(1));
      expect(f.h.backend.calls('GET', outgoing), hasLength(1));
    },
  );

  testWidgets(
    'held then unavailable follow first page leaves both friend queues independent',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      f.h.backend
        ..on('GET', incoming, (_) => page([row(4)]))
        ..on('GET', outgoing, (_) => page([row(5)]))
        ..on('GET', follows, (_) => held.future);
      await f.open(t, settle: false);
      for (var i = 0; i < 8; i++) {
        await t.pump(const Duration(milliseconds: 50));
      }
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      held.complete(error(404, 'NOT_FOUND'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('follow-requests-retry')), findsOneWidget);
      expect(find.text(name(4)), findsOneWidget);
      expect(find.text(name(5)), findsOneWidget);
      expect(f.h.backend.calls('GET', legacy), isEmpty);
    },
  );

  testWidgets(
    'late follow continuation cannot paint or carry token into changed owner',
    (t) async {
      final f = Fixture();
      final held = Completer<Object?>();
      var replacement = false;
      f.h.backend.on('GET', follows, (r) {
        if (r.url.queryParameters['cursor'] != null) return held.future;
        return replacement
            ? page([follow(1)])
            : page([follow(3)], cursor: token);
      });
      await f.open(t);
      await t.tap(find.byKey(const Key('follow-load-more')));
      await t.pump();
      expect(f.cursors, [null, token]);
      replacement = true;
      f.h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-follow-owner'},
      );
      await f.h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-fixture',
          refreshToken: 'replacement-refresh',
        ),
      );
      await t.pumpAndSettle();
      held.complete(page([follow(2)]));
      await t.pumpAndSettle();
      expect(find.text(name(3)), findsNothing);
      expect(find.text(name(2)), findsNothing);
      expect(f.cursors, [null, token]);
      await tap(t, find.byKey(const Key('follow-requests-retry')));
      expect(f.cursors, [null, token, null]);
      expect(find.text(name(1)), findsOneWidget);
    },
  );

  for (final approve in [true, false]) {
    testWidgets(
      'later-page exact follow decision uses selected edge (approve: $approve)',
      (t) async {
        final f = Fixture();
        var acknowledged = false;
        final method = approve ? 'POST' : 'DELETE';
        final path = '$legacy/${id(302)}${approve ? '/approve' : ''}';
        f.h.backend
          ..on('GET', follows, (r) {
            if (acknowledged) return page([]);
            return r.url.queryParameters['cursor'] == null
                ? page([follow(3)], cursor: token)
                : page([follow(2)]);
          })
          ..on(method, path, (_) {
            acknowledged = true;
            return FakeBackend.json(null, 204);
          });
        await f.open(t);
        final l = await english();
        await tap(t, find.byKey(const Key('follow-load-more')));
        final label = approve
            ? l.communityModerationApprove
            : l.communityModerationDeny;
        final decision = find.descendant(
          of: find.byKey(ValueKey('follow-${id(302)}')),
          matching: find.text(label),
        );
        await tap(t, decision);
        expect(f.h.backend.calls(method, path), hasLength(1));
        expect(
          f.h.backend.calls(
            method,
            '$legacy/${id(303)}${approve ? '/approve' : ''}',
          ),
          isEmpty,
        );
        expect(f.cursors, [null, token, null]);
        expect(f.h.backend.calls('GET', incoming), hasLength(2));
        expect(f.h.backend.calls('GET', outgoing), hasLength(2));
        expect(find.text(l.requestsNone), findsOneWidget);
      },
    );
  }

  testWidgets('all three opaque continuations retain distinct endpoint scope', (
    t,
  ) async {
    final f = Fixture();
    const iToken = 'incoming+/opaque=Ω', oToken = 'outgoing+/opaque=Ω';
    f.h.backend
      ..on('GET', incoming, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) return page([], cursor: iToken);
        expect(cursor, iToken);
        return page([row(6)]);
      })
      ..on('GET', outgoing, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) return page([], cursor: oToken);
        expect(cursor, oToken);
        return page([row(4)]);
      })
      ..on('GET', follows, (r) {
        final cursor = r.url.queryParameters['cursor'];
        if (cursor == null) return page([], cursor: token);
        expect(cursor, token);
        return page([follow(2)]);
      });
    await f.open(t);
    await tap(t, find.byKey(const Key('follow-load-more')));
    expect(f.cursors, [null, token]);
    expect(f.h.backend.calls('GET', incoming), hasLength(1));
    expect(f.h.backend.calls('GET', outgoing), hasLength(1));
    await tap(t, find.byKey(const Key('friend-outgoing-load-more')));
    expect(f.cursors, [null, token]);
    expect(f.h.backend.calls('GET', incoming), hasLength(1));
    await tap(t, find.byKey(const Key('friend-incoming-load-more')));
    expect(
      f.h.backend
          .calls('GET', incoming)
          .map((r) => r.url.queryParameters['cursor']),
      [null, iToken],
    );
    expect(
      f.h.backend
          .calls('GET', outgoing)
          .map((r) => r.url.queryParameters['cursor']),
      [null, oToken],
    );
    expect(f.cursors, [null, token]);
    expect(find.text(name(6)), findsOneWidget);
    expect(find.text(name(4)), findsOneWidget);
    expect(find.text(name(2)), findsOneWidget);
    expect(f.h.backend.calls('GET', legacy), isEmpty);
  });

  testWidgets(
    'Arabic small viewport empty follow continuation is accessible and terminal truthful',
    (t) async {
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final f = Fixture();
      await f.h.services.store.writeLocale('ar');
      f.h.backend.on(
        'GET',
        follows,
        (r) => r.url.queryParameters['cursor'] == null
            ? page([], cursor: token)
            : page([]),
      );
      await f.open(t);
      final context = t.element(find.byType(RequestsScreen));
      final l = L10n.of(context);
      expect(Directionality.of(context), TextDirection.rtl);
      expect(find.text(l.requestsNone), findsNothing);
      await tap(t, find.byKey(const Key('follow-load-more')));
      expect(f.cursors, [null, token]);
      expect(find.text(l.requestsNone), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );

  test('follow decisions refuse wrong 200 and never auto retry', () async {
    final f = Fixture();
    await f.h.boot();
    for (final approve in [true, false]) {
      final method = approve ? 'POST' : 'DELETE';
      final path = '$legacy/${id(302)}${approve ? '/approve' : ''}';
      f.h.backend.on(method, path, (_) => FakeBackend.json({}, 200));
      await expectLater(
        approve
            ? f.h.services.social.approveFollowRequest(id(302))
            : f.h.services.social.denyFollowRequest(id(302)),
        throwsA(isA<ApiException>()),
      );
      expect(f.h.backend.calls(method, path), hasLength(1));
    }
    expect(f.h.backend.calls('GET', follows), isEmpty);
  });

  testWidgets(
    'unverified continuation summary cannot add a row or controls; retry retains exact selected identity',
    (t) async {
      final f = Fixture();
      var invalid = true;
      f.h.backend
        ..on(
          'GET',
          follows,
          (r) => r.url.queryParameters['cursor'] == null
              ? page([follow(3)], cursor: token)
              : page([follow(2)]),
        )
        ..on('GET', summaries, (r) {
          final ids = r.url.queryParametersAll['ids']!;
          if (ids.contains(user(2)) && invalid) {
            return [
              {
                'userId': user(1),
                'handle': 'foreign_fixture',
                'displayName': 'Foreign fixture',
              },
            ];
          }
          return [
            for (final n in [2, 3])
              if (ids.contains(user(n)))
                {
                  'userId': user(n),
                  'handle': 'fixture_$n',
                  'displayName': name(n),
                },
          ];
        });
      await f.open(t);
      final l = await english();
      await tap(t, find.byKey(const Key('follow-load-more')));
      expect(find.text(name(3)), findsOneWidget);
      expect(find.text(name(2)), findsNothing);
      expect(find.text('Foreign fixture'), findsNothing);
      expect(find.byKey(ValueKey('follow-${id(302)}')), findsNothing);
      expect(find.text(l.communityModerationApprove), findsOneWidget);
      invalid = false;
      await tap(t, find.text(l.stateLoadMoreFailed));
      expect(f.cursors, [null, token, token]);
      expect(find.text(name(2)), findsOneWidget);
      expect(find.text(l.communityModerationApprove), findsNWidgets(2));
      final batches = f.h.backend.calls('GET', summaries);
      expect(batches.map((r) => r.url.queryParametersAll['ids']!.single), [
        user(3),
        user(2),
        user(2),
      ]);
    },
  );
}
