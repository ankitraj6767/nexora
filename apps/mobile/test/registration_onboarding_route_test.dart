import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/auth/welcome_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';

import 'support/harness.dart';

void main() {
  testWidgets('email verification enters onboarding; skip clears the owner marker', (tester) async {
    final h = TestHarness(signedIn: false);
    h.backend
      ..on('POST', '/api/v1/auth/verify-email', (_) => {
        'accessToken': 'registered-access', 'refreshToken': 'registered-refresh',
      })
      ..on('GET', '/api/v1/users/me', (_) => viewerProfile)
      ..on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null});
    await bootApp(tester, h);
    GoRouter.of(tester.element(find.byType(WelcomeScreen))).go('/verify?email=tester@example.invalid');
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, '123456');
    final l10n = await english();
    await tester.tap(find.widgetWithText(FilledButton, l10n.verifyScreenSubmit));
    await tester.pumpAndSettle();
    expect(find.byType(OnboardingScreen), findsOneWidget);
    expect(h.storage['nx_pending_onboarding_owner'], 'u-me');
    await tester.tap(find.byKey(const Key('onboarding-leave')));
    await tester.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
    expect(h.storage['nx_pending_onboarding_owner'], isNull);
    expect(h.services.session.needsOnboarding, isFalse);
  });

  testWidgets('same-viewer restart resumes pending registration, but skip prevents repeating', (tester) async {
    final data = {
      'nx_access_token': 'access', 'nx_refresh_token': 'refresh',
      'nx_pending_onboarding_owner': 'u-me',
    };
    final h = TestHarness(storage: data);
    h.backend.on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null});
    await bootApp(tester, h);
    expect(find.byType(OnboardingScreen), findsOneWidget);
    await tester.tap(find.byKey(const Key('onboarding-leave')));
    await tester.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    final next = TestHarness(storage: data);
    next.backend.on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null});
    await bootApp(tester, next);
    expect(find.byType(HomeShell), findsOneWidget);
    expect(find.byType(OnboardingScreen), findsNothing);
  });

  test('returning sign-in retires a matching old marker and unrelated owner does not resume', () async {
    final h = TestHarness(storage: {
      'nx_access_token': 'access', 'nx_refresh_token': 'refresh',
      'nx_pending_onboarding_owner': 'other-viewer',
    });
    addTearDown(h.services.dispose);
    await h.boot();
    expect(h.services.session.needsOnboarding, isFalse);
    await h.services.store.writePendingOnboarding('u-me');
    await h.services.session.adoptSession(
      const TokenPair(accessToken: 'returning', refreshToken: 'returning-refresh'),
    );
    expect(h.services.session.needsOnboarding, isFalse);
    expect(await h.services.store.readPendingOnboarding(), isNull);
  });
}
