import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/profile/interests.dart';

import 'support/harness.dart';

List<Map<String, Object?>> vocabulary() => [
  {
    'id': '00000000-0000-4000-8000-000000000701',
    'key': 'music',
    'category': 'arts',
    'sortOrder': 10,
    'hashtags': ['music'],
  },
  {
    'id': '00000000-0000-4000-8000-000000000702',
    'key': 'photography',
    'category': 'arts',
    'sortOrder': 30,
    'hashtags': <String>[],
  },
  {
    'id': '00000000-0000-4000-8000-000000000703',
    'key': 'cricket',
    'category': 'sport',
    'sortOrder': 60,
    'hashtags': ['cricket', 'ipl'],
  },
  {
    'id': '00000000-0000-4000-8000-000000000704',
    'key': 'football',
    'category': 'sport',
    'sortOrder': 70,
    'hashtags': <String>[],
  },
];

Map<String, Object?> mine(List<String> keys, {int max = 30}) => {
  'interests': [
    for (final topic in vocabulary())
      if (keys.contains(topic['key']))
        {
          'topicId': topic['id'],
          'key': topic['key'],
          'category': topic['category'],
          'chosenAt': '2026-01-01T00:00:00Z',
        },
  ],
  'maxInterests': max,
};

Future<void> pumpStep(
  WidgetTester tester,
  TestHarness harness, {
  required VoidCallback onNext,
}) => pumpScreen(
  tester,
  harness,
  Scaffold(
    body: OnboardingInterestsStep(
      onNext: onNext,
      skip: TextButton(onPressed: onNext, child: const Text('skip')),
    ),
  ),
);

void main() {
  testWidgets(
    'shows the vocabulary by category, preselects the account\'s choices, and saves on Next',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/interests', (_) => vocabulary())
        ..on('GET', '/api/v1/users/me/interests', (_) => mine(['music']))
        ..on('PUT', '/api/v1/users/me/interests', (request) {
          final keys = (jsonDecode(request.body)['keys'] as List)
              .cast<String>();
          return mine(keys);
        });
      await harness.boot();
      final l10n = await english();
      var advanced = 0;
      await pumpStep(tester, harness, onNext: () => advanced++);
      await tester.pumpAndSettle();

      // Localised by key, grouped under localised categories.
      expect(find.text(l10n.interestCategoryArts), findsOneWidget);
      expect(find.text(l10n.interestCategorySport), findsOneWidget);
      expect(
        tester
            .widget<FilterChip>(find.byKey(const Key('interest-music')))
            .selected,
        isTrue,
      );
      expect(find.text(l10n.interestsCount(1, 30)), findsOneWidget);

      await tester.tap(find.byKey(const Key('interest-cricket')));
      await tester.pump();
      expect(find.text(l10n.interestsCount(2, 30)), findsOneWidget);
      await tester.tap(find.byKey(const Key('interests-next')));
      await tester.pumpAndSettle();

      final body = jsonDecode(
        harness.backend.calls('PUT', '/api/v1/users/me/interests').single.body,
      );
      expect((body['keys'] as List).toSet(), {'music', 'cricket'});
      expect(advanced, 1);
    },
  );

  testWidgets('is skippable without writing anything', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/interests', (_) => vocabulary())
      ..on('GET', '/api/v1/users/me/interests', (_) => mine(const []));
    await harness.boot();
    var advanced = 0;
    await pumpStep(tester, harness, onNext: () => advanced++);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('interest-football')));
    await tester.tap(find.text('skip'));
    await tester.pumpAndSettle();

    expect(advanced, 1);
    expect(harness.backend.calls('PUT', '/api/v1/users/me/interests'), isEmpty);
  });

  testWidgets(
    'empty optional interests require explicit Skip without a request',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/interests', (_) => vocabulary())
        ..on('GET', '/api/v1/users/me/interests', (_) => mine(const []));
      await harness.boot();
      var advanced = 0;
      await pumpStep(tester, harness, onNext: () => advanced++);
      await tester.pumpAndSettle();

      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('interests-next')))
            .onPressed,
        isNull,
      );
      await tester.tap(find.text('skip'));
      await tester.pumpAndSettle();
      expect(advanced, 1);
      expect(
        harness.backend.calls('PUT', '/api/v1/users/me/interests'),
        isEmpty,
      );
    },
  );

  testWidgets('disables further choices at the server\'s cap', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/interests', (_) => vocabulary())
      ..on('GET', '/api/v1/users/me/interests', (_) => mine(['music'], max: 2));
    await harness.boot();
    await pumpStep(tester, harness, onNext: () {});
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('interest-cricket')));
    await tester.pump();
    expect(
      tester
          .widget<FilterChip>(find.byKey(const Key('interest-football')))
          .onSelected,
      isNull,
    );
    // A chosen chip stays tappable, so it can be unchosen to make room.
    expect(
      tester
          .widget<FilterChip>(find.byKey(const Key('interest-music')))
          .onSelected,
      isNotNull,
    );
  });

  testWidgets('a failed load offers a retry that recovers', (tester) async {
    final harness = TestHarness();
    var fail = true;
    harness.backend
      ..on(
        'GET',
        '/api/v1/interests',
        (_) => fail
            ? FakeBackend.json({
                'error': {
                  'code': 'INTERNAL',
                  'message': 'Topics are unavailable.',
                },
              }, 503)
            : vocabulary(),
      )
      ..on('GET', '/api/v1/users/me/interests', (_) => mine(const []));
    await harness.boot();
    final l10n = await english();
    await pumpStep(tester, harness, onNext: () {});
    await tester.pumpAndSettle();

    expect(find.text('Topics are unavailable.'), findsOneWidget);
    fail = false;
    await tester.tap(find.text(l10n.actionRetry));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('interest-music')), findsOneWidget);
  });
}
