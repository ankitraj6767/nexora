import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/models/message.dart';

import 'support/harness.dart';

const endpoint = '/api/v1/conversations/c1/messages';
const storedId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';

Map<String, Object?> row({
  String id = storedId,
  String owner = 'u-me',
  String clientId = 'm-key',
  String text = 'original',
  String? reply,
  String? attachment,
}) => {
  'id': id, 'senderId': owner, 'conversationId': 'c1', 'clientId': clientId,
  'body': text, 'sentAt': '2026-12-20T10:00:00.123456789Z', 'kind': 'TEXT',
  'replyToMessageId': reply,
  'media': [if (attachment != null) {'id': attachment, 'kind': 'IMAGE', 'status': 'READY'}],
  'attachments': [if (attachment != null) {'id': attachment, 'kind': 'IMAGE', 'status': 'READY'}],
  'deletedForEveryone': false, 'editedFlag': false,
};

Map<String, Object?> envelope(Map<String, Object?> message) =>
    {'message': message, 'delivered': false};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('HTTP 201 exact current receipt confirms even when delivered is withheld; errors cannot replay', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    for (final invalid in [
      FakeBackend.json(envelope(row()), 200),
      FakeBackend.json(envelope(row(owner: 'other')), 201),
      FakeBackend.json(envelope(row(clientId: 'other')), 201),
      FakeBackend.json(envelope(row(text: 'changed')), 201),
      FakeBackend.json(envelope(row(reply: 'unrequested')), 201),
      FakeBackend.json(envelope(row(attachment: 'unrequested')), 201),
      FakeBackend.json(envelope({...row(), 'attachments': [null]}), 201),
      FakeBackend.json(envelope({...row(), 'conversationId': 'c2'}), 201),
      FakeBackend.json(row(), 201),
    ]) {
      h.backend.on('POST', endpoint, (_) => invalid);
      await expectLater(h.services.messages.send('c1', body: 'original', clientId: 'm-key'), throwsA(anything));
    }
    expect(h.backend.calls('POST', endpoint), hasLength(9));

    h.backend.on('POST', endpoint, (_) => FakeBackend.json(envelope(row()), 201));
    final confirmed = await h.services.messages.send('c1', body: 'original', clientId: 'm-key');
    expect(confirmed.id, storedId);
    expect(confirmed.senderId, 'u-me');
    h.backend.on('POST', endpoint, (_) => FakeBackend.json(envelope(row(attachment: 'asset')), 201));
    expect((await h.services.messages.send('c1', body: 'original', clientId: 'm-key',
        mediaAssetId: 'asset')).media.single.id, 'asset');
    h.backend.on('POST', endpoint, (_) => FakeBackend.json(envelope(row()), 201));
    await expectLater(h.services.messages.send('c1', body: 'original', clientId: 'm-key',
        mediaAssetId: 'asset'), throwsA(anything));
  });

  test('held send receipt cannot confirm under replacement credentials', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    final started = Completer<void>();
    final release = Completer<void>();
    h.backend.on('POST', endpoint, (_) async {
      started.complete();
      await release.future;
      return FakeBackend.json(envelope(row()), 201);
    });
    final pending = h.services.messages.send('c1', body: 'original', clientId: 'm-key');
    final expected = expectLater(pending, throwsA(anything));
    await started.future;
    await h.services.api.setTokens(const TokenPair(accessToken: 'replacement', refreshToken: 'replacement-r'));
    release.complete();
    await expected;
    expect(h.backend.calls('POST', endpoint), hasLength(1));
  });

  testWidgets('conflict is review-only; same key from another sender cannot erase text; own exact history reconciles', (tester) async {
    final h = TestHarness();
    final history = <Map<String, Object?>>[];
    h.backend
      ..on('GET', '/api/v1/conversations/c1', (_) => {
        'id': 'c1', 'type': 'DIRECT', 'participants': [
          {'userId': 'u-me', 'handle': 'viewer'},
          {'userId': 'other', 'handle': 'other'},
        ],
      })
      ..on('GET', endpoint, (_) => {'items': history})
      ..on('POST', '/api/v1/presence/query', (_) => {})
      ..on('POST', endpoint, (_) => FakeBackend.json({'error': {'code': 'CONFLICT', 'message': 'Conflict'}}, 409));
    await h.boot();
    await pumpScreen(tester, h, const ConversationScreen(conversationId: 'c1'));
    await tester.pumpAndSettle();
    final l10n = await english();
    await tester.enterText(find.byType(TextField).last, 'original');
    await tester.tap(find.byTooltip(l10n.actionSend));
    await tester.pumpAndSettle();
    expect(find.text(l10n.messagesSendUnconfirmed), findsOneWidget);
    expect(find.text('original'), findsOneWidget);
    final entry = h.services.outbox.failedMessagesFor('c1').single;
    final sent = h.backend.calls('POST', endpoint).single;
    expect((jsonDecode(sent.body) as Map)['clientId'], entry.key);

    history.add(row(id: otherId, owner: 'other', clientId: entry.key, text: 'remote same key'));
    await tester.tap(find.text(l10n.messagesReviewConversation));
    await tester.pumpAndSettle();
    expect(find.text('original'), findsOneWidget);
    expect(find.text('remote same key'), findsOneWidget);
    expect(find.text(l10n.messagesSendUnconfirmed), findsOneWidget);
    expect(h.backend.calls('POST', endpoint), hasLength(1));

    history.add(row(clientId: entry.key));
    await tester.tap(find.text(l10n.messagesReviewConversation));
    await tester.pumpAndSettle();
    expect(find.text('original'), findsOneWidget);
    expect(find.text('remote same key'), findsOneWidget);
    expect(find.text(l10n.messagesSendUnconfirmed), findsNothing);
    expect(h.services.outbox.failedMessagesFor('c1'), isEmpty);
    expect(h.backend.calls('POST', endpoint), hasLength(1));
  });

  test('attachment review persists exact asset and must not reconcile a different projection', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    await h.services.outbox.rememberMessageForReview(conversationId: 'c1',
        body: 'original', clientId: 'm-key', mediaAssetId: 'asset');
    expect(h.services.outbox.pendingCount, 0);
    expect(h.services.outbox.failedMessagesFor('c1').single.mediaAssetId, 'asset');
    await h.services.outbox.drain();
    expect(h.backend.calls('POST', endpoint), isEmpty);
    await h.services.outbox.reconcileMessage(Message.fromJson(row(attachment: 'different')));
    expect(h.services.outbox.failedMessagesFor('c1'), hasLength(1));
    await h.services.outbox.reconcileMessage(Message.fromJson(row(attachment: 'asset')));
    expect(h.services.outbox.failedMessagesFor('c1'), isEmpty);
  });
}
