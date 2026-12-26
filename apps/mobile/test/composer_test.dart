import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';

import 'support/harness.dart';

Future<TestHarness> ready({List<String>? imageTypes}) async {
  final harness = TestHarness();
  if (imageTypes != null) {
    harness.backend.on('GET', '/api/v1/meta/config', (_) => {'allowedImageTypes': imageTypes});
  }
  harness.backend
    ..on('GET', '/api/v1/search/users/suggest', (request) => {
          'results': [
            if ('priya'.startsWith(request.url.queryParameters['q']!.toLowerCase()))
              {'id': 'u-priya', 'type': 'USER', 'title': 'Priya Sharma', 'handle': 'priya'},
          ],
        })
    ..on('GET', '/api/v1/search/hashtags', (_) => {
          'results': [
            {'id': 'flutter', 'type': 'HASHTAG', 'title': '#flutter'},
          ],
        });
  await harness.boot();
  return harness;
}

TextField bodyField(WidgetTester tester) => tester.widget<TextField>(find.byType(TextField).first);

void main() {
  testWidgets('@mention suggestions come from /search/users/suggest and complete the handle', (tester) async {
    final harness = await ready();
    await pumpScreen(tester, harness, const ComposerScreen());
    await tester.enterText(find.byType(TextField).first, 'Hello @pri');
    // Debounced: nothing asked yet.
    await tester.pump(const Duration(milliseconds: 100));
    expect(harness.backend.calls('GET', '/api/v1/search/users/suggest'), isEmpty);
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump();

    final request = harness.backend.calls('GET', '/api/v1/search/users/suggest').single;
    expect(request.url.queryParameters['q'], 'pri');
    expect(find.byKey(const Key('composer-suggestions')), findsOneWidget);
    expect(find.text('@priya'), findsOneWidget);

    await tester.tap(find.text('Priya Sharma'));
    await tester.pump();
    expect(bodyField(tester).controller!.text, 'Hello @priya ');
    expect(find.byKey(const Key('composer-suggestions')), findsNothing);
  });

  testWidgets('#hashtag suggestions come from /search/hashtags', (tester) async {
    final harness = await ready();
    await pumpScreen(tester, harness, const ComposerScreen());
    await tester.enterText(find.byType(TextField).first, 'Learning #flu');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    expect(harness.backend.calls('GET', '/api/v1/search/hashtags').single.url.queryParameters['q'], 'flu');
    await tester.tap(find.text('#flutter'));
    await tester.pump();
    expect(bodyField(tester).controller!.text, 'Learning #flutter ');
  });

  testWidgets('a GIF button only when the server accepts image/gif', (tester) async {
    final l10n = await english();

    final withGif = await ready(imageTypes: ['image/jpeg', 'image/gif']);
    await pumpScreen(tester, withGif, const ComposerScreen());
    expect(find.byTooltip(l10n.composerAddGif), findsOneWidget);

    final withoutGif = await ready(imageTypes: ['image/jpeg', 'image/png']);
    await pumpScreen(tester, withoutGif, const ComposerScreen());
    await tester.pumpAndSettle();
    expect(find.byTooltip(l10n.composerAddGif), findsNothing);
  });

  testWidgets('offline, a text post goes to the outbox rather than being lost', (tester) async {
    final harness = await ready();
    // Pushed over a home, as the app does, because a queued post pops the composer.
    await pumpScreen(
      tester,
      harness,
      Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () => Navigator.of(context)
                .push(MaterialPageRoute<void>(builder: (_) => const ComposerScreen())),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final l10n = await english();
    harness.services.network.reportDevice(false);
    harness.backend.offline = true;
    await tester.enterText(find.byType(TextField).first, 'Written in a tunnel');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton, l10n.actionPost));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('POST','/api/v1/posts'),isEmpty);
    expect(harness.services.outbox.pendingPostCount, 1);
    expect(harness.services.outbox.entries.single.body, 'Written in a tunnel');
  });
}
