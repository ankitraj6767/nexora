import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'support/harness.dart';

/// The onboarding privacy step writes the server's real setting key. It used to send
/// `privacy.posts.default_audience`, which the server refuses as `UNKNOWN_SETTING`, so the answer the person
/// gave was silently dropped.
void main() {
  testWidgets('the privacy step PATCHes privacy.content.default_post_audience with the chosen audience',
      (tester) async {
    final harness = TestHarness();
    Map<String,Object?> catalogue(String audience) => {
      'settings':[{'key':'privacy.content.default_post_audience','kind':'AUDIENCE','value':audience,
        'defaultValue':'PUBLIC','explicit':audience!='PUBLIC'}],
      'minor':false,
    };
    harness.backend
      ..on('GET','/api/v1/privacy/settings',(_) => catalogue('PUBLIC'))
      ..on('PATCH','/api/v1/privacy/settings',(_) => catalogue('FRIENDS'));
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const OnboardingScreen());
    await tester.pumpAndSettle();

    for (var i = 0; i < 14 && find.text(l10n.onboardingPrivacyTitle).evaluate().isEmpty; i++) {
      await tester.tap(find.byKey(const Key('onboarding-skip-step')));
      await tester.pumpAndSettle();
    }
    expect(find.text(l10n.onboardingPrivacyTitle), findsOneWidget);

    await tester.tap(find.text(l10n.audienceFriends).first);
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, l10n.actionNext));
    await tester.pumpAndSettle();

    final body = jsonDecode(harness.backend.calls('PATCH', '/api/v1/privacy/settings').single.body) as Map;
    expect(body, {
      'changes': {'privacy.content.default_post_audience': 'FRIENDS'},
    });
  });
  testWidgets('unconfirmed privacy receipt cannot falsely complete onboarding step', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET','/api/v1/privacy/settings',(_) => {
        'settings':[{'key':'privacy.content.default_post_audience','kind':'AUDIENCE','value':'PUBLIC',
          'defaultValue':'PUBLIC','explicit':false}],
        'minor':false,
      })
      ..on('PATCH','/api/v1/privacy/settings',(_) => {'settings':const [],'minor':false});
    await harness.boot();
    final words=await english();
    await pumpScreen(tester,harness,const OnboardingScreen());
    await tester.pumpAndSettle();
    for(var i=0;i<14 && find.text(words.onboardingPrivacyTitle).evaluate().isEmpty;i++) {
      await tester.tap(find.byKey(const Key('onboarding-skip-step')));
      await tester.pumpAndSettle();
    }
    await tester.tap(find.text(words.audienceFriends).first);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton,words.actionNext));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('PATCH','/api/v1/privacy/settings'),hasLength(1));
    expect(find.text(words.onboardingPrivacyTitle),findsOneWidget);
    expect(find.byKey(const Key('onboarding-done')),findsNothing);
  });

}
