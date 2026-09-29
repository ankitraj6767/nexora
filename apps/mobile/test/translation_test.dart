import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/util/translation_rules.dart';

import 'support/harness.dart';

Post hindiPost({String language = 'hi'}) => Post.fromJson({
      'id': 'p-hi',
      'authorId': 'u-priya',
      'authorHandle': 'priya',
      'authorDisplayName': 'Priya',
      'body': 'नमस्ते दुनिया',
      'language': language,
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': false,
      'reactionCount': 0,
      'canReply': true,
    });

Future<TestHarness> harnessWith({required bool capability, bool automatic = false}) async {
  final harness = TestHarness();
  harness.backend.on('GET', '/api/v1/meta/config', (_) => {
        'capabilities': {'translation': capability},
        'translationProvider': capability ? 'deepl' : null,
      });
  harness.backend.on('GET', '/api/v1/users/me/preferences', (_) => {
        'locale': 'en-IN',
        'timezone': 'Asia/Kolkata',
        'region': 'IN',
        'contentLanguages': ['en'],
        'translateAutomatically': automatic,
      });
  harness.backend.on('POST', '/api/v1/translations', (_) => {
        'text': 'Hello world',
        'sourceLanguage': 'hi',
        'targetLanguage': 'en',
        'provider': 'deepl',
      });
  await harness.boot();
  return harness;
}

Future<void> pumpPost(WidgetTester tester, TestHarness harness, Post post) async {
  await pumpScreen(tester, harness, Scaffold(body: SingleChildScrollView(child: PostCard(post: post))));
  await tester.pumpAndSettle();
}

void main() {
  group('rules', () {
    test('reading languages prefer content languages, then the account language', () {
      expect(readingLanguages(['hi', 'en-GB', 'EN'], 'ta'), ['hi', 'en']);
      expect(readingLanguages(const [], 'hi-IN'), ['hi']);
      expect(readingLanguages(const [], null), isEmpty);
    });

    test('offered only for a known language the reader does not read', () {
      expect(offersTranslation('hi', ['en']), isTrue);
      expect(offersTranslation('en-US', ['en']), isFalse);
      expect(offersTranslation(null, ['en']), isFalse);
      expect(offersTranslation('und', ['en']), isFalse);
      expect(offersTranslation('hi', const []), isFalse);
    });

    test('providers are named as themselves', () {
      expect(translationProviderName('deepl'), 'DeepL');
      expect(translationProviderName('google'), 'Google Translate');
      expect(translationProviderName('acme'), 'acme');
    });

    test('the automatic budget stops at its limit and bounds concurrency', () async {
      final budget = AutoTranslateBudget(limit: 3, concurrency: 1);
      var active = 0;
      var peak = 0;
      Future<int> task() async {
        active++;
        peak = active > peak ? active : peak;
        await Future<void>.delayed(const Duration(milliseconds: 2));
        active--;
        return 1;
      }

      final results = await Future.wait([budget.run(task), budget.run(task), budget.run(task), budget.run(task)]);
      expect(results, [1, 1, 1, null]);
      expect(peak, 1);
      expect(budget.remaining, 0);
    });
  });

  testWidgets('no provider: no translation control at all, and no request', (tester) async {
    final harness = await harnessWith(capability: false);
    await pumpPost(tester, harness, hindiPost());
    final l10n = await english();
    expect(find.text(l10n.translationSee), findsNothing);
    expect(harness.backend.calls('POST', '/api/v1/translations'), isEmpty);
  });

  testWidgets('a post in a language the reader reads offers nothing', (tester) async {
    final harness = await harnessWith(capability: true);
    await pumpPost(tester, harness, hindiPost(language: 'en'));
    final l10n = await english();
    expect(find.text(l10n.translationSee), findsNothing);
  });

  testWidgets('See translation fetches, labels the provider, and toggles back', (tester) async {
    final harness = await harnessWith(capability: true);
    await pumpPost(tester, harness, hindiPost());
    final l10n = await english();

    await tester.tap(find.text(l10n.translationSee));
    await tester.pumpAndSettle();

    final calls = harness.backend.calls('POST', '/api/v1/translations');
    expect(calls, hasLength(1));
    expect(jsonDecode(calls.single.body), {'targetType': 'POST', 'targetId': 'p-hi'});
    expect(find.text('Hello world'), findsOneWidget);
    expect(find.text(l10n.translationFromBy('हिन्दी', 'DeepL')), findsOneWidget);

    await tester.tap(find.text(l10n.translationSeeOriginal));
    await tester.pumpAndSettle();
    expect(find.text('Hello world'), findsNothing);
    // The second look is served from the session, not asked again.
    await tester.tap(find.text(l10n.translationSee));
    await tester.pumpAndSettle();
    expect(find.text('Hello world'), findsOneWidget);
    expect(harness.backend.calls('POST', '/api/v1/translations'), hasLength(1));
  });

  testWidgets('a failure shows the reason and a retry', (tester) async {
    final harness = await harnessWith(capability: true);
    harness.backend.on(
      'POST',
      '/api/v1/translations',
      (_) => FakeBackend.json(
          {'error': {'code': 'DEPENDENCY_UNAVAILABLE', 'message': 'Translation isn’t responding right now.'}}, 503),
    );
    await pumpPost(tester, harness, hindiPost());
    final l10n = await english();

    await tester.tap(find.text(l10n.translationSee));
    await tester.pumpAndSettle();
    expect(find.text(l10n.actionRetry), findsOneWidget);
    expect(find.text('Hello world'), findsNothing);
  });

  testWidgets('automatic translation fetches without a tap', (tester) async {
    final harness = await harnessWith(capability: true, automatic: true);
    await pumpPost(tester, harness, hindiPost());
    expect(harness.backend.calls('POST', '/api/v1/translations'), hasLength(1));
    expect(find.text('Hello world'), findsOneWidget);
  });
}
