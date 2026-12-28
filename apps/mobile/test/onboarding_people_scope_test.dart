import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_people_step.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';

const id = '00000000-0000-4000-8000-000000000601';
const omitted = '00000000-0000-4000-8000-000000000602';
const foreign = '00000000-0000-4000-8000-000000000603';
const recommendations = '/api/v1/recommendations/people';
const summaries = '/api/v1/users/summaries';
const standing = '/api/v1/graph/relationship/$id';
const follow = '/api/v1/graph/follows/$id';
const accept = '/api/v1/recommendations/PEOPLE/$id/accept';
const followKey = ValueKey('onboarding-people-follow-$id');
const reviewKey = ValueKey('onboarding-people-review-$id');
const nextKey = Key('onboarding-people-next');
const skipKey = Key('onboarding-skip-step');
const step = '/api/v1/users/me/onboarding/steps/12';
const person = 'Authorized suggested person';

Map<String, Object?> recommendation([String target = id]) => {
  'domain': 'PEOPLE',
  'candidateId': target,
  'score': 0.3,
  'reasonCode': 'UNRECOGNIZED',
  'reasonDetail': null,
};
Map<String, Object?> summary([String target = id]) => {
  'userId': target,
  'handle': 'visible_person',
  'displayName': person,
  'verified': false,
  'avatarMediaId': null,
};
Map<String, Object?> status({bool following = false, bool pending = false}) => {
  'following': following,
  'followPending': pending,
};

Future<owner.Fixture> fixture() async {
  final f = await owner.fixture();
  f.h.backend
    ..on(
      'GET',
      recommendations,
      (_) => [recommendation(), recommendation(omitted)],
    )
    ..on('GET', summaries, (_) => [summary()])
    ..on('GET', standing, (_) => status())
    ..on('POST', follow, (_) => {'following': true, 'pending': false})
    ..on('POST', accept, (_) => http.Response('', 204));
  return f;
}

class Controls {
  int followed = 0, next = 0;
  bool attempting = false, active = true;
  late StateSetter update;
  Widget widget() => StatefulBuilder(
    builder: (_, set) {
      update = set;
      return Scaffold(
        body: OnboardingPeopleStep(
          active: active,
          scopeCurrent: () => active,
          onNext: () => next++,
          onFollowed: () => followed++,
          onAttempting: (v) => attempting = v,
        ),
      );
    },
  );
}

Future<Controls> open(
  WidgetTester t,
  owner.Fixture f, {
  bool active = true,
}) async {
  final c = Controls()..active = active;
  await pumpScreen(t, f.h, c.widget());
  await t.pumpAndSettle();
  return c;
}

Future<void> tap(WidgetTester t, Key key) async {
  await t.ensureVisible(find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

void main() {
  test(
    'exact authorized summary subset and own outgoing follow standing',
    () async {
      final f = await fixture();
      final s = f.h.services.profiles, graph = f.h.services.social;
      final rows = await s.recommendationSummariesExact('u-me', {id, omitted});
      expect(rows.keys, [id]);
      expect(rows[id]?.title, person);
      expect(
        f.h.backend
            .calls('GET', summaries)
            .single
            .url
            .queryParametersAll['ids'],
        [id, omitted],
      );
      for (final invalid in [
        [summary(foreign)],
        [summary(), summary()],
        [
          {...summary(), 'verified': null},
        ],
        [
          {...summary(), 'avatarMediaId': 'not-an-id'},
        ],
      ]) {
        f.h.backend.on('GET', summaries, (_) => invalid);
        await expectLater(
          s.recommendationSummariesExact('u-me', {id, omitted}),
          throwsFormatException,
        );
      }
      expect(await graph.ownFollowStandingExact(id), isNull);
      f.h.backend.on('GET', standing, (_) => {'following': false});
      await expectLater(
        graph.ownFollowStandingExact(id),
        throwsFormatException,
      );
      f.h.backend.on(
        'GET',
        standing,
        (_) => status(following: true, pending: true),
      );
      await expectLater(
        graph.ownFollowStandingExact(id),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'cold offstage step performs no suggestion SHOWN fetch, current subset only and no raw reason',
    (t) async {
      final f = await fixture(), c = await open(t, f, active: false);
      expect(f.h.backend.calls('GET', recommendations), isEmpty);
      expect(f.h.backend.calls('GET', summaries), isEmpty);
      c.update(() => c.active = true);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', recommendations), hasLength(1));
      expect(f.h.backend.calls('GET', summaries), hasLength(1));
      expect(find.text(person), findsOneWidget);
      expect(
        find.byKey(ValueKey('onboarding-people-follow-$omitted')),
        findsNothing,
      );
      expect(find.text('UNRECOGNIZED'), findsNothing);
    },
  );

  testWidgets(
    'unavailable recommendation response is explicit error, never genuine empty or hydration',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('GET', recommendations, (_) => http.Response('{}', 503));
      await open(t, f);
      expect(find.text(l.onboardingNothingToSuggest), findsNothing);
      expect(find.text(l.actionRetry), findsOneWidget);
      expect(f.h.backend.calls('GET', summaries), isEmpty);
    },
  );

  testWidgets(
    'following only exact receipt after current standing, counts and accepts once',
    (t) async {
      final f = await fixture(), c = await open(t, f);
      await tap(t, followKey);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', standing), hasLength(1));
      expect(f.h.backend.calls('POST', follow), hasLength(1));
      expect(f.h.backend.calls('POST', accept), hasLength(1));
      expect(c.followed, 1);
      expect(c.attempting, isFalse);
      expect(find.byKey(followKey), findsNothing);
    },
  );

  testWidgets(
    'pending follow exact receipt remains requested; no connection count or acceptance',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on(
        'POST',
        follow,
        (_) => {'following': false, 'pending': true},
      );
      final c = await open(t, f);
      await tap(t, followKey);
      await t.pumpAndSettle();
      expect(find.text(l.actionRequested), findsOneWidget);
      expect(c.followed, 0);
      expect(f.h.backend.calls('POST', accept), isEmpty);
      expect(f.h.backend.calls('POST', follow), hasLength(1));
    },
  );

  testWidgets(
    'already active current relationship gets no new follow/ranking/count',
    (t) async {
      final f = await fixture();
      f.h.backend.on('GET', standing, (_) => status(following: true));
      final c = await open(t, f);
      await tap(t, followKey);
      await t.pumpAndSettle();
      expect(find.byKey(followKey), findsNothing);
      expect(c.followed, 0);
      expect(f.h.backend.calls('POST', follow), isEmpty);
      expect(f.h.backend.calls('POST', accept), isEmpty);
    },
  );

  testWidgets(
    'ambiguous follow review current standing only, negative does not replay mutation',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('POST', follow, (_) => http.Response('{}', 503));
      final c = await open(t, f);
      await tap(t, followKey);
      await t.pumpAndSettle();
      expect(find.byKey(reviewKey), findsOneWidget);
      await tap(t, reviewKey);
      await t.pumpAndSettle();
      expect(find.text(l.onboardingPeopleNoConfirmedFollow), findsOneWidget);
      expect(find.byKey(followKey), findsNothing);
      expect(f.h.backend.calls('POST', follow), hasLength(1));
      expect(f.h.backend.calls('GET', recommendations), hasLength(1));
      expect(f.h.backend.calls('POST', accept), isEmpty);
      expect(c.followed, 0);
    },
  );

  testWidgets(
    'old epoch attempted follow cannot replay or retrospectively count review',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend.on('POST', follow, (_) => held.future);
      final c = await open(t, f);
      await tap(t, followKey);
      await t.pump(const Duration(milliseconds: 50));
      expect(c.attempting, isTrue);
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
      held.complete({'following': true, 'pending': false});
      await t.pumpAndSettle();
      expect(find.text(person), findsNothing);
      expect(c.followed, 0);
      expect(f.h.backend.calls('POST', accept), isEmpty);
      expect(f.h.backend.calls('GET', recommendations), hasLength(1));
      final l = await english();
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.byKey(reviewKey), findsOneWidget);
      f.h.backend.on('GET', standing, (_) => status(following: true));
      await tap(t, reviewKey);
      await t.pumpAndSettle();
      expect(find.byKey(followKey), findsNothing);
      expect(c.followed, 0);
      expect(f.h.backend.calls('POST', follow), hasLength(1));
      expect(f.h.backend.calls('POST', accept), isEmpty);
    },
  );

  testWidgets(
    'late recommendation after owner replacement never hydrates foreign scoped IDs',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend.on('GET', recommendations, (_) => held.future);
      final c = Controls();
      await pumpScreen(t, f.h, c.widget());
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('GET', recommendations), hasLength(1));
      await owner.replace(f);
      held.complete([recommendation()]);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('GET', summaries), isEmpty);
      expect(find.text(person), findsNothing);
      expect(f.h.backend.calls('POST', follow), isEmpty);
    },
  );

  testWidgets(
    'onboarding Skip blocked only actual attempted follow; no progress until receipt',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      f.h.backend
        ..on(
          'POST',
          '/api/v1/users/me/onboarding/start',
          (_) => durable.receipt(completed: [1, 4, 5, 6, 7, 8, 9, 10]),
        )
        ..on(
          'POST',
          step,
          (_) => durable.receipt(completed: [1, 4, 5, 6, 7, 8, 9, 10, 12]),
        )
        ..on('POST', follow, (_) => held.future);
      await pumpScreen(t, f.h, const OnboardingScreen());
      await t.pumpAndSettle();
      await tap(t, followKey);
      await t.pump(const Duration(milliseconds: 50));
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNull);
      expect(t.widget<FilledButton>(find.byKey(nextKey)).onPressed, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      held.complete({'following': true, 'pending': false});
      await t.pumpAndSettle();
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNotNull);
      await tap(t, nextKey);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', step), hasLength(1));
    },
  );
}
