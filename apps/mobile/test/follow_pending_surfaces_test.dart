import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/discover/discover_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';

import 'support/harness.dart';

const candidate = '00000000-0000-4000-8000-000000000601';
const route = '/api/v1/graph/follows/$candidate';
const person = 'Synthetic recommended person';

TestHarness fixture({Map<String, String>? storage}) {
  final h = TestHarness(storage: storage);
  h.backend
    ..on(
      'GET',
      '/api/v1/recommendations/people',
      (_) => [
        {
          'domain': 'PEOPLE',
          'candidateId': candidate,
          'score': 0.2,
          'explainable': false,
        },
      ],
    )
    ..on(
      'GET',
      '/api/v1/users/summaries',
      (_) => [
        {
          'userId': candidate,
          'handle': 'synthetic_recommended',
          'displayName': person,
          'verified': false,
        },
      ],
    )
    ..on('GET', '/api/v1/recommendations/communities', (_) => <Object>[])
    ..on(
      'GET',
      '/api/v1/communities',
      (_) => {'items': <Object>[], 'nextCursor': null},
    )
    ..on('GET', '/api/v1/search/trending', (_) => {'terms': <Object>[]})
    ..on(
      'GET',
      '/api/v1/feed/discover',
      (_) => {'items': <Object>[], 'nextCursor': null},
    )
    ..on(
      'GET',
      '/api/v1/feed',
      (_) => {'items': <Object>[], 'nextCursor': null},
    )
    ..on(
      'GET',
      '/api/v1/privacy/settings',
      (_) => {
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
      },
    )
    ..on(
      'GET',
      '/api/v1/graph/relationship/$candidate',
      (_) => {'following': false, 'followPending': false},
    )
    ..on('POST', route, (_) => {'following': false, 'pending': true})
    ..on(
      'POST',
      '/api/v1/recommendations/PEOPLE/$candidate/accept',
      (_) => FakeBackend.json(null, 503),
    );
  return h;
}

Iterable<Map<String, Object?>> activeEvents(TestHarness h) =>
    h.services.analytics.queued.where((e) => e['name'] == 'follow_created');

void main() {
  testWidgets(
    'Discover reports pending request, not active follow, even if ranking feedback fails',
    (tester) async {
      final h = fixture();
      await h.boot();
      await h.services.analytics.refreshConsent();
      await pumpScreen(tester, h, const DiscoverScreen());
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(person), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, words.actionFollow));
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', route), hasLength(1));
      expect(find.text(words.profileRequestSent), findsOneWidget);
      expect(find.text(words.actionFollowing), findsNothing);
      expect(activeEvents(h), isEmpty);
      expect(find.text(person), findsNothing);
    },
  );

  testWidgets('onboarding does not count a pending approval as a connection', (
    tester,
  ) async {
    final h = fixture(
      storage: {
        'nx_access_token': 'access',
        'nx_refresh_token': 'refresh',
        'nx_pending_onboarding_owner': 'u-me',
      },
    );
    final completed = <int>[1, 4, 5, 6, 7, 8, 9, 10];
    final skipped = <int>[];
    Map<String, Object?> receipt({bool done = false}) => {
      'state': done ? 'COMPLETED' : 'IN_PROGRESS',
      'currentStep': 12,
      'completedSteps': completed,
      'skippedSteps': skipped,
      'startedAt': '2026-12-01T00:00:00Z',
      'completedAt': done ? '2026-12-01T00:01:00Z' : null,
      'newlyCompleted': done,
    };
    h.backend
      ..on('POST', '/api/v1/users/me/onboarding/start', (_) => receipt())
      ..on('POST', '/api/v1/users/me/onboarding/steps/*', (req) {
        final step = int.parse(req.url.pathSegments.last);
        final isSkip = jsonDecode(req.body)['skipped'] == true;
        if (isSkip) {
          skipped.add(step);
        } else {
          completed.add(step);
        }
        return receipt();
      })
      ..on(
        'POST',
        '/api/v1/users/me/onboarding/complete',
        (_) => receipt(done: true),
      );
    await bootApp(tester, h);
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text(words.onboardingPeopleTitle), findsOneWidget);
    await tester.tap(find.widgetWithText(OutlinedButton, words.actionFollow));
    await tester.pumpAndSettle();
    expect(find.text(words.actionRequested), findsOneWidget);
    expect(activeEvents(h), isEmpty);
    expect(
      h.backend.calls(
        'POST',
        '/api/v1/recommendations/PEOPLE/$candidate/accept',
      ),
      isEmpty,
    );
    await tester.tap(find.widgetWithText(FilledButton, words.actionNext));
    await tester.pumpAndSettle();
    for (var i = 0; i < 3; i++) {
      await tester.tap(find.byKey(const Key('onboarding-skip-step')));
      await tester.pumpAndSettle();
    }
    expect(find.text(words.onboardingDoneTitle), findsOneWidget);
    await tester.tap(find.byType(FilledButton).hitTestable());
    await tester.pumpAndSettle();
    expect(find.byType(HomeShell), findsOneWidget);
    final event = h.services.analytics.queued.singleWhere(
      (e) => e['name'] == 'onboarding_completed',
    );
    expect((event['properties'] as Map)['connectionsMade'], 0);
    expect(activeEvents(h), isEmpty);
  });

  testWidgets(
    'a pending reel follow stays Requested across loaded reels by the same author',
    (tester) async {
      final h = fixture();
      h.backend.on(
        'GET',
        '/api/v1/shortvideos/feed',
        (_) => {
          'items': [
            for (final id in ['r-one', 'r-two'])
              {
                'id': id,
                'postId': 'post-$id',
                'authorId': candidate,
                'authorHandle': 'synthetic-recommended',
                'authorDisplayName': person,
                'caption': id,
                'viewerFollowsAuthor': false,
                'createdAt': '2026-12-01T00:00:00Z',
              },
          ],
          'nextCursor': null,
          'totalCount': null,
        },
      );
      await h.boot();
      await h.services.analytics.refreshConsent();
      await pumpScreen(tester, h, const ReelsScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(
        find.widgetWithText(OutlinedButton, words.actionFollow).hitTestable(),
      );
      await tester.pumpAndSettle();
      expect(
        find
            .widgetWithText(OutlinedButton, words.actionRequested)
            .hitTestable(),
        findsOneWidget,
      );
      expect(activeEvents(h), isEmpty);
      await tester.drag(find.byType(PageView), const Offset(0, -600));
      await tester.pumpAndSettle();
      expect(find.text('r-two').hitTestable(), findsOneWidget);
      expect(
        find
            .widgetWithText(OutlinedButton, words.actionRequested)
            .hitTestable(),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', route), hasLength(1));
      expect(activeEvents(h), isEmpty);
    },
  );
}
