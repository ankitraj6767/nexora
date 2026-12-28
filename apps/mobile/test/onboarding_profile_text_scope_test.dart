import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const start = '/api/v1/users/me/onboarding/start';
const nameStep = '/api/v1/users/me/onboarding/steps/5';
const detailsStep = '/api/v1/users/me/onboarding/steps/7';
const locationStep = '/api/v1/users/me/onboarding/steps/10';
const nameKey = Key('onboarding-display-name');
const nameNext = Key('onboarding-name-next');
const bioKey = Key('onboarding-profile-bio');
const detailsNext = Key('onboarding-profile-next');
const skipKey = Key('onboarding-skip-step');

Future<owner.Fixture> fixture({
  bool details = false,
  Map<String, Object?> fields = const {},
}) async {
  final f = await owner.fixture(fields);
  final previous = details ? [1, 5, 6, 4] : [1];
  final n = details ? 7 : 5;
  f.h.backend
    ..on('POST', start, (_) => durable.receipt(completed: previous))
    ..on('POST', details ? detailsStep : nameStep, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [...previous, if (!skipped) n],
        skipped: [if (skipped) n],
      );
    });
  if (details) {
    f.h.backend.on('POST', locationStep, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [
          ...previous,
          if (!skipped) ...[7, 10],
        ],
        skipped: [
          if (skipped) ...[7, 10],
        ],
      );
    });
  }
  return f;
}

Future<void> open(WidgetTester t, owner.Fixture f) async {
  await pumpScreen(t, f.h, const OnboardingScreen());
  await t.pumpAndSettle();
}

Future<void> tap(WidgetTester t, Key key) async {
  await t.ensureVisible(find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

void main() {
  testWidgets(
    'partial reviewed profile resumes remaining location decision without rewriting bio',
    (t) async {
      final f = await fixture(details: true, fields: {'bio': 'Existing bio'});
      f.h.backend
        ..on('POST', start, (_) => durable.receipt(completed: [1, 4, 5, 6, 7]))
        ..on(
          'POST',
          locationStep,
          (_) => durable.receipt(completed: [1, 4, 5, 6, 7], skipped: [10]),
        );
      await open(t, f);
      expect(find.byKey(bioKey), findsOneWidget);
      await tap(t, skipKey);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', detailsStep), isEmpty);
      expect(jsonDecode(f.h.backend.calls('POST', locationStep).single.body), {
        'skipped': true,
      });
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
    },
  );

  testWidgets(
    'partial exact progress retains first review while second is unavailable',
    (t) async {
      final f = await fixture(details: true, fields: {'bio': 'Existing bio'});
      f.h.backend.on(
        'POST',
        locationStep,
        (_) => FakeBackend.json({
          'error': {'code': 'DEPENDENCY_UNAVAILABLE'},
        }, 503),
      );
      await open(t, f);
      await tap(t, detailsNext);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', detailsStep), hasLength(1));
      expect(f.h.backend.calls('POST', locationStep), hasLength(1));
      expect(find.byKey(bioKey), findsOneWidget);
      f.h.backend.on(
        'POST',
        locationStep,
        (_) => durable.receipt(completed: [1, 4, 5, 6, 7, 10]),
      );
      await tap(t, detailsNext);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('POST', detailsStep), hasLength(1));
      expect(f.h.backend.calls('POST', locationStep), hasLength(2));
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
    },
  );
  testWidgets('name step completes only after exact current profile receipt', (
    t,
  ) async {
    final f = await fixture(), held = Completer<Object?>();
    final prior = f.current;
    f.h.backend.on('PATCH', owner.patch, (_) => held.future);
    await open(t, f);
    await t.enterText(find.byKey(nameKey), 'New display name');
    await tap(t, nameNext);
    await t.pump(const Duration(milliseconds: 50));
    expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
      'displayName': 'New display name',
    });
    expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNull);
    expect(f.h.backend.calls('POST', nameStep), isEmpty);
    f.current = applyOwnPatch(prior, {'displayName': 'New display name'});
    held.complete(f.current);
    await t.pumpAndSettle();
    expect(jsonDecode(f.h.backend.calls('POST', nameStep).single.body), {
      'skipped': false,
    });
    expect(f.h.services.session.me?.displayName, 'New display name');
  });

  testWidgets('details sparse bio receipt preserves untouched location', (
    t,
  ) async {
    final f = await fixture(
      details: true,
      fields: {'bio': 'Old bio', 'locationText': 'Current place'},
    );
    await open(t, f);
    await t.enterText(find.byKey(bioKey), 'New bio');
    await tap(t, detailsNext);
    await t.pumpAndSettle();
    expect(jsonDecode(f.h.backend.calls('PATCH', owner.patch).single.body), {
      'bio': 'New bio',
    });
    expect(f.h.services.session.me?.locationText, 'Current place');
    expect(jsonDecode(f.h.backend.calls('POST', detailsStep).single.body), {
      'skipped': false,
    });
    expect(jsonDecode(f.h.backend.calls('POST', locationStep).single.body), {
      'skipped': false,
    });
  });

  testWidgets(
    'empty optional details cannot falsely complete; explicit Skip persists skipped',
    (t) async {
      final f = await fixture(details: true);
      await open(t, f);
      expect(t.widget<FilledButton>(find.byKey(detailsNext)).onPressed, isNull);
      await tap(t, skipKey);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(jsonDecode(f.h.backend.calls('POST', detailsStep).single.body), {
        'skipped': true,
      });
      expect(jsonDecode(f.h.backend.calls('POST', locationStep).single.body), {
        'skipped': true,
      });
    },
  );

  testWidgets(
    'ambiguous profile write stays in explicit review instead of completing or replaying',
    (t) async {
      final f = await fixture(details: true);
      f.h.backend.on('PATCH', owner.patch, (_) => http.Response('{}', 503));
      final l = await english();
      await open(t, f);
      await t.enterText(find.byKey(bioKey), 'New bio');
      await t.pump();
      expect(
        t.widget<FilledButton>(find.byKey(detailsNext)).onPressed,
        isNotNull,
      );
      await tap(t, detailsNext);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewUnknown), findsOneWidget);
      expect(f.h.backend.calls('POST', detailsStep), isEmpty);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      expect(f.h.backend.calls('POST', detailsStep), isEmpty);
    },
  );

  testWidgets(
    'late exact name receipt cannot advance replacement owner wizard',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english();
      final base = f.current;
      f.h.backend.on('PATCH', owner.patch, (_) => held.future);
      await open(t, f);
      await t.enterText(find.byKey(nameKey), 'Old private draft');
      await tap(t, nameNext);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', owner.patch), hasLength(1));
      await owner.replace(f);
      held.complete(applyOwnPatch(base, {'displayName': 'Old private draft'}));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text('Old private draft'), findsNothing);
      expect(f.h.backend.calls('POST', nameStep), isEmpty);
      expect(f.h.services.session.me?.displayName, 'Replacement profile');
    },
  );

  testWidgets(
    'explicit predispatch skip retires held name preflight and sends no profile PATCH',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      await open(t, f);
      f.h.backend.on('GET', owner.me, (_) => held.future);
      await t.enterText(find.byKey(nameKey), 'Old draft');
      await tap(t, nameNext);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      await tap(t, skipKey);
      await t.pumpAndSettle();
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(jsonDecode(f.h.backend.calls('POST', nameStep).single.body), {
        'skipped': true,
      });
    },
  );

  testWidgets(
    'fresh changed touched field retires stale draft before mutation',
    (t) async {
      final f = await fixture(details: true, fields: {'bio': 'Old bio'}),
          l = await english();
      await open(t, f);
      await t.enterText(find.byKey(bioKey), 'Local bio');
      f.current = applyOwnPatch(f.current, {'bio': 'Other saved bio'});
      await tap(t, detailsNext);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileReviewChanged), findsOneWidget);
      expect(f.h.backend.calls('PATCH', owner.patch), isEmpty);
      expect(f.h.backend.calls('POST', detailsStep), isEmpty);
    },
  );
}
