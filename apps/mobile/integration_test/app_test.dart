import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:nexora_mobile/src/features/auth/welcome_screen.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';

import '../test/support/harness.dart';

/// End-to-end flows through the real widget tree, router and service graph, with the network, the secure
/// store, push and connectivity replaced by the fakes in test/support. Runs on a device or emulator
/// (`flutter test integration_test`) and, because nothing here needs a platform channel, on the host
/// test runner too (`flutter test integration_test -d flutter-tester`).
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('boot: signed out lands on welcome; with a session, on the feed shell', (tester) async {
    final signedOut = TestHarness(signedIn: false);
    await bootApp(tester, signedOut);
    expect(find.byType(WelcomeScreen), findsOneWidget);

    final signedIn = TestHarness();
    signedIn.backend.on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null});
    await tester.pumpWidget(const SizedBox.shrink());
    await bootApp(tester, signedIn);
    expect(find.byType(HomeShell), findsOneWidget);
    expect(signedIn.backend.calls('GET', '/api/v1/users/me'), isNotEmpty);
  });

  testWidgets('compose: Create → mention autocomplete → Post sends the completed text', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null})
      ..on('GET', '/api/v1/search/users/suggest', (_) => {
            'results': [
              {'id': 'u-priya', 'type': 'USER', 'title': 'Priya Sharma', 'handle': 'priya'},
            ],
          })
      ..on('POST', '/api/v1/posts', (request) {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        return {
          'id': 'p-new',
          'authorId': 'u-me',
          'body': body['body'],
          'audience': body['audience'],
          'isOwn': true,
          'createdAt': DateTime.now().toUtc().toIso8601String(),
        };
      });
    await bootApp(tester, harness);
    final l10n = await english();

    await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(l10n.navCreate)));
    await tester.pumpAndSettle();
    expect(find.byType(ComposerScreen), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, 'Chai with @pri');
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    await tester.tap(find.text('Priya Sharma'));
    await tester.pump();
    await tester.enterText(find.byType(TextField).first, 'Chai with @priya tomorrow?');
    await tester.pump();

    await tester.tap(find.widgetWithText(FilledButton, l10n.actionPost));
    await tester.pumpAndSettle();

    final sent = jsonDecode(harness.backend.calls('POST', '/api/v1/posts').single.body) as Map<String, dynamic>;
    expect(sent['body'], 'Chai with @priya tomorrow?');
    expect(sent['audience'], 'PUBLIC');
    expect(find.byType(ComposerScreen), findsNothing);
    expect(find.text(l10n.composerPosted), findsOneWidget);
  });
}
