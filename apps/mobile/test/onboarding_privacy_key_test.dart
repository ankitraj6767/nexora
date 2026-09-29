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
    harness.backend.on('PATCH', '/api/v1/privacy/settings', (_) => {'settings': const [], 'minor': false});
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
}
