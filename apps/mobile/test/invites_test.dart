import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/features/auth/join_screen.dart';
import 'package:nexora_mobile/src/features/auth/register_screen.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'package:nexora_mobile/src/features/settings/invites_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/brand.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'support/harness.dart';

/// 22 characters of base64url: the shape the server mints.
const token = 'AbCdEfGhIjKlMnOpQrSt-_';

Map<String, Object?> invite(String id, {String status = 'ACTIVE', int? maxUses, int useCount = 0}) => {
      'id': id,
      'maxUses': maxUses,
      'useCount': useCount,
      'expiresAt': status == 'ACTIVE' ? '2030-01-01T00:00:00Z' : null,
      'revokedAt': status == 'REVOKED' ? '2026-01-02T00:00:00Z' : null,
      'createdAt': '2026-01-01T00:00:00Z',
      'status': status,
    };

http.Response problem(int status, String code, String message) => FakeBackend.json({
      'error': {'code': code, 'message': message},
    }, status);

void main() {
  group('invites screen', () {
    testWidgets('lists own links with status and use counts, refreshes, and revokes with a confirmation',
        (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/invites', (_) => {
              'items': [
                invite('i-1', maxUses: 5, useCount: 2),
                invite('i-2', status: 'EXHAUSTED', maxUses: 3, useCount: 3),
                invite('i-3', status: 'REVOKED', useCount: 1),
              ],
              'nextCursor': null,
            })
        ..on('DELETE', '/api/v1/invites/i-1', (_) => http.Response('', 204));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InvitesScreen());
      await tester.pumpAndSettle();

      expect(find.text(l10n.invitesUsesLimited(2, 5)), findsOneWidget);
      expect(find.text(l10n.invitesUsesLimited(3, 3)), findsOneWidget);
      expect(find.text(l10n.invitesUsesUnlimited(1)), findsOneWidget);
      expect(find.text(l10n.invitesStatusActive), findsOneWidget);
      expect(find.text(l10n.invitesStatusExhausted), findsOneWidget);
      expect(find.text(l10n.invitesStatusRevoked), findsOneWidget);
      // Only the live link offers Revoke: the route is idempotent, so on a dead one it would change nothing.
      expect(find.widgetWithText(OutlinedButton, l10n.invitesRevoke), findsOneWidget);

      // Pull to refresh reloads from the first page.
      await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
      await tester.pumpAndSettle();
      expect(harness.backend.calls('GET', '/api/v1/invites'), hasLength(2));
      expect(harness.backend.calls('GET', '/api/v1/invites').last.url.queryParameters['cursor'], isNull);

      await tester.tap(find.widgetWithText(OutlinedButton, l10n.invitesRevoke));
      await tester.pumpAndSettle();
      expect(find.text(l10n.invitesRevokeTitle), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, l10n.invitesRevoke));
      await tester.pumpAndSettle();

      expect(harness.backend.calls('DELETE', '/api/v1/invites/i-1'), hasLength(1));
      expect(find.text(l10n.invitesRevoked), findsOneWidget);
      expect(find.text(l10n.invitesStatusRevoked), findsNWidgets(2));
      expect(find.widgetWithText(OutlinedButton, l10n.invitesRevoke), findsNothing);
    });

    testWidgets('pages on the cursor the server returned', (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/invites', (request) {
        final cursor = request.url.queryParameters['cursor'];
        if (cursor == null) {
          return {
            'items': [for (var i = 0; i < 12; i++) invite('a-$i', maxUses: 10)],
            'nextCursor': 'c-2',
          };
        }
        return {
          'items': [invite('b-0', maxUses: 7, useCount: 4)],
          'nextCursor': null,
        };
      });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InvitesScreen());
      await tester.pumpAndSettle();

      await tester.drag(find.byType(ListView), const Offset(0, -3000));
      await tester.pumpAndSettle();
      final calls = harness.backend.calls('GET', '/api/v1/invites');
      expect(calls.map((r) => r.url.queryParameters['cursor']), [null, 'c-2']);
      expect(find.text(l10n.invitesUsesLimited(4, 7)), findsOneWidget);
    });

    testWidgets('creates a link with max uses and expiry, and shows it once with copy and share',
        (tester) async {
      final harness = TestHarness();
      final shared = <Uri>[];
      final original = SystemShare.shareUri;
      SystemShare.shareUri = (uri, {subject, origin}) async {
        shared.add(uri);
        return SystemShareOutcome.shared;
      };
      addTearDown(() => SystemShare.shareUri = original);
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String?;
        return null;
      });
      addTearDown(() =>
          tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));

      harness.backend
        ..on('GET', '/api/v1/invites', (_) => {'items': <Object>[], 'nextCursor': null})
        ..on('POST', '/api/v1/invites', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          return FakeBackend.json({
            'token': token,
            'invite': invite('i-new', maxUses: body['maxUses'] as int?),
          }, 201);
        });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InvitesScreen());
      await tester.pumpAndSettle();
      expect(find.text(l10n.invitesEmptyTitle), findsOneWidget);

      await tester.tap(find.text(l10n.invitesCreate));
      await tester.pumpAndSettle();

      // Out of range is refused in the sheet, before a request.
      await tester.enterText(find.widgetWithText(TextField, l10n.invitesMaxUsesLabel), '1001');
      await tester.tap(find.text(l10n.invitesCreateAction));
      await tester.pumpAndSettle();
      expect(find.text(l10n.invitesMaxUsesInvalid), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/invites'), isEmpty);

      await tester.enterText(find.widgetWithText(TextField, l10n.invitesMaxUsesLabel), '5');
      await tester.tap(find.text(l10n.invitesExpiryNever));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.invitesExpiryWeek).last);
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.invitesCreateAction));
      await tester.pumpAndSettle();

      final body = jsonDecode(harness.backend.calls('POST', '/api/v1/invites').single.body) as Map;
      expect(body['maxUses'], 5);
      final expiresAt = DateTime.parse(body['expiresAt'] as String);
      expect(expiresAt.difference(DateTime.now()).inHours, inInclusiveRange(167, 168));

      // The one time the link is shown. Not dismissed by a tap outside it.
      final link = 'https://nexora.app/join/$token';
      expect(find.text(l10n.invitesCreatedTitle), findsOneWidget);
      expect(find.byWidgetPredicate((w) => w is SelectableText && w.data == link), findsOneWidget);
      await tester.tapAt(const Offset(5, 5));
      await tester.pumpAndSettle();
      expect(find.text(l10n.invitesCreatedTitle), findsOneWidget);

      await tester.tap(find.text(l10n.actionCopyLink));
      await tester.pumpAndSettle();
      expect(copied, link);
      await tester.tap(find.text(l10n.actionShare));
      await tester.pumpAndSettle();
      expect(shared, [Uri.parse(link)]);

      await tester.tap(find.text(l10n.actionDone));
      await tester.pumpAndSettle();
      expect(find.text(l10n.invitesCreatedTitle), findsNothing);
      // The new link heads the list, without its token.
      expect(find.text(l10n.invitesUsesLimited(0, 5)), findsOneWidget);
      expect(find.textContaining(token), findsNothing);
    });

    testWidgets('a 429 on create says the daily limit was reached', (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/invites', (_) => {'items': <Object>[], 'nextCursor': null})
        ..on('POST', '/api/v1/invites',
            (_) => problem(429, 'RATE_LIMITED', "You're doing that a lot. Please try again shortly."));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InvitesScreen());
      await tester.pumpAndSettle();

      await tester.tap(find.text(l10n.invitesCreate));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.invitesCreateAction));
      await tester.pumpAndSettle();

      expect(jsonDecode(harness.backend.calls('POST', '/api/v1/invites').single.body), isEmpty);
      expect(find.text(l10n.invitesRateLimited), findsOneWidget);
      expect(find.text(l10n.invitesCreatedTitle), findsNothing);
    });
  });

  group('join screen', () {
    testWidgets('shows who invited you and carries the token to registration', (tester) async {
      final harness = TestHarness(signedIn: false);
      harness.backend.on('GET', '/api/v1/invites/*',
          (_) => {'handle': 'asha', 'displayName': 'Asha', 'avatar': null});
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const JoinScreen(token: token));
      await tester.pumpAndSettle();

      expect(harness.backend.calls('GET', '/api/v1/invites/$token'), hasLength(1));
      expect(find.text(l10n.joinInvitedBy('Asha', Brand.name)), findsOneWidget);
      expect(find.text('@asha'), findsOneWidget);

      await tester.tap(find.text(l10n.authCreateAccount));
      await tester.pumpAndSettle();
      expect(find.text('route:/register?invite=$token'), findsOneWidget);
    });

    testWidgets('a 404 is a friendly invalid-invite state that still offers sign-up', (tester) async {
      final harness = TestHarness(signedIn: false);
      harness.backend
          .on('GET', '/api/v1/invites/*', (_) => problem(404, 'NOT_FOUND', 'Not found.'));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const JoinScreen(token: token));
      await tester.pumpAndSettle();

      expect(find.text(l10n.joinInvalidTitle), findsOneWidget);
      expect(find.text('Not found.'), findsNothing);
      await tester.tap(find.text(l10n.authCreateAccount));
      await tester.pumpAndSettle();
      // Without the dead token.
      expect(find.text('route:/register'), findsOneWidget);
    });

    testWidgets('a malformed token is invalid without a request', (tester) async {
      final harness = TestHarness(signedIn: false);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const JoinScreen(token: 'not a token!'));
      await tester.pumpAndSettle();

      expect(find.text(l10n.joinInvalidTitle), findsOneWidget);
      expect(harness.backend.calls('GET', '/api/v1/invites/*'), isEmpty);
    });

    testWidgets('a 429 says so and offers a retry', (tester) async {
      final harness = TestHarness(signedIn: false);
      harness.backend.on('GET', '/api/v1/invites/*',
          (_) => problem(429, 'RATE_LIMITED', "You're doing that a lot. Please try again shortly."));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const JoinScreen(token: token));
      await tester.pumpAndSettle();

      expect(find.text(l10n.joinRateLimited), findsOneWidget);
      harness.backend.on('GET', '/api/v1/invites/*', (_) => {'displayName': 'Asha'});
      await tester.tap(find.text(l10n.actionRetry));
      await tester.pumpAndSettle();
      expect(find.text(l10n.joinInvitedBy('Asha', Brand.name)), findsOneWidget);
      // No handle: the profile is not public, so none is shown.
      expect(find.textContaining('@'), findsNothing);
    });

    testWidgets('signed in, it says the link is for new accounts and offers the profile', (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/invites/*',
          (_) => {'handle': 'asha', 'displayName': 'Asha', 'avatar': null});
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const JoinScreen(token: token));
      await tester.pumpAndSettle();

      expect(find.text(l10n.joinSignedInTitle), findsOneWidget);
      expect(find.text(l10n.authCreateAccount), findsNothing);
      await tester.tap(find.text(l10n.joinViewProfile));
      await tester.pumpAndSettle();
      expect(find.text('route:/u/asha'), findsOneWidget);
    });

    testWidgets('the /join/:token deep link is reachable signed out', (tester) async {
      final harness = TestHarness(signedIn: false);
      harness.backend.on('GET', '/api/v1/invites/*', (_) => {'displayName': 'Asha'});
      await harness.boot();
      final router = buildRouter(harness.services);
      addTearDown(router.dispose);
      await tester.pumpWidget(NexoraScope(
        services: harness.services,
        child: MaterialApp.router(
          theme: nexoraLightTheme,
          localizationsDelegates: const [
            L10n.delegate,
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          supportedLocales: L10n.supportedLocales,
          routerConfig: router,
        ),
      ));
      router.go('/join/$token');
      await tester.pumpAndSettle();

      expect(find.byType(JoinScreen), findsOneWidget);
      final l10n = await english();
      await tester.tap(find.text(l10n.authCreateAccount));
      await tester.pumpAndSettle();
      final register = tester.widget<RegisterScreen>(find.byType(RegisterScreen));
      expect(register.inviteToken, token);
    });
  });

  testWidgets('registration sends the invite token', (tester) async {
    final harness = TestHarness(signedIn: false);
    harness.backend.on('POST', '/api/v1/auth/register',
        (_) => FakeBackend.json({'destinationHint': 'a***@example.com', 'channel': 'email'}, 202));
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const RegisterScreen(inviteToken: token));
    await tester.pumpAndSettle();
    expect(find.text(l10n.registerScreenInvited), findsOneWidget);

    await tester.enterText(find.widgetWithText(TextField, l10n.registerScreenName), 'Ravi');
    await tester.enterText(find.widgetWithText(TextField, l10n.registerScreenUsername), 'ravi');
    await tester.enterText(find.widgetWithText(TextField, l10n.registerScreenEmail), 'ravi@example.com');
    await tester.enterText(find.widgetWithText(TextField, l10n.authPassword), 'a long passphrase here');
    await tester.tap(find.text(l10n.registerScreenTapToChoose));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.widgetWithText(FilledButton, l10n.authCreateAccount));
    await tester.tap(find.widgetWithText(FilledButton, l10n.authCreateAccount));
    await tester.pumpAndSettle();

    final body = jsonDecode(harness.backend.calls('POST', '/api/v1/auth/register').single.body) as Map;
    expect(body['inviteToken'], token);
    expect(body['handle'], 'ravi');
    expect(find.textContaining('route:/verify'), findsOneWidget);
  });

  testWidgets('INVITE_ACCEPTED opens the new account\'s profile', (tester) async {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/notifications', (_) => {
            'items': [
              {
                'id': 'n1',
                'category': 'INVITE_ACCEPTED',
                'actorId': 'u-ravi',
                'targetType': 'USER',
                'targetId': 'u-ravi',
                'read': false,
                'createdAt': DateTime.now().toUtc().toIso8601String(),
              },
            ],
          })
      ..on('GET', '/api/v1/users/summaries', (_) => [
            {'userId': 'u-ravi', 'handle': 'ravi', 'displayName': 'Ravi'},
          ]);
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const NotificationsScreen());
    await tester.pumpAndSettle();

    await tester.tap(find.text(l10n.notificationInviteAccepted('Ravi')));
    await tester.pumpAndSettle();
    expect(find.text('route:/u/u-ravi'), findsOneWidget);
  });
}
