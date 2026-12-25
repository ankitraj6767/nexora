import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';

import 'support/harness.dart';

/// A conversation offline: a text message goes to the outbox under its own clientId, its bubble says it is
/// waiting, and it sends — once — when the connection comes back. And the header shows presence only as
/// the server reports it.
void main() {
  TestHarness conversationHarness({Map<String, Object?> presence = const {}}) {
    final harness = TestHarness();
    harness.backend
      ..on('GET', '/api/v1/conversations/c1', (_) => {
            'id': 'c1',
            'type': 'DIRECT',
            'participants': [
              {'userId': 'u-me', 'handle': 'ankit'},
              {'userId': 'u-priya', 'handle': 'priya', 'displayName': 'Priya'},
            ],
          })
      ..on('GET', '/api/v1/conversations/c1/messages', (_) => {'items': <Object>[]})
      ..on('POST', '/api/v1/presence/query', (_) => presence)
      ..on('POST', '/api/v1/conversations/c1/messages', (request) {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        return FakeBackend.json({
          'message': {
            'id': '11111111-1111-4111-8111-111111111111',
            'conversationId': 'c1',
            'senderId': 'u-me',
            'body': body['body'],
            'clientId': body['clientId'],
            'sentAt': DateTime.now().toUtc().toIso8601String(),
            'media': <Object>[], 'attachments': <Object>[],
          },
          'delivered': true,
        }, 201);
      });
    return harness;
  }

  testWidgets('offline, a message is queued with a waiting label and sends once on reconnect',
      (tester) async {
    final harness = conversationHarness();
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'c1'));
    await tester.pumpAndSettle();

    harness.connectivity.set(false);
    await tester.pump();
    expect(harness.services.network.isOnline, isFalse);

    await tester.enterText(find.byType(TextField).last, 'on the train, will be late');
    await tester.tap(find.byTooltip(l10n.actionSend));
    await tester.pump();

    expect(find.text('on the train, will be late'), findsOneWidget);
    expect(find.byKey(const Key('message-queued')), findsOneWidget);
    final queued = harness.services.outbox.pendingMessagesFor('c1').single;
    expect(harness.backend.calls('POST', '/api/v1/conversations/c1/messages'), isEmpty);

    harness.connectivity.set(true);
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }

    final sends = harness.backend.calls('POST', '/api/v1/conversations/c1/messages');
    expect(sends, hasLength(1));
    expect((jsonDecode(sends.single.body) as Map<String, dynamic>)['clientId'], queued.key,
        reason: 'the bubble’s own clientId, so a send that had landed is not duplicated');
    expect(harness.services.outbox.pendingCount, 0);
    expect(find.byKey(const Key('message-queued')), findsNothing);
    expect(find.text('on the train, will be late'), findsOneWidget, reason: 'replaced, not doubled');
  });

  testWidgets('the header says Online only when the server says so', (tester) async {
    final harness = conversationHarness(presence: {
      'u-priya': {'online': true, 'lastSeen': null, 'visible': true},
    });
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'c1'));
    await tester.pumpAndSettle();

    expect(find.text(l10n.presenceOnline), findsOneWidget);
    final query = harness.backend.calls('POST', '/api/v1/presence/query').single;
    expect((jsonDecode(query.body) as Map<String, dynamic>)['userIds'], ['u-priya']);
  });

  testWidgets('hidden presence shows nothing at all', (tester) async {
    final harness = conversationHarness(presence: {
      'u-priya': {'online': false, 'lastSeen': null, 'visible': false},
    });
    await harness.boot();
    await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'c1'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('conversation-presence')), findsNothing);
  });
}
