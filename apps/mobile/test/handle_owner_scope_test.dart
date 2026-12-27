import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/profile/handle_editor.dart';
import 'package:nexora_mobile/src/models/handle.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const changePath = '/api/v1/users/me/handle';
const start = '/api/v1/users/me/onboarding/start';
const handleStep = '/api/v1/users/me/onboarding/steps/4';
const field = Key('handle-field');
const save = Key('handle-save');
const skip = Key('onboarding-skip-step');
const cooldown = '2099-01-01T00:00:00.123456789Z';

String availabilityPath(String handle) =>
    '/api/v1/users/handles/$handle/availability';

Map<String, Object?> availability(
  String handle, {
  bool free = true,
  String? reason,
  List<String> suggestions = const [],
  String? next,
}) => {
  'handle': handle,
  'available': free,
  'reason': reason,
  'suggestions': suggestions,
  'nextChangeAt': next,
};

Map<String, Object?> changed(
  String next, {
  String previous = 'ankit',
  String actor = 'u-me',
}) => {
  'userId': actor,
  'handle': next,
  'previousHandle': previous,
  'nextChangeAt': cooldown,
};

Future<owner.Fixture> fixture() async {
  final f = await owner.fixture();
  f.h.backend
    ..on('GET', availabilityPath('new.name'), (_) => availability('new.name'))
    ..on('PATCH', changePath, (r) {
      final desired = jsonDecode(r.body)['handle'] as String;
      final previous = f.current['handle'] as String;
      f.current = ownProfile({...f.current, 'handle': desired});
      return changed(desired, previous: previous);
    });
  return f;
}

Future<void> open(
  WidgetTester t,
  owner.Fixture f,
  List<HandleChanged> completions,
) async {
  await pumpScreen(
    t,
    f.h,
    Scaffold(
      body: ListView(children: [HandleEditor(onChanged: completions.add)]),
    ),
  );
  await t.pumpAndSettle();
}

Future<void> enter(WidgetTester t, String value) async {
  await t.enterText(find.byKey(field), value);
  await t.pump();
}

Future<void> typeAndCheck(WidgetTester t, String value) async {
  await enter(t, value);
  await t.pump(const Duration(milliseconds: 650));
  await t.pumpAndSettle();
}

Future<void> submit(WidgetTester t) async {
  await t.ensureVisible(find.byKey(save));
  expect(t.widget<FilledButton>(find.byKey(save)).onPressed, isNotNull);
  await t.tap(find.byKey(save));
  await t.pump();
}

void main() {
  test(
    'strict canonical shape and native availability/change receipt contract',
    () async {
      for (final invalid in [
        '.abc',
        'abc_',
        'a..b',
        'a__b',
        'a._b',
        'a_.b',
        'ABC',
        'ab',
        'a-b',
      ]) {
        expect(isCanonicalHandle(invalid), isFalse, reason: invalid);
      }
      expect(isCanonicalHandle('a.b_c'), isTrue);
      final f = await fixture(), s = f.h.services.profiles;
      expect(
        (await s.handleAvailabilityExact('u-me', 'new.name')).available,
        isTrue,
      );
      for (final invalid in [
        availability('other.name'),
        availability('new.name', free: false),
        availability('new.name', reason: 'TAKEN'),
        availability('new.name', suggestions: ['not-valid']),
        availability('new.name', next: '2099-02-31T00:00:00Z'),
        {...availability('new.name'), 'available': 'true'},
        {...availability('new.name'), 'suggestions': null},
      ]) {
        f.h.backend.on('GET', availabilityPath('new.name'), (_) => invalid);
        await expectLater(
          s.handleAvailabilityExact('u-me', 'new.name'),
          throwsFormatException,
        );
      }
      f.h.backend.on(
        'PATCH',
        changePath,
        (_) => changed('new.name', actor: 'another-owner'),
      );
      await expectLater(
        s.changeHandleExact('u-me', 'ankit', 'new.name'),
        throwsFormatException,
      );
      f.h.backend.on('PATCH', changePath, (_) => http.Response('', 204));
      await expectLater(
        s.changeHandleExact('u-me', 'ankit', 'new.name'),
        throwsA(anything),
      );
      f.h.backend.on('PATCH', changePath, (_) => changed('new.name'));
      expect(
        (await s.changeHandleExact('u-me', 'ankit', 'new.name')).previousHandle,
        'ankit',
      );
    },
  );

  testWidgets(
    'query revision increments before debounce, old suggestions unavailable',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          completions = <HandleChanged>[],
          l = await english();
      f.h.backend.on('GET', availabilityPath('old.name'), (_) => held.future);
      await open(t, f, completions);
      await enter(t, 'old.name');
      await t.pump(const Duration(milliseconds: 650));
      expect(
        f.h.backend.calls('GET', availabilityPath('old.name')),
        hasLength(1),
      );
      await enter(t, 'new.name');
      held.complete(
        availability(
          'old.name',
          free: false,
          reason: 'TAKEN',
          suggestions: ['old_choice'],
        ),
      );
      await t.pump(const Duration(milliseconds: 50));
      expect(find.text('@old_choice'), findsNothing);
      expect(t.widget<FilledButton>(find.byKey(save)).onPressed, isNull);
      await t.pump(const Duration(milliseconds: 650));
      await t.pumpAndSettle();
      expect(find.text(l.handleAvailable('new.name')), findsOneWidget);
      expect(t.widget<FilledButton>(find.byKey(save)).onPressed, isNotNull);
    },
  );

  testWidgets(
    'canonical invalid/current input avoids rate limited availability, cooldown disables free handle',
    (t) async {
      final f = await fixture(),
          completions = <HandleChanged>[],
          l = await english();
      f.h.backend.on(
        'GET',
        availabilityPath('new.name'),
        (_) => availability('new.name', next: cooldown),
      );
      await open(t, f, completions);
      await typeAndCheck(t, 'a..b');
      expect(find.text(l.handleRules), findsOneWidget);
      expect(f.h.backend.calls('GET', availabilityPath('a..b')), isEmpty);
      await typeAndCheck(t, 'ankit');
      expect(f.h.backend.calls('GET', availabilityPath('ankit')), isEmpty);
      await typeAndCheck(t, 'new.name');
      expect(t.widget<FilledButton>(find.byKey(save)).onPressed, isNull);
      expect(f.h.backend.calls('PATCH', changePath), isEmpty);
    },
  );

  testWidgets(
    'exact Changed plus independent own profile before callback and session adoption',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          completions = <HandleChanged>[];
      await open(t, f, completions);
      await typeAndCheck(t, 'New.Name');
      var reads = 0;
      f.h.backend.on(
        'GET',
        owner.me,
        (_) => ++reads == 1 ? f.current : held.future,
      );
      await submit(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(jsonDecode(f.h.backend.calls('PATCH', changePath).single.body), {
        'handle': 'new.name',
      });
      expect(completions, isEmpty);
      expect(f.h.services.session.me?.handle, 'ankit');
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(completions.single.handle, 'new.name');
      expect(f.h.services.session.me?.handle, 'new.name');
    },
  );

  testWidgets(
    'ambiguous change is review-only; explicit current read never automatically replays',
    (t) async {
      final f = await fixture(),
          completions = <HandleChanged>[],
          l = await english();
      f.h.backend.on('PATCH', changePath, (_) => http.Response('{}', 503));
      await open(t, f, completions);
      await typeAndCheck(t, 'new.name');
      await submit(t);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewUnknown), findsOneWidget);
      expect(completions, isEmpty);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', changePath), hasLength(1));
      expect(completions, isEmpty);
      expect(t.widget<TextField>(find.byKey(field)).controller?.text, 'ankit');
    },
  );

  testWidgets(
    'confirmed change with unavailable independent read is not replayed; explicit read completes',
    (t) async {
      final f = await fixture(),
          completions = <HandleChanged>[],
          l = await english();
      await open(t, f, completions);
      await typeAndCheck(t, 'new.name');
      var reads = 0;
      f.h.backend.on(
        'GET',
        owner.me,
        (_) => ++reads == 1 ? f.current : http.Response('{}', 503),
      );
      await submit(t);
      await t.pumpAndSettle();
      expect(find.text(l.handleChanged('new.name')), findsOneWidget);
      expect(completions, isEmpty);
      f.h.backend.on('GET', owner.me, (_) => f.current);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', changePath), hasLength(1));
      expect(completions.single.handle, 'new.name');
    },
  );

  testWidgets('fresh prior handle changed before dispatch; no stale PATCH', (
    t,
  ) async {
    final f = await fixture(),
        completions = <HandleChanged>[],
        l = await english();
    await open(t, f, completions);
    await typeAndCheck(t, 'new.name');
    f.current = ownProfile({...f.current, 'handle': 'another.name'});
    await submit(t);
    await t.pumpAndSettle();
    expect(find.text(l.editProfileReviewChanged), findsOneWidget);
    expect(f.h.backend.calls('PATCH', changePath), isEmpty);
    expect(completions, isEmpty);
  });

  testWidgets(
    'old exact change receipt cannot adopt into replacement account',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          completions = <HandleChanged>[],
          l = await english();
      f.h.backend.on('PATCH', changePath, (_) => held.future);
      await open(t, f, completions);
      await typeAndCheck(t, 'new.name');
      await submit(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', changePath), hasLength(1));
      await owner.replace(f);
      held.complete(changed('new.name'));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.byKey(field), findsNothing);
      expect(completions, isEmpty);
      expect(f.h.services.session.me?.userId, 'replacement-owner');
    },
  );

  testWidgets(
    'same owner new credentials retire old availability query and private input',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          completions = <HandleChanged>[];
      f.h.backend.on('GET', availabilityPath('new.name'), (_) => held.future);
      await open(t, f, completions);
      await enter(t, 'new.name');
      await t.pump(const Duration(milliseconds: 650));
      const count = '/api/v1/notifications/unread-count';
      var reads = 0;
      f.h.backend
        ..on(
          'GET',
          count,
          (_) => ++reads == 1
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
      held.complete(
        availability(
          'new.name',
          free: false,
          reason: 'TAKEN',
          suggestions: ['old_choice'],
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('@old_choice'), findsNothing);
      expect(t.widget<TextField>(find.byKey(field)).controller?.text, 'ankit');
      expect(f.h.backend.calls('PATCH', changePath), isEmpty);
    },
  );

  testWidgets(
    'onboarding cannot skip attempted handle mutation and only exact receipt advances step',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend
        ..on('POST', start, (_) => durable.receipt(completed: [1, 5, 6]))
        ..on(
          'POST',
          handleStep,
          (r) => durable.receipt(completed: [1, 5, 6, 4]),
        )
        ..on('PATCH', changePath, (_) => held.future);
      await pumpScreen(t, f.h, const OnboardingScreen());
      await t.pumpAndSettle();
      await typeAndCheck(t, 'new.name');
      await submit(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', changePath), hasLength(1));
      expect(t.widget<TextButton>(find.byKey(skip)).onPressed, isNull);
      expect(f.h.backend.calls('POST', handleStep), isEmpty);
      f.current = ownProfile({...f.current, 'handle': 'new.name'});
      held.complete(changed('new.name'));
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('POST', handleStep).single.body), {
        'skipped': false,
      });
    },
  );
}
