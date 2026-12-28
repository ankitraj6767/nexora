import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/services/onboarding_service.dart';
import 'support/harness.dart';

Map<String, Object?> receipt({
  String state = 'IN_PROGRESS',
  List<int> completed = const [],
  List<int> skipped = const [],
  bool newlyCompleted = false,
}) => {
  'state': state,
  'currentStep': 1,
  'completedSteps': completed,
  'skippedSteps': skipped,
  'startedAt': state == 'NOT_STARTED' ? null : '2026-12-01T00:00:00Z',
  'completedAt': state == 'COMPLETED' ? '2026-12-01T00:01:00Z' : null,
  'newlyCompleted': newlyCompleted,
};

void main() {
  test('rejects conflicting or unconfirmed durable receipts', () {
    expect(
      () => OnboardingReceipt.fromJson(receipt(completed: [1], skipped: [1])),
      throwsFormatException,
    );
    expect(
      () => OnboardingReceipt.fromJson(receipt(newlyCompleted: true)),
      throwsFormatException,
    );
    expect(
      OnboardingReceipt.fromJson(
        receipt(state: 'COMPLETED', newlyCompleted: true),
      ).newlyCompleted,
      isTrue,
    );
  });

  testWidgets(
    'known pending registration resumes at the first undecided native step',
    (tester) async {
      final h = TestHarness(
        storage: {
          'nx_access_token': 'access',
          'nx_refresh_token': 'refresh',
          'nx_pending_onboarding_owner': 'u-me',
        },
      );
      h.backend.on(
        'POST',
        '/api/v1/users/me/onboarding/start',
        (_) => receipt(completed: [1], skipped: [5]),
      );
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      expect(find.byType(OnboardingScreen), findsOneWidget);
      // Welcome completed, name skipped: photo step is the next native step.
      final words = await english();
      expect(find.text(words.onboardingStepOf(1, 12)), findsNothing);
      final skip = find.byKey(const Key('onboarding-skip-step'));
      h.backend.on('POST', '/api/v1/users/me/onboarding/steps/6', (request) {
        expect(jsonDecode(request.body), {'skipped': true});
        return receipt(completed: [1], skipped: [5, 6]);
      });
      await tester.tap(skip);
      await tester.pumpAndSettle();
      expect(
        h.backend.calls('POST', '/api/v1/users/me/onboarding/steps/6'),
        hasLength(1),
      );
    },
  );

  testWidgets(
    'already durable-completed registration is dismissed without another completion write',
    (tester) async {
      final h = TestHarness(
        storage: {
          'nx_access_token': 'access',
          'nx_refresh_token': 'refresh',
          'nx_pending_onboarding_owner': 'u-me',
        },
      );
      h.backend
        ..on(
          'POST',
          '/api/v1/users/me/onboarding/start',
          (_) => receipt(state: 'COMPLETED'),
        )
        ..on(
          'GET',
          '/api/v1/feed',
          (_) => {'items': <Object>[], 'nextCursor': null},
        );
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      expect(find.byType(HomeShell), findsOneWidget);
      expect(h.storage['nx_pending_onboarding_owner'], isNull);
      expect(
        h.backend.calls('POST', '/api/v1/users/me/onboarding/complete'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'durable Done submits explicit completion once and clears local marker',
    (tester) async {
      final h = TestHarness(
        storage: {
          'nx_access_token': 'access',
          'nx_refresh_token': 'refresh',
          'nx_pending_onboarding_owner': 'u-me',
        },
      );
      const visible = [1, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15];
      h.backend
        ..on(
          'POST',
          '/api/v1/users/me/onboarding/start',
          (_) => receipt(completed: visible),
        )
        ..on(
          'POST',
          '/api/v1/users/me/onboarding/complete',
          (_) => receipt(
            state: 'COMPLETED',
            completed: visible,
            newlyCompleted: true,
          ),
        )
        ..on(
          'GET',
          '/api/v1/feed',
          (_) => {'items': <Object>[], 'nextCursor': null},
        );
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.onboardingDoneTitle), findsOneWidget);
      await tester.tap(find.byType(FilledButton).hitTestable());
      await tester.pumpAndSettle();
      expect(
        h.backend.calls('POST', '/api/v1/users/me/onboarding/complete'),
        hasLength(1),
      );
      expect(find.byType(HomeShell), findsOneWidget);
      expect(h.storage['nx_pending_onboarding_owner'], isNull);
    },
  );
}
