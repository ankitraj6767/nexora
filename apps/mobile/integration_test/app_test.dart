import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:integration_test/integration_test.dart';
import 'package:nexora_mobile/src/features/auth/welcome_screen.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/message_requests_screen.dart';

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

  // The backend contract returns either a new-device challenge or an MFA
  // challenge, not both at once. Exercise each actual branch of the router.
  for (final deviceChallenge in [true, false]) {
    final challengeName = deviceChallenge ? 'new-device verification' : 'MFA';
    testWidgets('sign-in: $challengeName rejects an incorrect code and protects the shell', (tester) async {
      final harness = TestHarness(signedIn: false);
      final challengeEndpoint = deviceChallenge
          ? '/api/v1/auth/login/device/verify'
          : '/api/v1/auth/mfa';
      final ticketField = deviceChallenge ? 'deviceTicket' : 'mfaTicket';
      const access = 'synthetic-integration-access';
      const refresh = 'synthetic-integration-refresh';
      harness.backend
        ..on('POST', '/api/v1/auth/login', (request) {
          expect(request.headers.containsKey('Authorization'), isFalse);
          expect(jsonDecode(request.body), {
            'identifier': 'tester@example.invalid',
            'password': 'synthetic-password',
          });
          return deviceChallenge
              ? {
                  'status': 'DEVICE_VERIFICATION_REQUIRED',
                  'deviceVerification': {
                    'deviceTicket': 'synthetic-device-ticket',
                    'channel': 'EMAIL',
                    'destinationHint': 't***@example.invalid',
                  },
                }
              : {
                  'status': 'MFA_REQUIRED',
                  'mfa': {
                    'mfaTicket': 'synthetic-mfa-ticket',
                    'methods': ['totp'],
                  },
                };
        })
        ..on('POST', challengeEndpoint, (request) {
          expect(request.headers.containsKey('Authorization'), isFalse);
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body[ticketField], deviceChallenge ? 'synthetic-device-ticket' : 'synthetic-mfa-ticket');
          if (body['code'] != '123456') {
            return FakeBackend.json({
              'error': {'code': 'OTP_INVALID', 'message': 'Incorrect test code.'},
            }, 401);
          }
          return {
            'status': 'AUTHENTICATED',
            'tokens': {'accessToken': access, 'refreshToken': refresh},
          };
        })
        ..on('GET', '/api/v1/users/me', (request) {
          expect(request.headers['Authorization'], 'Bearer $access');
          return {...viewerProfile, 'displayName': 'Synthetic integration account'};
        })
        ..on('GET', '/api/v1/feed', (_) => {'items': <Object>[], 'nextCursor': null})
        ..on('GET', '/api/v1/posts/by/u-me', (_) => <Object>[])
        ..on('POST', '/api/v1/auth/logout', (request) {
          expect(request.headers['Authorization'], 'Bearer $access');
          return FakeBackend.json(null, 204);
        });
      final l10n = await english();
      await bootApp(tester, harness);

      await tester.tap(find.widgetWithText(OutlinedButton, l10n.welcomeSignIn));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField).at(0), 'tester@example.invalid');
      await tester.enterText(find.byType(TextField).at(1), 'synthetic-password');
      await tester.tap(find.widgetWithText(FilledButton, l10n.loginScreenContinue));
      await tester.pumpAndSettle();

      final code = deviceChallenge ? find.byKey(const Key('device-code')) : find.byType(TextField);
      expect(code, findsOneWidget);
      expect(find.byType(HomeShell), findsNothing);
      expect(harness.backend.calls('GET', '/api/v1/users/me'), isEmpty);
      expect(harness.storage.containsKey('nx_access_token'), isFalse);

      await tester.enterText(code, '000000');
      await tester.tap(find.widgetWithText(FilledButton, l10n.loginScreenVerify));
      await tester.pumpAndSettle();
      expect(find.text('Incorrect test code.'), findsOneWidget);
      expect(find.byType(HomeShell), findsNothing);
      expect(harness.storage.containsKey('nx_access_token'), isFalse);

      await tester.enterText(code, '123456');
      await tester.tap(find.widgetWithText(FilledButton, l10n.loginScreenVerify));
      await tester.pumpAndSettle();

      expect(find.byType(HomeShell), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/auth/login'), hasLength(1));
      expect(harness.backend.calls('POST', challengeEndpoint), hasLength(2));
      expect(harness.backend.calls('GET', '/api/v1/users/me'), hasLength(1));
      expect(harness.storage['nx_access_token'], access);
      expect(harness.storage['nx_refresh_token'], refresh);

      // Sign out through the real shell/profile route and confirmation, not
      // by calling the session controller directly from the test.
      await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(l10n.navProfile)));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.more_horiz));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(ListTile, l10n.actionSignOut));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(TextButton, l10n.actionSignOut));
      await tester.pumpAndSettle();

      expect(find.byType(WelcomeScreen), findsOneWidget);
      expect(find.byType(HomeShell), findsNothing);
      expect(harness.backend.calls('POST', '/api/v1/auth/logout'), hasLength(1));
      expect(harness.storage.containsKey('nx_access_token'), isFalse);
      expect(harness.storage.containsKey('nx_refresh_token'), isFalse);
      expect(harness.storage.containsKey('nx_cached_profile'), isFalse);
    });
  }

  testWidgets('feed: report and explicit block are separate confirmed actions', (tester) async {
    const reportedPost = '00000000-0000-4000-8000-000000000021';
    const reportAuthor = '00000000-0000-4000-8000-000000000022';
    const blockedPost = '00000000-0000-4000-8000-000000000023';
    const blockedAuthor = '00000000-0000-4000-8000-000000000024';
    const reportText = 'Synthetic fixture to report';
    const blockText = 'Synthetic fixture from account to block';
    final harness = TestHarness();
    Map<String, Object?> post(String id, String author, String body) => {
      'id': id,
      'authorId': author,
      'authorHandle': 'synthetic-author-$id',
      'authorDisplayName': 'Synthetic author',
      'body': body,
      'audience': 'PUBLIC',
      'createdAt': '2026-12-12T09:07:06Z',
      'canReply': true,
    };
    harness.backend
      ..on('GET', '/api/v1/feed', (_) => {
        'kind': 'HOME',
        'items': [
          post(reportedPost, reportAuthor, reportText),
          post(blockedPost, blockedAuthor, blockText),
        ],
        'nextCursor': null,
      })
      ..on('GET', '/api/v1/reports/reasons', (_) => [
        {'reason': 'SPAM', 'isCatchAll': false},
      ])
      ..on('POST', '/api/v1/reports', (request) {
        expect(request.headers['Authorization'], 'Bearer access');
        return FakeBackend.json({
          'reportId': '00000000-0000-4000-8000-000000000025',
          'caseId': '00000000-0000-4000-8000-000000000026',
          'severity': 5,
          'escalated': false,
          'contentLimited': false,
        }, 201);
      })
      ..on('POST', '/api/v1/graph/blocks/$blockedAuthor', (request) {
        expect(request.headers['Authorization'], 'Bearer access');
        return http.Response('', 204);
      });
    await bootApp(tester, harness);
    await tester.pumpAndSettle();
    final labels = await english();

    Future<void> menuFor(String text) async {
      final card = find.ancestor(of: find.text(text), matching: find.byType(PostCard));
      await tester.ensureVisible(card);
      await tester.tap(find.descendant(of: card, matching: find.byTooltip(labels.postMoreOptions)));
      await tester.pumpAndSettle();
    }

    await menuFor(reportText);
    await tester.ensureVisible(find.text(labels.actionReport));
    await tester.pumpAndSettle();
    await tester.tap(find.text(labels.actionReport));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Spam'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Spam'));
    await tester.pumpAndSettle();
    await tester.tap(find.text(labels.reportSheetSubmit));
    await tester.pumpAndSettle();

    expect(harness.backend.calls('POST', '/api/v1/reports'), hasLength(1));
    expect(jsonDecode(harness.backend.calls('POST', '/api/v1/reports').single.body), {
      'targetType': 'POST',
      'targetId': reportedPost,
      'reason': 'SPAM',
      'sourceSurface': 'FEED',
    });
    expect(harness.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
    expect(find.text(reportText), findsNothing);

    await menuFor(blockText);
    await tester.ensureVisible(find.text(labels.postMenuBlock('Synthetic author')));
    await tester.pumpAndSettle();
    await tester.tap(find.text(labels.postMenuBlock('Synthetic author')));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
    await tester.tap(find.descendant(
      of: find.byType(AlertDialog),
      matching: find.widgetWithText(TextButton, labels.actionCancel),
    ));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
    expect(find.text(blockText), findsOneWidget);

    await menuFor(blockText);
    await tester.ensureVisible(find.text(labels.postMenuBlock('Synthetic author')));
    await tester.pumpAndSettle();
    await tester.tap(find.text(labels.postMenuBlock('Synthetic author')));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(
      of: find.byType(AlertDialog),
      matching: find.widgetWithText(TextButton, labels.actionBlock),
    ));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('POST', '/api/v1/graph/blocks/$blockedAuthor'), hasLength(1));
    expect(harness.backend.calls('POST', '/api/v1/reports'), hasLength(1));
    expect(find.text(blockText), findsNothing);
  });

  testWidgets(
    'messages: incoming request is separate and exact acceptance opens its conversation',
    (tester) async {
      const requestId = '00000000-0000-4000-8000-000000000091';
      const conversationId = '00000000-0000-4000-8000-000000000092';
      const senderId = '00000000-0000-4000-8000-000000000093';
      const held = 'Synthetic held message backlog';
      final message = {
        'id': '00000000-0000-4000-8000-000000000094',
        'conversationId': conversationId,
        'senderId': senderId,
        'senderHandle': 'fixture-sender',
        'senderDisplayName': 'Fixture sender',
        'body': held,
        'kind': 'TEXT',
        'deletedForEveryone': false,
        'editedFlag': false,
        'pendingReview': false,
        'fromBlockedAccount': false,
        'media': <Object>[],
        'attachments': <Object>[],
        'readBy': <Object>[],
        'reactionCount': 0,
        'forwarded': false,
        'sentAt': '2026-12-01T00:00:00Z',
      };
      Map<String, Object?> conversation(String state) => {
        'id': conversationId,
        'type': 'DIRECT',
        'participants': [
          {'userId': 'u-me', 'handle': 'viewer', 'left': false},
          {
            'userId': senderId,
            'handle': 'fixture-sender',
            'displayName': 'Fixture sender',
            'left': false,
          },
        ],
        'request': {'requestId': requestId, 'state': state, 'incoming': true},
        'lastMessage': message,
        'unreadCount': 1,
        'unreadCapped': false,
        'createdAt': '2026-12-01T00:00:00Z',
        'lastMessageAt': '2026-12-01T00:00:00Z',
        'readOnly': false,
      };
      var accepted = false;
      var historyBeforeAccept = false;
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          '/api/v1/feed',
          (_) => {'items': <Object>[], 'nextCursor': null},
        )
        ..on(
          'GET',
          '/api/v1/conversations',
          (_) => [conversation(accepted ? 'ACCEPTED' : 'PENDING')],
        )
        ..on(
          'GET',
          '/api/v1/message-requests/count',
          (_) => {'pending': accepted ? 0 : 1},
        )
        ..on(
          'GET',
          '/api/v1/message-requests',
          (_) => accepted ? <Object>[] : [conversation('PENDING')],
        )
        ..on('POST', '/api/v1/message-requests/$requestId/accept', (request) {
          expect(request.headers['Authorization'], 'Bearer access');
          accepted = true;
          return conversation('ACCEPTED');
        })
        ..on(
          'GET',
          '/api/v1/conversations/$conversationId',
          (_) => conversation(accepted ? 'ACCEPTED' : 'PENDING'),
        )
        ..on('GET', '/api/v1/conversations/$conversationId/messages', (_) {
          historyBeforeAccept |= !accepted;
          return [message];
        })
        ..on(
          'POST',
          '/api/v1/conversations/$conversationId/read',
          (_) => FakeBackend.json(null, 204),
        );
      await bootApp(tester, h);
      final words = await english();
      await tester.tap(
        find.descendant(
          of: find.byType(NavigationBar),
          matching: find.text(words.navMessages),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text(held), findsNothing);
      expect(find.text(words.messagesRequestsWaiting(1)), findsOneWidget);
      expect(
        h.backend.calls(
          'GET',
          '/api/v1/conversations/$conversationId/messages',
        ),
        isEmpty,
      );

      await tester.tap(find.byKey(const Key('message-requests-row')));
      await tester.pumpAndSettle();
      expect(find.byType(MessageRequestsScreen), findsOneWidget);
      expect(find.text(held), findsOneWidget);
      expect(
        h.backend.calls(
          'GET',
          '/api/v1/conversations/$conversationId/messages',
        ),
        isEmpty,
      );
      await tester.tap(find.widgetWithText(FilledButton, words.requestsAccept));
      await tester.pumpAndSettle();
      expect(find.byType(ConversationScreen), findsOneWidget);
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(historyBeforeAccept, isFalse);
      expect(find.text(held), findsOneWidget);
      expect(
        h.backend.calls('POST', '/api/v1/message-requests/$requestId/accept'),
        hasLength(1),
      );
      expect(
        h.backend.calls(
          'POST',
          '/api/v1/message-requests/$conversationId/accept',
        ),
        isEmpty,
      );
      expect(
        h.backend.calls(
          'GET',
          '/api/v1/conversations/$conversationId/messages',
        ),
        hasLength(1),
      );
    },
  );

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
        return FakeBackend.json({
          'id': '00000000-0000-4000-8000-000000000019',
          'authorId': 'u-me',
          'body': body['body'],
          'audience': body['audience'],
          'isOwn': true, 'state':'PUBLISHED','pendingApproval':false,
          'createdAt': DateTime.now().toUtc().toIso8601String(),
        },201);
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
