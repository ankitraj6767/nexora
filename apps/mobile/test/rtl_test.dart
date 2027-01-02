import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/auth/welcome_screen.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/features/settings/standing_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

/// Key screens pumped in Arabic, right to left. A layout that hardcodes left/right either overflows here
/// or puts the leading element on the wrong side; both are caught.
void main() {
  late L10n ar;
  setUpAll(() async => ar = await L10n.delegate.load(const Locale('ar')));

  TestHarness harness() {
    final h = TestHarness();
    h.backend
      ..on(
        'GET',
        '/api/v1/feed',
        (_) => {'items': <Object>[], 'nextCursor': null},
      )
      ..on(
        'GET',
        '/api/v1/account-status',
        (_) => {
          'inGoodStanding': true,
          'activeStrikes': 0,
          'activeStrikeWeight': 0,
          'restrictions': <Object>[],
          'notices': <Object>[],
        },
      )
      ..on('GET', '/api/v1/appeals', (_) => <Object>[])
      ..on('GET', '/api/v1/conversations', (_) => <Object>[])
      ..on(
        'GET',
        '/api/v1/conversations/c1',
        (_) => {'id': 'c1', 'type': 'DIRECT', 'participants': <Object>[]},
      )
      ..on(
        'GET',
        '/api/v1/conversations/c1/messages',
        (_) => {
          'items': [
            {
              'id': 'm1',
              'senderId': 'u-me',
              'body': 'مرحبا',
              'sentAt': '2026-01-01T00:00:00Z',
            },
            {
              'id': 'm2',
              'senderId': 'u-x',
              'body': 'أهلًا',
              'sentAt': '2026-01-01T00:01:00Z',
            },
          ],
        },
      )
      ..on(
        'GET',
        '/api/v1/posts/mine/page',
        (_) => {
          'items': <Object>[],
          'nextCursor': null,
          'totalCount': null,
          'empty': true,
        },
      );
    return h;
  }

  Future<void> pumpRtl(
    WidgetTester tester,
    TestHarness h,
    Widget screen,
  ) async {
    await pumpScreen(
      tester,
      h,
      screen,
      locale: const Locale('ar'),
      textDirection: TextDirection.rtl,
    );
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    final direction = Directionality.of(tester.element(find.byWidget(screen)));
    expect(direction, TextDirection.rtl);
  }

  testWidgets('welcome, in Arabic', (tester) async {
    final h = harness();
    await h.boot();
    await pumpRtl(tester, h, const WelcomeScreen());
    expect(find.text(ar.welcomeSignIn), findsOneWidget);
  });

  testWidgets(
    'the signed-in shell uses Arabic navigation labels, right to left',
    (tester) async {
      final h = harness();
      await h.services.settings.load();
      await h.services.settings.setLocale(const Locale('ar'));
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      final bar = find.byType(NavigationBar);
      for (final label in [
        ar.navHome,
        ar.navDiscover,
        ar.navCreate,
        ar.navMessages,
        ar.navProfile,
      ]) {
        expect(
          find.descendant(of: bar, matching: find.text(label)),
          findsOneWidget,
          reason: label,
        );
      }
      expect(Directionality.of(tester.element(bar)), TextDirection.rtl);
      // Home is the first destination, so in RTL it sits at the right-hand end.
      final home = tester.getCenter(
        find.descendant(of: bar, matching: find.text(ar.navHome)),
      );
      final profile = tester.getCenter(
        find.descendant(of: bar, matching: find.text(ar.navProfile)),
      );
      expect(home.dx, greaterThan(profile.dx));
    },
  );

  testWidgets('composer, in Arabic', (tester) async {
    final h = harness();
    await h.boot();
    await pumpRtl(tester, h, const ComposerScreen());
  });

  testWidgets('a post card, in Arabic', (tester) async {
    final h = harness();
    await h.boot();
    final post = Post.fromJson({
      'id': 'p1',
      'authorId': 'u-x',
      'authorDisplayName': 'سارة',
      'body':
          'منشور تجريبي طويل بما يكفي ليلتف على أكثر من سطر واحد في البطاقة',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'reactionCount': 4,
    });
    await pumpRtl(
      tester,
      h,
      Scaffold(
        body: SingleChildScrollView(child: PostCard(post: post)),
      ),
    );
    expect(find.text(ar.countReactions(4)), findsOneWidget);
  });

  testWidgets('inbox and a conversation, in Arabic', (tester) async {
    final h = harness();
    await h.boot();
    await pumpRtl(tester, h, const MessagesScreen());
    await pumpRtl(tester, h, const ConversationScreen(conversationId: 'c1'));
    // Own message on the end (left in RTL), the other person's on the start (right).
    final mine = tester.getCenter(find.text('مرحبا'));
    final theirs = tester.getCenter(find.text('أهلًا'));
    expect(mine.dx, lessThan(theirs.dx));
  });

  testWidgets('standing, profile and onboarding, in Arabic', (tester) async {
    final h = harness();
    await h.boot();
    await pumpRtl(tester, h, const StandingScreen());
    await pumpRtl(tester, h, const ProfileScreen());
    await pumpRtl(tester, h, const OnboardingScreen());
  });
}
