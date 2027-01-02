import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/people_list_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'support/harness.dart';

const owner = '11111111-1111-4111-8111-111111111111';
const target = '22222222-2222-4222-8222-222222222222';
const person = '33333333-3333-4333-8333-333333333333';
const later = '44444444-4444-4444-8444-444444444444';
const at = '2026-03-01T12:31:00.123456789Z';
const older = '2026-03-01T12:30:00.000000001Z';
const standing = '/api/v1/graph/relationship/$person';
const write = '/api/v1/graph/follows/$person';

Map<String, Object?> row(String id, {String since = at}) => {
  'userId': id,
  'since': since,
  'handle': 'person',
  'displayName': 'Visible edge name',
};

Map<String, Object?> summary(String id, String label) => {
  'userId': id,
  'handle': 'person',
  'displayName': label,
  'verified': false,
};

class Fixture {
  Fixture({
    this.kind = PeopleListKind.followers,
    this.listTarget = target,
    this.includeSelf = false,
  }) {
    h.backend
      ..on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': owner},
      )
      ..on(
        'GET',
        '/api/v1/users/$listTarget',
        (_) => {
          'userId': listTarget,
          'handle': 'target',
          'displayName': 'List target',
          'isSelf': listTarget == owner,
        },
      )
      ..on(
        'GET',
        '/api/v1/posts/by/$listTarget/page',
        (_) => {
          'items': <Object>[],
          'nextCursor': null,
          'totalCount': null,
          'empty': true,
        },
      )
      ..on('GET', graph, (r) {
        if (r.url.queryParameters['beforeId'] == null) {
          return [row(person), if (includeSelf) row(owner, since: older)];
        }
        return [row(later, since: older)];
      })
      ..on('GET', '/api/v1/users/summaries', (r) {
        final ids = r.url.queryParametersAll['ids'] ?? [];
        return [
          if (ids.contains(person)) summary(person, 'Selected person'),
          if (ids.contains(owner)) summary(owner, 'Self row'),
          if (ids.contains(later)) summary(later, 'Later person'),
        ];
      })
      ..on(
        'GET',
        standing,
        (_) =>
            held?.future ?? {'following': following, 'followPending': pending},
      )
      ..on('POST', write, (_) {
        if (malformed) return {'following': false, 'pending': false};
        following = !makePending;
        pending = makePending;
        return {'following': following, 'pending': pending};
      })
      ..on('DELETE', write, (_) {
        following = false;
        pending = false;
        return http.Response('', 204);
      });
  }

  final h = TestHarness();
  final PeopleListKind kind;
  final String listTarget;
  final bool includeSelf;
  bool following = false,
      pending = false,
      malformed = false,
      makePending = true;
  Completer<Object?>? held;
  String get graph => '/api/v1/graph/${kind.name}/$listTarget';

  Future<void> open(
    WidgetTester t, {
    bool registered = false,
    Locale locale = const Locale('en'),
  }) async {
    await h.boot();
    if (registered) {
      final router = buildRouter(h.services);
      addTearDown(router.dispose);
      router.go('/u/$listTarget/${kind.name}');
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
        PeopleListScreen(handle: listTarget, kind: kind),
        locale: locale,
      );
    }
    await t.pumpAndSettle();
    expect(find.byType(PeopleListScreen), findsOneWidget);
    expect(find.text('Selected person'), findsOneWidget);
    expect(h.backend.calls('GET', standing), isEmpty);
    expect(h.backend.calls('POST', write), isEmpty);
    expect(h.backend.calls('DELETE', write), isEmpty);
  }

  Future<void> options(WidgetTester t) async {
    await t.tap(find.byKey(const Key('people-follow-options-$person')));
    await t.pumpAndSettle();
  }

  Future<void> act(WidgetTester t) async {
    final button = find.byKey(const Key('people-follow-action-$person'));
    await t.ensureVisible(button);
    await t.tap(button);
    await t.pumpAndSettle();
  }
}

void main() {
  for (final kind in PeopleListKind.values) {
    testWidgets(
      'explicit current inline follow and cancel on other ${kind.name} list',
      (t) async {
        final f = Fixture(kind: kind, includeSelf: true);
        await f.open(t, registered: kind == PeopleListKind.followers);
        final l = await english();
        expect(
          find.byKey(const Key('people-follow-options-$owner')),
          findsNothing,
        );
        await f.options(t);
        expect(f.h.backend.calls('GET', standing), hasLength(1));
        expect(find.text(l.peopleFollowNotFollowing), findsOneWidget);
        expect(f.h.backend.calls('POST', write), isEmpty);
        await f.act(t);
        expect(f.h.backend.calls('GET', standing), hasLength(2));
        expect(f.h.backend.calls('POST', write), hasLength(1));
        expect(find.text(l.actionRequested), findsOneWidget);
        expect(find.text(l.profileCancelFollowRequest), findsOneWidget);
        await f.act(t);
        expect(f.h.backend.calls('GET', standing), hasLength(3));
        expect(f.h.backend.calls('DELETE', write), hasLength(1));
        expect(find.text(l.peopleFollowNotFollowing), findsOneWidget);
        expect(find.text('Selected person'), findsOneWidget);
        expect(f.h.backend.calls('GET', f.graph), hasLength(1));
        // Profile navigation remains separate from the follow button.
        if (kind != PeopleListKind.followers) {
          await t.tap(find.text('Selected person'));
          await t.pumpAndSettle();
          expect(find.text('route:/u/$person'), findsOneWidget);
        }
      },
    );
  }

  testWidgets(
    'own Following exact unfollow retires row but raw continuation stays valid',
    (t) async {
      final f = Fixture(kind: PeopleListKind.following, listTarget: owner)
        ..following = true;
      await f.open(t, registered: true);
      final l = await english();
      await f.options(t);
      expect(
        t
            .widget<Text>(
              find.byKey(const Key('people-follow-standing-$person')),
            )
            .data,
        l.actionFollowing,
      );
      await f.act(t);
      expect(f.h.backend.calls('DELETE', write), hasLength(1));
      expect(find.text('Selected person'), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Later person'), findsOneWidget);
      final calls = f.h.backend.calls('GET', f.graph);
      expect(calls, hasLength(2));
      expect(calls.last.url.queryParameters['before'], at);
      expect(calls.last.url.queryParameters['beforeId'], person);
    },
  );

  testWidgets(
    'ambiguous receipt requires explicit read-only review before controls return',
    (t) async {
      final f = Fixture()..malformed = true;
      await f.open(t);
      final l = await english();
      await f.options(t);
      await f.act(t);
      expect(f.h.backend.calls('POST', write), hasLength(1));
      expect(find.text(l.peopleFollowUnconfirmed), findsOneWidget);
      expect(
        find.byKey(const Key('people-follow-action-$person')),
        findsNothing,
      );
      f.pending = true; // current server read is the only confirmation
      await t.tap(find.byKey(const Key('people-follow-refresh-$person')));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', standing), hasLength(3));
      expect(f.h.backend.calls('POST', write), hasLength(1));
      expect(find.text(l.actionRequested), findsOneWidget);
    },
  );

  testWidgets(
    'current standing changed before action: update shown, no mutation',
    (t) async {
      final f = Fixture();
      await f.open(t);
      final l = await english();
      await f.options(t);
      f.pending = true;
      await f.act(t);
      expect(f.h.backend.calls('GET', standing), hasLength(2));
      expect(f.h.backend.calls('POST', write), isEmpty);
      expect(f.h.backend.calls('DELETE', write), isEmpty);
      expect(find.text(l.actionRequested), findsOneWidget);
    },
  );

  testWidgets(
    'filter retirement while fresh preflight held prevents dispatch',
    (t) async {
      final f = Fixture();
      await f.open(t);
      await f.options(t);
      f.held = Completer<Object?>();
      await t.tap(find.byKey(const Key('people-follow-action-$person')));
      await t.pump();
      expect(f.h.backend.calls('GET', standing), hasLength(2));
      await t.enterText(
        find.byKey(const Key('people-list-loaded-search')),
        'unmatched',
      );
      await t.pump();
      f.held!.complete({'following': false, 'followPending': false});
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', write), isEmpty);
      expect(find.text('Selected person'), findsNothing);
      await t.tap(find.byTooltip((await english()).messagesSearchClear));
      await t.pumpAndSettle();
      expect(find.text('Selected person'), findsOneWidget);
      expect(
        find.byKey(const Key('people-follow-action-$person')),
        findsNothing,
      );
    },
  );

  testWidgets('owner retirement while standing read held prevents adoption', (
    t,
  ) async {
    final f = Fixture();
    await f.open(t);
    f.held = Completer<Object?>();
    await t.tap(find.byKey(const Key('people-follow-options-$person')));
    await t.pump();
    f.h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': later},
    );
    f.h.backend.on('GET', f.graph, (_) => <Object>[]);
    await f.h.services.session.adoptSession(
      const TokenPair(
        accessToken: 'replacement',
        refreshToken: 'replacement-refresh',
      ),
    );
    f.held!.complete({'following': false, 'followPending': false});
    await t.pumpAndSettle();
    expect(f.h.backend.calls('POST', write), isEmpty);
    expect(find.text('Selected person'), findsNothing);
    expect(find.byKey(const Key('people-follow-action-$person')), findsNothing);
  });

  testWidgets('small Arabic row inline options remain reachable', (t) async {
    t.view.physicalSize = const Size(320, 480);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final f = Fixture()..makePending = false;
    const ar = Locale('ar');
    await f.open(t, locale: ar);
    final l = await L10n.delegate.load(ar);
    await f.options(t);
    expect(
      Directionality.of(t.element(find.text(l.peopleFollowNotFollowing))),
      TextDirection.rtl,
    );
    await f.act(t);
    expect(f.h.backend.calls('POST', write), hasLength(1));
    expect(find.text(l.actionFollowing), findsOneWidget);
    expect(t.takeException(), isNull);
  });
  testWidgets('leaving and returning during held preflight retires action', (
    t,
  ) async {
    final f = Fixture();
    await f.open(t);
    await f.options(t);
    f.held = Completer<Object?>();
    final button = find.byKey(const Key('people-follow-action-$person'));
    // Repeated taps before the first async read settles dispatch only one preflight.
    await t.tap(button);
    await t.tap(button);
    await t.pump();
    expect(f.h.backend.calls('GET', standing), hasLength(2));
    await t.tap(find.text('Selected person'));
    await t.pumpAndSettle();
    final destination = find.text('route:/u/$person');
    expect(destination, findsOneWidget);
    GoRouter.of(t.element(destination)).pop();
    await t.pumpAndSettle();
    f.held!.complete({'following': false, 'followPending': false});
    await t.pumpAndSettle();
    expect(f.h.backend.calls('POST', write), isEmpty);
    expect(find.text('Selected person'), findsOneWidget);
    expect(find.byKey(const Key('people-follow-action-$person')), findsNothing);
  });
}
