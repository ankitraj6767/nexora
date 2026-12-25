import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'package:nexora_mobile/src/models/gif.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/models/notification.dart';
import 'package:nexora_mobile/src/util/external_links.dart';
import 'package:nexora_mobile/src/widgets/gif_picker_sheet.dart';

import 'support/harness.dart';

/// Task C on mobile: a group message from a blocked account collapses behind Show; GIFs go into a message
/// through the post composer's import; event discussion rows name the event and the group; links that leave
/// the app are opened only for http(s), tel and mailto.
void main() {
  Map<String, Object?> message(String id, {required String sender, String body = 'hello', bool blocked = false}) =>
      {
        'id': id,
        'conversationId': 'g1',
        'senderId': sender,
        'senderHandle': sender,
        'senderDisplayName': sender,
        'body': body,
        'sentAt': '2025-01-01T10:00:00Z',
        'kind': 'TEXT',
        'fromBlockedAccount': blocked,
      };

  group('Message.fromBlockedAccount', () {
    test('parses the flag, and an older server that omits it reads as false', () {
      expect(Message.fromJson(message('m1', sender: 'u-x', blocked: true)).fromBlockedAccount, isTrue);
      final legacy = Map<String, Object?>.of(message('m2', sender: 'u-x'))..remove('fromBlockedAccount');
      expect(Message.fromJson(legacy).fromBlockedAccount, isFalse);
    });

    test('collapses only somebody else’s live, non-system message', () {
      Message parse(Map<String, Object?> json) => Message.fromJson(json);
      expect(parse(message('m1', sender: 'u-x', blocked: true)).collapsesAsBlocked(viewerId: 'u-me'), isTrue);
      expect(parse(message('m1', sender: 'u-me', blocked: true)).collapsesAsBlocked(viewerId: 'u-me'), isFalse);
      expect(parse(message('m1', sender: 'u-x')).collapsesAsBlocked(viewerId: 'u-me'), isFalse);
      expect(
        parse({...message('m1', sender: 'u-x', blocked: true), 'deletedForEveryone': true})
            .collapsesAsBlocked(viewerId: 'u-me'),
        isFalse,
      );
      expect(
        parse({...message('m1', sender: 'u-x', blocked: true), 'kind': 'SYSTEM'}).collapsesAsBlocked(viewerId: 'u-me'),
        isFalse,
      );
    });
  });

  TestHarness groupHarness({List<Map<String, Object?>> history = const [], Map<String, Object?>? config}) {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/meta/config', (_) => config ?? const <String, Object?>{})
      ..on('GET', '/api/v1/conversations/g1', (_) => {
            'id': 'g1',
            'type': 'GROUP',
            'title': 'Weekend plans',
            'participants': [
              {'userId': 'u-me', 'handle': 'ankit'},
              {'userId': 'u-blocked', 'handle': 'blocked'},
              {'userId': 'u-friend', 'handle': 'friend'},
            ],
          })
      ..on('GET', '/api/v1/conversations/g1/messages', (_) => {'items': history})
      ..on('POST', '/api/v1/conversations/g1/read', (_) => const <String, Object?>{});
    return harness;
  }

  group('collapsed bubble', () {
    testWidgets('a blocked sender’s message is a label and Show, with no menu, until revealed', (tester) async {
      final harness = groupHarness(history: [
        message('m-blocked-1', sender: 'u-blocked', body: 'the hidden words', blocked: true),
        message('m-friend-1', sender: 'u-friend', body: 'see you there'),
      ]);
      await harness.boot();
      final l10n = await english();
      final semantics = tester.ensureSemantics();
      await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'g1'));
      await tester.pumpAndSettle();

      expect(find.text('see you there'), findsOneWidget);
      expect(find.text('the hidden words'), findsNothing);
      expect(find.text(l10n.messagesFromBlockedAccount), findsOneWidget);
      expect(find.bySemanticsLabel(l10n.messagesFromBlockedShowLabel), findsOneWidget);
      semantics.dispose();

      // No reply or report on a row nobody has read: a long press opens nothing.
      await tester.longPress(find.text(l10n.messagesFromBlockedAccount));
      await tester.pumpAndSettle();
      expect(find.text(l10n.actionReply), findsNothing);

      await tester.tap(find.byKey(const Key('blocked-message-show')));
      await tester.pumpAndSettle();
      expect(find.text('the hidden words'), findsOneWidget);
      expect(find.text(l10n.messagesFromBlockedAccount), findsNothing);

      // Revealed, it is an ordinary bubble with its menu.
      await tester.longPress(find.text('the hidden words'));
      await tester.pumpAndSettle();
      expect(find.text(l10n.actionReply), findsOneWidget);
    });

    testWidgets('the reveal lasts for the session: reopening the conversation keeps it shown', (tester) async {
      final harness = groupHarness(history: [
        message('m-blocked-2', sender: 'u-blocked', body: 'second hidden', blocked: true),
      ]);
      await harness.boot();
      await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'g1'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('blocked-message-show')));
      await tester.pumpAndSettle();
      expect(find.text('second hidden'), findsOneWidget);

      await pumpScreen(tester, harness, const SizedBox());
      await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'g1'));
      await tester.pumpAndSettle();
      expect(find.text('second hidden'), findsOneWidget);
    });
    testWidgets('a reveal belongs only to its original owner and session', (tester) async {
      final h = groupHarness(history: [
        message('m-blocked-scope', sender: 'u-blocked', body: 'one-off private reveal', blocked: true),
      ]);
      await h.boot();
      const screen = ConversationScreen(conversationId: 'g1');
      await pumpScreen(tester, h, screen);
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('blocked-message-show')));
      await tester.pumpAndSettle();
      expect(find.text('one-off private reveal'), findsOneWidget);

      await pumpScreen(tester, h, const SizedBox());
      await h.services.api.setTokens(const TokenPair(
        accessToken: 'replacement-fixture-access', refreshToken: 'replacement-fixture-refresh',
      ));
      await h.services.session.refreshProfile();
      await pumpScreen(tester, h, screen);
      await tester.pumpAndSettle();
      expect(find.text('one-off private reveal'), findsNothing);
      expect(find.byKey(const Key('blocked-message-show')), findsOneWidget);

      await tester.tap(find.byKey(const Key('blocked-message-show')));
      await tester.pumpAndSettle();
      expect(find.text('one-off private reveal'), findsOneWidget);
      await pumpScreen(tester, h, const SizedBox());
      h.backend.on('GET', '/api/v1/users/me', (_) => {
        ...viewerProfile, 'userId': 'other-fixture-viewer', 'handle': 'other-fixture',
      });
      await h.services.session.refreshProfile();
      await pumpScreen(tester, h, screen);
      await tester.pumpAndSettle();
      expect(find.text('one-off private reveal'), findsNothing);
      expect(find.byKey(const Key('blocked-message-show')), findsOneWidget);
    });
  });

  group('GIF attach', () {
    const gifConfig = {
      'allowedImageTypes': ['image/jpeg', 'image/png', 'image/gif'],
      'capabilities': {'gifSearch': true},
      'gifProvider': 'tenor',
    };
    const gif = GifResult(id: 'tenor-123', title: 'party', previewUrl: 'https://media.tenor.com/p.gif',
        previewWidth: 100, previewHeight: 100);

    TestHarness gifHarness() {
      final harness = groupHarness(config: gifConfig);
      harness.backend
        ..on('POST', '/api/v1/media/gifs/import', (_) => {
              'id': 'asset-gif',
              'kind': 'GIF',
              'status': 'READY',
              'mimeType': 'image/gif',
              'renditions': <Object>[],
            })
        ..on('POST', '/api/v1/conversations/g1/messages', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          return FakeBackend.json({
            'message': {
              ...message('11111111-1111-4111-8111-111111111111', sender: 'u-me', body: body['body'] as String? ?? ''),
              'kind': 'GIF',
              'clientId': body['clientId'],
              'media': [{'id': body['mediaAssetId'], 'kind': 'GIF', 'status': 'READY'}],
              'attachments': [{'id': body['mediaAssetId'], 'kind': 'GIF', 'status': 'READY'}],
            },
            'delivered': true,
          }, 201);
        });
      return harness;
    }

    testWidgets('a picked GIF is imported by id and sent as its own one-attachment message', (tester) async {
      final harness = gifHarness();
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        ConversationScreen(conversationId: 'g1', pickGif: (_) async => const GifPickResult(gif)),
      );
      await tester.pumpAndSettle();

      expect(find.byTooltip(l10n.composerAddGif), findsOneWidget);
      await tester.enterText(find.byType(TextField).last, 'this is us');
      await tester.tap(find.byKey(const Key('message-gif')));
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }

      final imports = harness.backend.calls('POST', '/api/v1/media/gifs/import');
      expect(imports, hasLength(1));
      expect((jsonDecode(imports.single.body) as Map<String, dynamic>)['providerId'], 'tenor-123');
      final sends = harness.backend.calls('POST', '/api/v1/conversations/g1/messages');
      expect(sends, hasLength(1));
      final sent = jsonDecode(sends.single.body) as Map<String, dynamic>;
      expect(sent['mediaAssetId'], 'asset-gif');
      expect(sent['body'], 'this is us', reason: 'the composer text is the caption, as for a photo');
      expect(sent.containsKey('mediaAssetIds'), isFalse, reason: 'one attachment per message from this client');
    });

    testWidgets('offline, a GIF is refused up front and nothing is queued', (tester) async {
      final harness = gifHarness();
      await harness.boot();
      final l10n = await english();
      var pickerOpened = false;
      await pumpScreen(
        tester,
        harness,
        ConversationScreen(
          conversationId: 'g1',
          pickGif: (_) async {
            pickerOpened = true;
            return const GifPickResult(gif);
          },
        ),
      );
      await tester.pumpAndSettle();
      harness.connectivity.set(false);
      await tester.pump();

      await tester.tap(find.byKey(const Key('message-gif')));
      await tester.pump();
      expect(find.text(l10n.messagesAttachmentNeedsConnection), findsOneWidget);
      expect(pickerOpened, isFalse);
      expect(harness.backend.calls('POST', '/api/v1/media/gifs/import'), isEmpty);
      expect(harness.services.outbox.pendingMessagesFor('g1'), isEmpty);
    });

    testWidgets('no GIF button when the server does not accept image/gif', (tester) async {
      final harness = groupHarness();
      await harness.boot();
      await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'g1'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('message-gif')), findsNothing);
    });
  });

  group('EVENT_DISCUSSION rows', () {
    AppNotification row({String? groupId = 'grp-1', String? targetId = 'ev-1', String targetType = 'EVENT'}) =>
        AppNotification(
          id: 'n1',
          category: 'EVENT_DISCUSSION',
          actorId: 'u-priya',
          groupId: groupId,
          targetType: targetType,
          targetId: targetId,
          read: false,
          createdAt: DateTime.utc(2025),
        );

    test('names the event, counts the others, and falls back without a title', () async {
      final l10n = await english();
      const labels = EventDiscussionLabels(titles: {'ev-1': 'Board game night'}, actorCounts: {'grp-1': 5});
      expect(labels.describe(l10n, row(), 'Priya'), l10n.notificationEventDiscussionGrouped(4, 'Priya', 'Board game night'));
      expect(labels.describe(l10n, row(groupId: null), 'Priya'),
          l10n.notificationEventDiscussionIn('Priya', 'Board game night'));
      expect(
        const EventDiscussionLabels(titles: {'ev-1': 'Board game night'}, actorCounts: {'grp-1': 1})
            .describe(l10n, row(), 'Priya'),
        l10n.notificationEventDiscussionIn('Priya', 'Board game night'),
      );
      expect(EventDiscussionLabels.empty.describe(l10n, row(), 'Priya'), l10n.notificationEventDiscussion('Priya'));
    });

    testWidgets('the row reads "X and N others posted in <event>" and opens the event’s discussion',
        (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/notifications', (_) => {
              'items': [
                {
                  'id': 'n1',
                  'category': 'EVENT_DISCUSSION',
                  'actorId': 'u-priya',
                  'groupId': 'grp-1',
                  'targetType': 'EVENT',
                  'targetId': 'ev-1',
                  'read': true,
                  'createdAt': '2025-01-01T10:00:00Z',
                },
              ],
            })
        ..on('GET', '/api/v1/users/summaries', (_) => [
              {'userId': 'u-priya', 'handle': 'priya', 'displayName': 'Priya'},
            ])
        ..on('GET', '/api/v1/events/ev-1', (_) => {
              'id': 'ev-1',
              'title': 'Board game night',
              'startsAt': '2025-02-01T18:00:00Z',
            })
        ..on('GET', '/api/v1/notifications/groups/grp-1', (_) => {'id': 'grp-1', 'actorCount': 3});
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const NotificationsScreen());
      await tester.pumpAndSettle();

      final text = l10n.notificationEventDiscussionGrouped(2, 'Priya', 'Board game night');
      expect(find.text(text), findsOneWidget);
      await tester.tap(find.text(text));
      await tester.pumpAndSettle();
      expect(find.text('route:/e/ev-1?focus=discussion'), findsOneWidget);
    });
  });

  group('ExternalLinks', () {
    tearDown(() => ExternalLinks.launcher = (_) async => false);

    test('only http(s) with a real host, tel and mailto are openable', () {
      for (final ok in ['https://example.com/a', 'http://example.org', 'tel:+15550100', 'mailto:a@b.example']) {
        expect(ExternalLinks.isOpenable(Uri.parse(ok)), isTrue, reason: ok);
      }
      for (final refused in [
        'javascript:alert(1)',
        'intent://scan#Intent;end',
        'file:///etc/passwd',
        'nexora://settings',
        'https://bank.example@evil.example',
        'https://localhost/',
        'tel:',
      ]) {
        expect(ExternalLinks.isOpenable(Uri.parse(refused)), isFalse, reason: refused);
      }
      expect(ExternalLinks.isOpenable(null), isFalse);
      expect(ExternalLinks.webLink(' https://example.com '), Uri.parse('https://example.com'));
      expect(ExternalLinks.webLink('mailto:a@b.example'), isNull, reason: 'a website field is a web link only');
      expect(ExternalLinks.webLink('example.com'), isNull);
    });

    test('open hands an allowed link to the launcher and never a refused one', () async {
      final launched = <Uri>[];
      ExternalLinks.launcher = (uri) async {
        launched.add(uri);
        return true;
      };
      expect(await ExternalLinks.open(Uri.parse('https://example.com')), isTrue);
      expect(await ExternalLinks.open(Uri.parse('javascript:alert(1)')), isFalse);
      expect(launched, [Uri.parse('https://example.com')]);

      ExternalLinks.launcher = (_) => throw StateError('no handler');
      expect(await ExternalLinks.open(Uri.parse('tel:+15550100')), isFalse, reason: 'a platform error is a no');
    });
  });
}
