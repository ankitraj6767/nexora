import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/auth/welcome_screen.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'package:nexora_mobile/src/widgets/count_badge.dart';

import 'support/harness.dart';

Map<String, Object?> post(String id, {String body = 'Hello from the feed', bool isOwn = false}) => {
      'id': id,
      'authorId': isOwn ? 'u-me' : 'u-priya',
      'authorHandle': isOwn ? 'ankit' : 'priya',
      'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
      'body': body,
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': isOwn,
      'canReply': true,
    };

void main() {
  testWidgets('signed out lands on /welcome, which leads to sign-in and sign-up', (tester) async {
    final harness = TestHarness(signedIn: false);
    await bootApp(tester, harness);
    expect(find.byType(WelcomeScreen), findsOneWidget);
    final l10n = await english();
    expect(find.text(l10n.welcomeCreateAccount), findsOneWidget);
    expect(find.text(l10n.welcomeSignIn), findsOneWidget);

    await tester.tap(find.text(l10n.welcomeSignIn));
    await tester.pumpAndSettle();
    // /login is an auth route, so the signed-out redirect leaves it alone.
    expect(find.byType(WelcomeScreen), findsNothing);
  });

  testWidgets('signed in: five destinations, Create opens the composer, bell carries the badge',
      (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/feed', (_) => {'items': [post('p1')], 'nextCursor': null})
      ..on('GET', '/api/v1/notifications/unread-count', (_) => {'unread': 3})
      ..on('GET', '/api/v1/conversations/unread-count', (_) => {'conversations': 2})
      ..on('GET', '/api/v1/notifications', (_) => {'items': <Object>[]});
    await bootApp(tester, harness);
    final l10n = await english();

    expect(find.byType(HomeShell), findsOneWidget);
    final bar = find.byType(NavigationBar);
    for (final label in [l10n.navHome, l10n.navDiscover, l10n.navCreate, l10n.navMessages, l10n.navProfile]) {
      expect(find.descendant(of: bar, matching: find.text(label)), findsOneWidget, reason: label);
    }
    // Notifications are no longer a tab.
    expect(find.descendant(of: bar, matching: find.text(l10n.navActivity)), findsNothing);

    // The bell's badge and the Messages tab's badge come from one shared BadgeCounts.
    expect(find.descendant(of: find.byType(NotificationBell), matching: find.text('3')), findsOneWidget);
    expect(find.descendant(of: bar, matching: find.byType(CountBadge)), findsWidgets);
    expect(harness.services.badges.unreadMessages, 2);

    harness.backend.on(
      'GET',
      '/api/v1/notifications/unread-count',
      (_) => FakeBackend.json({'error': {'code': 'DEPENDENCY_UNAVAILABLE'}}, 503),
    );
    await harness.services.badges.refresh();
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byType(NotificationBell), matching: find.text('3')), findsOneWidget);

    // Create is intercepted and pushes the composer rather than switching branch.
    await tester.tap(find.descendant(of: bar, matching: find.text(l10n.navCreate)));
    await tester.pumpAndSettle();
    expect(find.byType(ComposerScreen), findsOneWidget);
    await tester.tap(find.byTooltip(l10n.actionClose));
    await tester.pumpAndSettle();
    expect(find.byType(ComposerScreen), findsNothing);

    // The bell opens /activity as a pushed route.
    await tester.tap(find.byType(NotificationBell));
    await tester.pumpAndSettle();
    expect(find.byType(NotificationsScreen), findsOneWidget);

    // Sign-in re-registered push silently: nobody is asked for permission cold.
    expect(harness.push.prompts, everyElement(isFalse));
  });

  testWidgets('a tapped push with an unplaceable path deep-links to /activity', (tester) async {
    final harness = TestHarness();
    harness.backend.on('GET', '/api/v1/notifications', (_) => {'items': <Object>[]});
    await bootApp(tester, harness);
    harness.push.tap('/something/unknown');
    await tester.pumpAndSettle();
    expect(find.byType(NotificationsScreen), findsOneWidget);
  });
}
