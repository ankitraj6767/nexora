import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_flow.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/models/settings.dart';

import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

/// Onboarding's step rules: everything but the last step may be skipped, skipping moves on exactly like
/// finishing does, and what each transition reports is what the event schema asks for.
void main() {
  group('OnboardingProgress', () {
    test('skipping a step records it as skipped and moves to the next one', () {
      final progress = OnboardingProgress();
      expect(progress.current, OnboardingStep.welcome);

      expect(progress.complete(), OnboardingStep.displayName);
      expect(progress.skip(), OnboardingStep.photo);
      expect(progress.skip(), OnboardingStep.handle);
      expect(progress.complete(), OnboardingStep.profile);

      expect(progress.completed, [
        OnboardingStep.welcome,
        OnboardingStep.handle,
      ]);
      expect(progress.skipped, [
        OnboardingStep.displayName,
        OnboardingStep.photo,
      ]);
    });

    test('every step but done is skippable, and done cannot be skipped', () {
      for (final step in OnboardingStep.values) {
        expect(step.skippable, step != OnboardingStep.done, reason: step.name);
      }
      final progress = OnboardingProgress();
      while (progress.current != OnboardingStep.done) {
        progress.skip();
      }
      expect(progress.skip(), OnboardingStep.done, reason: 'stays put');
      expect(progress.isLast, isTrue);
      expect(
        progress.complete(),
        isNull,
        reason: 'completing the last step finishes',
      );
    });

    test(
      'the order includes the name, languages and a separate communities step',
      () {
        final keys = OnboardingStep.values.map((step) => step.key).toList();
        expect(keys.indexOf('display_name'), lessThan(keys.indexOf('avatar')));
        expect(keys.indexOf('interests'), lessThan(keys.indexOf('languages')));
        expect(keys.indexOf('people'), lessThan(keys.indexOf('communities')));
        expect(keys.last, 'done');
      },
    );

    test('step and completion properties follow the event schema', () {
      var now = DateTime.utc(2025, 1, 1, 10);
      final progress = OnboardingProgress(clock: () => now);
      now = now.add(const Duration(seconds: 3));
      expect(progress.stepProperties(), {
        'step': 1,
        'stepKey': 'welcome',
        'elapsedMs': 3000,
      });
      progress.complete();
      now = now.add(const Duration(seconds: 2));
      expect(progress.stepProperties()['step'], 2);
      expect(
        progress.stepProperties()['elapsedMs'],
        2000,
        reason: 'per step, not since the start',
      );
      progress.skip();
      progress.connectionsMade = 2;
      progress.communitiesJoined = 1;

      expect(progress.completedProperties(), {
        'stepsCompleted': 1,
        'stepsSkipped': ['display_name'],
        'totalElapsedMs': 5000,
        'connectionsMade': 2,
        'communitiesJoined': 1,
      });
    });
  });

  testWidgets(
    'the app bar Skip skips only the current step, and the name step saves nothing unchanged',
    (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/users/me', (_) => ownProfile());
      await harness.boot();
      // Consent granted, so the consent-gated onboarding events are queued where the test can read them.
      harness.services.analytics.applyPrivacySettings(
        PrivacySettings.fromJson({
          'settings': [
            {
              'key': 'privacy.data.analytics_telemetry',
              'kind': 'BOOLEAN',
              'value': 'true',
              'defaultValue': 'true',
              'explicit': true,
            },
          ],
          'minor': false,
        }),
      );
      final l10n = await english();
      await pumpScreen(tester, harness, const OnboardingScreen());
      await tester.pumpAndSettle();

      await tester.tap(
        find.byKey(const Key('onboarding-skip-step')),
      ); // welcome
      await tester.pumpAndSettle();
      expect(find.text(l10n.onboardingNameTitle), findsOneWidget);
      expect(
        find.widgetWithText(TextField, 'Ankit Raj'),
        findsOneWidget,
        reason: 'prefilled from the profile',
      );

      await tester.tap(find.widgetWithText(FilledButton, l10n.actionNext));
      await tester.pumpAndSettle();
      expect(find.text(l10n.onboardingPhotoTitle), findsOneWidget);
      expect(
        harness.backend.calls('PATCH', '/api/v1/users/me/profile'),
        isEmpty,
      );

      // Analytics: one viewed per step shown, and the transitions it records.
      final names = harness.services.analytics.queued
          .map((event) => event['name'])
          .toList();
      expect(
        names.where((name) => name == 'onboarding_step_skipped'),
        hasLength(1),
      );
      expect(
        names.where((name) => name == 'onboarding_step_completed'),
        hasLength(1),
      );
      expect(
        names.where((name) => name == 'onboarding_step_viewed'),
        hasLength(3),
      );
    },
  );

  testWidgets(
    'a changed display name is written through PATCH /users/me/profile',
    (tester) async {
      final harness = TestHarness();
      var current = ownProfile();
      harness.backend
        ..on('GET', '/api/v1/users/me', (_) => current)
        ..on('PATCH', '/api/v1/users/me/profile', (r) {
          current = applyOwnPatch(
            current,
            Map<String, dynamic>.from(jsonDecode(r.body) as Map),
          );
          return current;
        });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const OnboardingScreen());
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(FilledButton, l10n.actionNext),
      ); // welcome
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('onboarding-display-name')),
        'Ankit R',
      );
      await tester.tap(find.widgetWithText(FilledButton, l10n.actionNext));
      await tester.pumpAndSettle();

      final call = harness.backend
          .calls('PATCH', '/api/v1/users/me/profile')
          .single;
      expect(call.body, contains('"displayName":"Ankit R"'));
      expect(find.text(l10n.onboardingPhotoTitle), findsOneWidget);
    },
  );
}
