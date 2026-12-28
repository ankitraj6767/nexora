import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_privacy_step.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/models/app_config.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';

const path = '/api/v1/privacy/settings';
const audienceKey = 'privacy.content.default_post_audience';
const ceilingKey = 'privacy.content.post_visibility_ceiling';
const next = Key('onboarding-privacy-next'), skip = Key('onboarding-skip-step');
const public = ValueKey('onboarding-audience-PUBLIC'),
    friends = ValueKey('onboarding-audience-FRIENDS'),
    private = ValueKey('onboarding-audience-PRIVATE');
const start = '/api/v1/users/me/onboarding/start',
    step = '/api/v1/users/me/onboarding/steps/14';
const previous = [1, 5, 6, 4, 7, 10, 8, 9, 12, 13, 15];

Map<String, Object?> row(
  String key,
  String kind,
  String value,
  String defaultValue, {
  bool? explicit,
}) => {
  'key': key,
  'kind': kind,
  'value': value,
  'defaultValue': defaultValue,
  'explicit': explicit ?? (value != defaultValue),
};
Map<String, Object?> catalogue({
  String audience = 'PUBLIC',
  String ceiling = 'EVERYONE',
  bool minor = false,
  bool missing = false,
}) => {
  'minor': minor,
  'settings': [
    if (!missing) row(audienceKey, 'AUDIENCE', audience, 'PUBLIC'),
    row(ceilingKey, 'LEVEL', ceiling, 'EVERYONE'),
  ],
};

class Fixture {
  Fixture(this.actor, this.current);
  final owner.Fixture actor;
  TestHarness get h => actor.h;
  Map<String, Object?> current;
}

Future<Fixture> fixture([Map<String, Object?>? current]) async {
  final actor = await owner.fixture(),
      f = Fixture(actor, current ?? catalogue());
  f.h.backend
    ..on('GET', path, (_) => f.current)
    ..on('PATCH', path, (r) {
      final value = jsonDecode(r.body)['changes'][audienceKey] as String;
      f.current = catalogue(audience: value);
      return f.current;
    })
    ..on('POST', start, (_) => durable.receipt(completed: previous))
    ..on('POST', step, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [...previous, if (!skipped) 14],
        skipped: [if (skipped) 14],
      );
    });
  return f;
}

class Controls {
  Controls({this.active = true});
  bool active, attempting = false;
  int nextCount = 0;
  late StateSetter update;
  Widget widget() => StatefulBuilder(
    builder: (_, set) {
      update = set;
      return Scaffold(
        body: OnboardingPrivacyStep(
          active: active,
          scopeCurrent: () => active,
          onNext: () => nextCount++,
          onAttempting: (v) => attempting = v,
        ),
      );
    },
  );
}

Future<Controls> open(WidgetTester t, Fixture f, {bool active = true}) async {
  final c = Controls(active: active);
  await pumpScreen(t, f.h, c.widget());
  await t.pumpAndSettle();
  return c;
}

Future<void> tap(WidgetTester t, Key key) async {
  await t.ensureVisible(find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

Audience? selected(WidgetTester t) => t
    .widget<RadioGroup<Audience>>(find.byType(RadioGroup<Audience>))
    .groupValue;

void main() {
  testWidgets(
    'offstage privacy no private catalogue read, active current read only',
    (t) async {
      final f = await fixture(),
          baseline = f.h.backend.calls('GET', path).length;
      final c = await open(t, f, active: false);
      expect(f.h.backend.calls('GET', path), hasLength(baseline));
      c.update(() => c.active = true);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', path), hasLength(baseline + 1));
      expect(selected(t), Audience.public);
    },
  );

  testWidgets(
    'unchanged default Next still requires fresh exact current catalogue, no forced explicit write',
    (t) async {
      final f = await fixture(), c = await open(t, f);
      final reads = f.h.backend.calls('GET', path).length;
      await tap(t, next);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', path), hasLength(reads + 1));
      expect(f.h.backend.calls('PATCH', path), isEmpty);
      expect(c.nextCount, 1);
    },
  );

  testWidgets(
    'missing/failed current default unavailable, never guesses public or completes',
    (t) async {
      final f = await fixture(catalogue(missing: true)),
          l = await english(),
          c = await open(t, f);
      expect(find.text(l.privacyScreenUnavailableBody), findsOneWidget);
      expect(find.byKey(public), findsNothing);
      expect(t.widget<FilledButton>(find.byKey(next)).onPressed, isNull);
      expect(c.nextCount, 0);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
    },
  );

  testWidgets(
    'fresh current ceiling changed, retire stale choice with no mutation',
    (t) async {
      final f = await fixture(), l = await english(), c = await open(t, f);
      await tap(t, friends);
      f.current = catalogue(ceiling: 'FRIENDS');
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPrivacyReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'exact changed default receipt only chosen key, no false progress before reply',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          c = await open(t, f);
      f.h.backend.on('PATCH', path, (_) => held.future);
      await tap(t, friends);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(c.attempting, isTrue);
      expect(c.nextCount, 0);
      expect(jsonDecode(f.h.backend.calls('PATCH', path).single.body), {
        'changes': {audienceKey: 'FRIENDS'},
      });
      held.complete(catalogue(audience: 'FRIENDS'));
      await t.pumpAndSettle();
      expect(c.nextCount, 1);
      expect(c.attempting, isFalse);
    },
  );

  testWidgets(
    'actual narrower native floor displayed; explicit fresh Next accepts result without replay',
    (t) async {
      final f = await fixture(catalogue(audience: 'PRIVATE')),
          l = await english(),
          c = await open(t, f);
      f.h.backend.on('PATCH', path, (_) {
        f.current = catalogue(audience: 'FRIENDS', ceiling: 'FRIENDS');
        return f.current;
      });
      await tap(t, public);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(
        find.text(l.privacyScreenFloored(l.audienceFriends)),
        findsOneWidget,
      );
      expect(selected(t), Audience.friends);
      expect(c.nextCount, 0);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      expect(c.nextCount, 1);
    },
  );

  testWidgets(
    'unexpected broader actual value is not claimed as a server floor or completion',
    (t) async {
      final f = await fixture(catalogue(audience: 'FRIENDS')),
          l = await english(),
          c = await open(t, f);
      f.h.backend.on('PATCH', path, (_) => catalogue(audience: 'PUBLIC'));
      await tap(t, private);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPrivacyReviewUnknown), findsOneWidget);
      expect(find.text(l.privacyScreenFloored(l.audiencePublic)), findsNothing);
      expect(c.nextCount, 0);
      await t.tap(find.text(l.onboardingPrivacyReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
    },
  );

  testWidgets(
    'ambiguous privacy receipt exact read-only review, no automatic retry/progress',
    (t) async {
      final f = await fixture(), l = await english(), c = await open(t, f);
      f.h.backend.on('PATCH', path, (_) => http.Response('{}', 503));
      await tap(t, friends);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPrivacyReviewUnknown), findsOneWidget);
      expect(c.nextCount, 0);
      await t.tap(find.text(l.onboardingPrivacyReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'late old-owner exact receipt retires private audience and cannot progress',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english(),
          c = await open(t, f);
      f.h.backend.on('PATCH', path, (_) => held.future);
      await tap(t, friends);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      await owner.replace(f.actor);
      held.complete(catalogue(audience: 'FRIENDS'));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.byKey(friends), findsNothing);
      expect(c.nextCount, 0);
    },
  );

  testWidgets(
    'same owner epoch retires earlier catalogue and cannot paint stale default',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      var reads = 0;
      f.h.backend.on(
        'GET',
        path,
        (_) => ++reads == 1 ? held.future : catalogue(audience: 'PRIVATE'),
      );
      final c = Controls();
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
      held.complete(catalogue());
      await t.pumpAndSettle();
      expect(selected(t), Audience.private);
      expect(c.nextCount, 0);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
    },
  );

  testWidgets(
    'durable onboarding Skip blocked while actual privacy PATCH pending',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend.on('PATCH', path, (_) => held.future);
      await pumpScreen(t, f.h, const OnboardingScreen());
      await t.pumpAndSettle();
      await tap(t, friends);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(t.widget<TextButton>(find.byKey(skip)).onPressed, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      held.complete(catalogue(audience: 'FRIENDS'));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', step), hasLength(1));
    },
  );
}
