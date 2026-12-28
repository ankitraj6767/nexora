import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_notifications_step.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';

const path = '/api/v1/users/me/notification-preferences';
const devices = '/api/v1/notifications/devices';
const start = '/api/v1/users/me/onboarding/start',
    step = '/api/v1/users/me/onboarding/steps/15';
const next = Key('onboarding-notifications-next'),
    skip = Key('onboarding-notifications-skip');
const message = Key('onboarding-notification-MESSAGE'),
    reply = Key('onboarding-notification-REPLY');
const appbarSkip = Key('onboarding-skip-step');
const previous = [1, 5, 6, 4, 7, 10, 8, 9, 12, 13];

Map<String, Object?> category(
  String name, {
  bool inApp = false,
  bool push = false,
  bool email = false,
}) => {'category': name, 'inApp': inApp, 'push': push, 'email': email};
Map<String, Object?> prefs({
  bool pushAvailable = true,
  List<Map<String, Object?>>? categories,
}) => {
  'categories':
      categories ??
      [
        category('MESSAGE', inApp: true, push: true),
        category('REPLY'),
        category('REACTION', inApp: true),
      ],
  'previewMode': 'GENERIC',
  'quietHoursStart': null,
  'quietHoursEnd': null,
  'pushAvailable': pushAvailable,
  'emailAvailable': false,
  'customised': true,
};
Map<String, Object?> apply(
  Map<String, Object?> original,
  Map<String, dynamic> changes,
) => {
  ...original,
  'categories': [
    for (final row in original['categories'] as List)
      if (changes.containsKey(row['category']))
        category(
          row['category'] as String,
          inApp: (changes[row['category']] as List).contains('IN_APP'),
          push: (changes[row['category']] as List).contains('PUSH'),
          email: (changes[row['category']] as List).contains('EMAIL'),
        )
      else
        Map<String, Object?>.from(row as Map),
  ],
};

class Fixture {
  Fixture(this.actor, this.current);
  final owner.Fixture actor;
  TestHarness get h => actor.h;
  Map<String, Object?> current;
}

Future<Fixture> fixture([Map<String, Object?>? current]) async {
  final actor = await owner.fixture(), f = Fixture(actor, current ?? prefs());
  f.h.backend
    ..on('GET', path, (_) => f.current)
    ..on('PATCH', path, (r) {
      f.current = apply(
        f.current,
        Map<String, dynamic>.from(jsonDecode(r.body)['categories'] as Map),
      );
      return f.current;
    })
    ..on(
      'PUT',
      devices,
      (_) => {
        'id': '00000000-0000-4000-8000-000000000801',
        'provider': 'FCM',
        'platform': 'android',
      },
    )
    ..on('POST', start, (_) => durable.receipt(completed: previous))
    ..on('POST', step, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [...previous, if (!skipped) 15],
        skipped: [if (skipped) 15],
      );
    });
  return f;
}

class Controls {
  Controls({this.active = true, this.pushConfigured = false});
  bool active, pushConfigured, attempting = false;
  int nextCount = 0, skipCount = 0;
  late StateSetter update;
  Widget widget() => StatefulBuilder(
    builder: (_, set) {
      update = set;
      return Scaffold(
        body: OnboardingNotificationsStep(
          active: active,
          scopeCurrent: () => active,
          pushConfigured: pushConfigured,
          onNext: () => nextCount++,
          onSkip: () => skipCount++,
          onAttempting: (v) => attempting = v,
        ),
      );
    },
  );
}

Future<Controls> open(
  WidgetTester t,
  Fixture f, {
  bool active = true,
  bool push = false,
}) async {
  final c = Controls(active: active, pushConfigured: push);
  await pumpScreen(t, f.h, c.widget());
  await t.pumpAndSettle();
  return c;
}

Future<void> tap(WidgetTester t, Key key) async {
  await t.ensureVisible(find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

Iterable<bool> prompted(Fixture f) =>
    f.h.push.prompts.where((prompt) => prompt);

void main() {
  testWidgets(
    'offstage no private read or cold OS prompt; active loading Next disabled',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend.on('GET', path, (_) => held.future);
      final c = await open(t, f, active: false, push: true);
      expect(f.h.backend.calls('GET', path), isEmpty);
      expect(prompted(f), isEmpty);
      c.update(() => c.active = true);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', path), hasLength(1));
      expect(t.widget<FilledButton>(find.byKey(next)).onPressed, isNull);
      expect(prompted(f), isEmpty);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(t.widget<FilledButton>(find.byKey(next)).onPressed, isNotNull);
    },
  );

  testWidgets(
    'failed private GET explicit retry/skip; no fabricated choices or continue/prompt',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('GET', path, (_) => http.Response('{}', 503));
      final c = await open(t, f, push: true);
      expect(find.text(l.actionRetry), findsOneWidget);
      expect(find.byType(SwitchListTile), findsNothing);
      expect(t.widget<FilledButton>(find.byKey(next)).onPressed, isNull);
      await tap(t, skip);
      expect(c.skipCount, 1);
      expect(c.nextCount, 0);
      expect(prompted(f), isEmpty);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
    },
  );

  testWidgets(
    'unconfigured push shows actual in-app state; preserve stored push/email and unoffered category',
    (t) async {
      final f = await fixture(
        prefs(
          categories: [
            category('MESSAGE', push: true, email: true),
            category('REPLY'),
            category('REACTION', inApp: true),
          ],
        ),
      );
      final c = await open(t, f);
      expect(t.widget<SwitchListTile>(find.byKey(message)).value, isFalse);
      await tap(t, reply);
      await tap(t, next);
      await t.pumpAndSettle();
      final changes =
          jsonDecode(f.h.backend.calls('PATCH', path).single.body)['categories']
              as Map;
      expect(changes['MESSAGE'], ['PUSH', 'EMAIL']);
      expect(changes['REPLY'], ['IN_APP']);
      expect(changes.containsKey('REACTION'), isFalse);
      expect(c.nextCount, 1);
      expect(prompted(f), isEmpty);
      expect(f.h.backend.calls('PUT', devices), isEmpty);
    },
  );

  testWidgets(
    'actual configured synthetic device prompt only after exact account receipt',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english();
      f.h.push.grant = true;
      f.h.backend.on('PATCH', path, (_) => held.future);
      final c = await open(t, f, push: true);
      expect(prompted(f), isEmpty);
      await tap(t, reply);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      final request =
          jsonDecode(f.h.backend.calls('PATCH', path).single.body)['categories']
              as Map;
      expect(c.attempting, isTrue);
      expect(c.nextCount, 0);
      expect(prompted(f), isEmpty);
      expect(f.h.backend.calls('PUT', devices), isEmpty);
      held.complete(apply(f.current, Map<String, dynamic>.from(request)));
      await t.pumpAndSettle();
      expect(prompted(f), hasLength(1));
      expect(f.h.backend.calls('PUT', devices), hasLength(1));
      expect(find.text(l.onboardingNotificationsOn), findsOneWidget);
      expect(c.nextCount, 1);
      expect(c.attempting, isFalse);
    },
  );

  testWidgets(
    'wrong exact account receipt stays review-only, no OS prompt or progress/replay',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.push.grant = true;
      f.h.backend.on('PATCH', path, (_) => f.current);
      final c = await open(t, f, push: true);
      await tap(t, reply);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingNotificationsReviewUnknown), findsOneWidget);
      expect(prompted(f), isEmpty);
      expect(c.nextCount, 0);
      await t.tap(find.text(l.onboardingNotificationsReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      expect(prompted(f), isEmpty);
    },
  );

  testWidgets(
    'fresh current curated baseline changed, no overwrite or prompt',
    (t) async {
      final f = await fixture(), l = await english();
      final c = await open(t, f, push: true);
      await tap(t, reply);
      f.current = prefs(
        categories: [
          category('MESSAGE', inApp: true, push: true, email: true),
          category('REPLY'),
          category('REACTION', inApp: true),
        ],
      );
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingNotificationsReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
      expect(prompted(f), isEmpty);
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'unconfirmed synthetic device receipt does not claim OS denial/off, account choice progresses once',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.push.grant = true;
      f.h.backend.on('PUT', devices, (_) => http.Response('{}', 503));
      final c = await open(t, f, push: true);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingNotificationsDeclined), findsOneWidget);
      expect(find.text(l.onboardingNotificationsOn), findsNothing);
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      expect(f.h.backend.calls('PUT', devices), hasLength(1));
      expect(c.nextCount, 1);
    },
  );

  testWidgets('all curated categories disabled explicitly never prompt OS', (
    t,
  ) async {
    final f = await fixture(), l = await english();
    final c = await open(t, f, push: true);
    await tap(t, message);
    await t.pumpAndSettle();
    expect(find.widgetWithText(FilledButton, l.actionNext), findsOneWidget);
    await tap(t, next);
    await t.pumpAndSettle();
    expect(prompted(f), isEmpty);
    expect(c.nextCount, 1);
    final changes =
        jsonDecode(f.h.backend.calls('PATCH', path).single.body)['categories']
            as Map;
    expect(changes['MESSAGE'], isEmpty);
  });

  testWidgets(
    'old owner late preference receipt never triggers replacement device permission or progress',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english();
      f.h.push.grant = true;
      f.h.backend.on('PATCH', path, (_) => held.future);
      final c = await open(t, f, push: true);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      await owner.replace(f.actor);
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.byKey(message), findsNothing);
      expect(prompted(f), isEmpty);
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'same owner credential epoch retires prior private preference projection',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      var reads = 0;
      f.h.backend.on(
        'GET',
        path,
        (_) => ++reads == 1
            ? held.future
            : prefs(
                categories: [
                  category('MESSAGE'),
                  category('REPLY', inApp: true),
                ],
              ),
      );
      final c = Controls(pushConfigured: true);
      await pumpScreen(t, f.h, c.widget());
      await t.pump(const Duration(milliseconds: 50));
      expect(reads, 1);
      const count = '/api/v1/notifications/unread-count';
      var countReads = 0;
      f.h.backend
        ..on(
          'GET',
          count,
          (_) => ++countReads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 2},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {'accessToken': 'same-new', 'refreshToken': 'same-refresh'},
        );
      await f.h.services.api.get(count);
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(t.widget<SwitchListTile>(find.byKey(message)).value, isFalse);
      expect(t.widget<SwitchListTile>(find.byKey(reply)).value, isTrue);
      expect(prompted(f), isEmpty);
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'durable onboarding actual pending PATCH blocks appbar Skip, no progress before receipt',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend.on('PATCH', path, (_) => held.future);
      await pumpScreen(t, f.h, const OnboardingScreen());
      await t.pumpAndSettle();
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(t.widget<TextButton>(find.byKey(appbarSkip)).onPressed, isNull);
      expect(t.widget<TextButton>(find.byKey(skip)).onPressed, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', step), hasLength(1));
      expect(prompted(f), isEmpty);
    },
  );
}
