import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/profile/interests.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'interests_test.dart' as fixtures;
import 'support/harness.dart';

const topics = '/api/v1/interests', own = '/api/v1/users/me/interests';
const start = '/api/v1/users/me/onboarding/start',
    step = '/api/v1/users/me/onboarding/steps/8';
const music = Key('interest-music'),
    cricket = Key('interest-cricket'),
    football = Key('interest-football');
const save = Key('interests-save'),
    next = Key('interests-next'),
    skip = Key('onboarding-skip-step');
const previous = [1, 5, 6, 4, 7, 10];

class Fixture {
  Fixture(this.actor, this.keys);
  final owner.Fixture actor;
  TestHarness get h => actor.h;
  List<String> keys;
}

Future<Fixture> fixture([List<String> keys = const ['music']]) async {
  final actor = await owner.fixture(), f = Fixture(actor, List.of(keys));
  f.h.backend
    ..on('GET', topics, (_) => fixtures.vocabulary())
    ..on('GET', own, (_) => fixtures.mine(f.keys))
    ..on('PUT', own, (r) {
      f.keys = (jsonDecode(r.body)['keys'] as List).cast<String>();
      return fixtures.mine(f.keys);
    })
    ..on('POST', start, (_) => durable.receipt(completed: previous))
    ..on('POST', step, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [...previous, if (!skipped) 8],
        skipped: [if (skipped) 8],
      );
    });
  return f;
}

Future<void> open(WidgetTester t, Fixture f, {bool onboarding = false}) async {
  await pumpScreen(
    t,
    f.h,
    onboarding ? const OnboardingScreen() : const InterestsScreen(),
  );
  await t.pumpAndSettle();
}

Future<void> tap(WidgetTester t, Key key) async {
  await t.ensureVisible(find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

void main() {
  test(
    'exact vocabulary/order/own native set and requested subset receipt',
    () async {
      final f = await fixture(), s = f.h.services.profiles;
      final v = await s.interestVocabularyExact('u-me');
      expect(v.map((t) => t.key), [
        'music',
        'photography',
        'cricket',
        'football',
      ]);
      expect((await s.myInterestsExact('u-me', v)).keys, {'music'});
      f.h.backend.on(
        'GET',
        topics,
        (_) => fixtures.vocabulary().reversed.toList(),
      );
      await expectLater(
        s.interestVocabularyExact('u-me'),
        throwsFormatException,
      );
      for (final invalid in [
        {'interests': null, 'maxInterests': 30},
        {'interests': []},
        {
          ...fixtures.mine(['music']),
          'maxInterests': 0,
        },
        {
          'interests': [
            {
              'topicId': '00000000-0000-4000-8000-000000000701',
              'key': 'unknown',
              'category': 'arts',
              'chosenAt': '2026-01-01T00:00:00Z',
            },
          ],
          'maxInterests': 30,
        },
        {
          'interests': [
            {
              'topicId': '00000000-0000-4000-8000-000000000702',
              'key': 'music',
              'category': 'arts',
              'chosenAt': '2026-01-01T00:00:00Z',
            },
          ],
          'maxInterests': 30,
        },
      ]) {
        f.h.backend.on('GET', own, (_) => invalid);
        await expectLater(s.myInterestsExact('u-me', v), throwsFormatException);
      }
      f.h.backend.on('PUT', own, (_) => fixtures.mine(['music', 'cricket']));
      expect(
        (await s.replaceInterestsExact('u-me', v, {'cricket'}, 30)).keys,
        {'music', 'cricket'},
        reason: 'retained current row is actual, no invented source',
      );
      await expectLater(
        s.replaceInterestsExact('u-me', v, {'football'}, 30),
        throwsFormatException,
      );
      f.h.backend.on('PUT', own, (_) => http.Response('', 204));
      await expectLater(
        s.replaceInterestsExact('u-me', v, {}, 30),
        throwsA(anything),
      );
    },
  );

  testWidgets(
    'private own GET failure never makes fake empty/cap or writable settings',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('GET', own, (_) => http.Response('{}', 503));
      await open(t, f);
      expect(find.byKey(music), findsNothing);
      expect(find.text(l.actionRetry), findsOneWidget);
      expect(t.widget<FilledButton>(find.byKey(save)).onPressed, isNull);
      expect(f.h.backend.calls('PUT', own), isEmpty);
    },
  );

  testWidgets(
    'fresh whole baseline changes before explicit replacement; no stale write',
    (t) async {
      final f = await fixture(), l = await english();
      await open(t, f);
      await tap(t, cricket);
      f.keys = ['music', 'football'];
      await tap(t, save);
      await t.pumpAndSettle();
      expect(find.text(l.interestsReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PUT', own), isEmpty);
      expect(find.text(l.interestsSaved), findsNothing);
    },
  );

  testWidgets(
    'explicit settings clear from confirmed choices requires exact current empty receipt',
    (t) async {
      final f = await fixture(), l = await english();
      await open(t, f);
      await tap(t, music);
      await tap(t, save);
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PUT', own).single.body), {
        'keys': [],
      });
      expect(find.text(l.interestsSaved), findsOneWidget);
      expect(t.widget<FilterChip>(find.byKey(music)).selected, isFalse);
    },
  );

  testWidgets(
    'retained active choices from native receipt are not false cleared or completed',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('PUT', own, (_) => fixtures.mine(['music']));
      await open(t, f, onboarding: true);
      await tap(t, music);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PUT', own).single.body), {
        'keys': [],
      });
      expect(find.text(l.interestsReviewRetained), findsOneWidget);
      expect(f.h.backend.calls('POST', step), isEmpty);
      await t.tap(find.text(l.interestsReviewCurrent));
      await t.pumpAndSettle();
      expect(t.widget<FilterChip>(find.byKey(music)).selected, isTrue);
      expect(f.h.backend.calls('PUT', own), hasLength(1));
    },
  );

  testWidgets(
    'ambiguous onboarding interests receipt stays review-only; no automatic progress or replay',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('PUT', own, (_) => http.Response('{}', 503));
      await open(t, f, onboarding: true);
      await tap(t, cricket);
      await tap(t, next);
      await t.pumpAndSettle();
      expect(find.text(l.interestsReviewUnknown), findsOneWidget);
      expect(f.h.backend.calls('POST', step), isEmpty);
      await t.tap(find.text(l.interestsReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PUT', own), hasLength(1));
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'late exact old-owner receipt cannot advance replacement or expose private choices',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english();
      f.h.backend.on('PUT', own, (_) => held.future);
      await open(t, f, onboarding: true);
      await tap(t, cricket);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PUT', own), hasLength(1));
      expect(t.widget<TextButton>(find.byKey(skip)).onPressed, isNull);
      await owner.replace(f.actor);
      held.complete(fixtures.mine(['music', 'cricket']));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.byKey(music), findsNothing);
      expect(f.h.backend.calls('POST', step), isEmpty);
    },
  );

  testWidgets(
    'cold offstage interests does not fetch the private choices; actual active resume does',
    (t) async {
      final f = await fixture();
      var active = false;
      late StateSetter update;
      await pumpScreen(
        t,
        f.h,
        StatefulBuilder(
          builder: (_, set) {
            update = set;
            return Scaffold(
              body: OnboardingInterestsStep(
                active: active,
                scopeCurrent: () => active,
                onNext: () {},
                skip: const SizedBox(),
              ),
            );
          },
        ),
      );
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', topics), isEmpty);
      expect(f.h.backend.calls('GET', own), isEmpty);
      update(() => active = true);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', topics), hasLength(1));
      expect(f.h.backend.calls('GET', own), hasLength(1));
      expect(t.widget<FilterChip>(find.byKey(music)).selected, isTrue);
    },
  );

  testWidgets(
    'predispatch skip retires held current vocabulary and sends no private write',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      await open(t, f, onboarding: true);
      f.h.backend.on('GET', topics, (_) => held.future);
      await tap(t, cricket);
      await tap(t, next);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PUT', own), isEmpty);
      await tap(t, skip);
      await t.pumpAndSettle();
      held.complete(fixtures.vocabulary());
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PUT', own), isEmpty);
      expect(jsonDecode(f.h.backend.calls('POST', step).single.body), {
        'skipped': true,
      });
    },
  );

  testWidgets(
    'same owner epoch retires held own-choice read, no stale setting projection',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      var ownReads = 0;
      f.h.backend.on(
        'GET',
        own,
        (_) => ++ownReads == 1 ? held.future : fixtures.mine(['football']),
      );
      await pumpScreen(t, f.h, const InterestsScreen());
      await t.pump(const Duration(milliseconds: 50));
      expect(ownReads, 1);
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
          (_) => {'accessToken': 'new-same', 'refreshToken': 'new-refresh'},
        );
      await f.h.services.api.get(count);
      held.complete(fixtures.mine(['music']));
      await t.pumpAndSettle();
      expect(t.widget<FilterChip>(find.byKey(music)).selected, isFalse);
      expect(t.widget<FilterChip>(find.byKey(football)).selected, isTrue);
      expect(f.h.backend.calls('PUT', own), isEmpty);
    },
  );
}
