import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/services/outbox.dart';

import 'support/harness.dart';

const configPath = '/api/v1/meta/config';
const endpoint = '/api/v1/conversations/c1/messages';
const key = 'immutable-key';
const receiptId = '11111111-1111-4111-8111-111111111111';

Map<String,Object?> posted(Map payload) => {
  'message': {
    'id': receiptId, 'senderId': 'u-me', 'conversationId': 'c1',
    'clientId': payload['clientId'], 'body': payload['body'],
    'replyToMessageId': payload['replyToMessageId'], 'sentAt': '2026-12-22T10:00:00Z',
    'kind': payload['mediaAssetId'] == null ? 'TEXT' : 'IMAGE',
    'media': [if (payload['mediaAssetId'] != null) {'id': payload['mediaAssetId'], 'kind': 'IMAGE', 'status': 'READY'}],
    'attachments': [if (payload['mediaAssetId'] != null) {'id': payload['mediaAssetId'], 'kind': 'IMAGE', 'status': 'READY'}],
  }, 'delivered': false,
};

Map<String,Object?> capability(Object? enabled) => {'capabilities': {'keyedMessageReplay': enabled}};

Future<OutboxEntry> ambiguous(TestHarness h, {String? asset, String? reply}) async {
  final entry = await h.services.outbox.rememberMessageForReview(
    conversationId: 'c1', body: 'original body', clientId: key, replyToMessageId: reply, mediaAssetId: asset,
  );
  expect(h.services.outbox.canConsiderManualReplay(entry), isFalse, reason: 'pre-dispatch/crash remains review-only');
  await h.services.outbox.recordMessageFailure(entry, ApiException.network());
  return h.services.outbox.failedMessagesFor('c1').singleWhere((e) => e.key == key);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('fresh exact capability is required and the same immutable key, caption, reply and asset are replayed once only by explicit action', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    final entry = await ambiguous(h, asset: 'same-asset', reply: 'same-reply');
    final outbox = h.services.outbox;
    await outbox.drain();
    expect(h.backend.calls('POST', endpoint), isEmpty);
    for (final unavailable in [
      FakeBackend.json(capability(false)),
      FakeBackend.json({}),
      FakeBackend.json(capability('true')),
      FakeBackend.json(capability(true), 206),
      http.Response(jsonEncode(capability(true)),200, headers: {'content-type':'application/json','age':'4'}),
    ]) {
      h.backend.on('GET', configPath, (_) => unavailable);
      expect(await outbox.manuallyReplayReviewed(entry), isNull);
      expect(h.backend.calls('POST', endpoint), isEmpty);
    }
    h.backend.on('GET', configPath, (request) {
      expect(request.headers['cache-control'], contains('no-cache'));
      expect(request.headers['cache-control'], contains('no-store'));
      return capability(true);
    });
    h.backend.on('POST', endpoint, (request) {
      final payload = jsonDecode(request.body) as Map;
      expect(payload, {'body':'original body','clientId':key,'replyToMessageId':'same-reply','mediaAssetId':'same-asset'});
      return FakeBackend.json(posted(payload),201);
    });
    final sent = await outbox.manuallyReplayReviewed(entry);
    expect(sent?.id, receiptId);
    expect(outbox.failedMessagesFor('c1'), isEmpty);
    expect(await outbox.manuallyReplayReviewed(entry), isNull);
    expect(h.backend.calls('POST', endpoint), hasLength(1));
    expect(h.backend.calls('POST','/api/v1/media/tickets'), isEmpty);
  });

  test('a definite 409 is terminal, no automatic or deliberate repeat even on a capable deployment', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    h.backend.on('GET',configPath,(_) => capability(true));
    final first = await h.services.outbox.rememberMessageForReview(
        conversationId:'c1',body:'refused original',clientId:'terminal-first');
    await h.services.outbox.recordMessageFailure(first, ApiException(status:409,code:'CONFLICT',message:'Review'));
    final terminal = h.services.outbox.failedMessagesFor('c1').single;
    expect(await h.services.outbox.manuallyReplayReviewed(terminal),isNull);
    expect(h.backend.calls('POST',endpoint),isEmpty);
    final entry = await ambiguous(h);
    h.backend.on('GET',configPath,(_) => capability(true));
    h.backend.on('POST',endpoint,(_) => FakeBackend.json({'error': {'code':'CONFLICT','message':'Review'}},409));
    await expectLater(h.services.outbox.manuallyReplayReviewed(entry), throwsA(isA<ApiException>()));
    final current = h.services.outbox.failedMessagesFor('c1').singleWhere((e) => e.key == key);
    expect(current.messageReplayEligible,isFalse);
    expect(await h.services.outbox.manuallyReplayReviewed(current),isNull);
    await h.services.outbox.drain();
    expect(h.backend.calls('POST',endpoint),hasLength(1));
  });

  test('legacy review markers and pre-dispatch crash markers stay read-only after restart', () async {
    final storage = <String,String>{
      'nx_access_token':'access','nx_refresh_token':'refresh',
      'nx_mutation_queue':jsonEncode([{
        'key':'legacy','kind':'message','body':'old body','audience':'PUBLIC',
        'createdAt':'2026-12-01T00:00:00Z','targetId':'c1','messageOwner':'u-me',
        'messageNeverAttempted':false,'attempts':1,
      }]),
    };
    final h=TestHarness(storage:storage);
    addTearDown(h.services.dispose);
    await h.boot();
    final legacy=h.services.outbox.failedMessagesFor('c1').single;
    h.backend.on('GET',configPath,(_) => capability(true));
    expect(await h.services.outbox.manuallyReplayReviewed(legacy),isNull);
    final crash = await h.services.outbox.rememberMessageForReview(
      conversationId:'c1',body:'crash body',clientId:'crash',
    );
    expect(await h.services.outbox.manuallyReplayReviewed(crash),isNull);
    final restarted=TestHarness(storage:storage);
    addTearDown(restarted.services.dispose);
    await restarted.boot();
    restarted.backend.on('GET',configPath,(_) => capability(true));
    for(final entry in restarted.services.outbox.failedMessagesFor('c1')) {
      expect(await restarted.services.outbox.manuallyReplayReviewed(entry),isNull);
    }
    expect(restarted.backend.calls('POST',endpoint),isEmpty);
  });

  test('held capability receipt from retired credentials cannot dispatch an old replay', () async {
    final h=TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    final entry=await ambiguous(h);
    final started=Completer<void>(), release=Completer<void>();
    h.backend.on('GET',configPath,(_) async {
      started.complete();
      await release.future;
      return capability(true);
    });
    final pending=h.services.outbox.manuallyReplayReviewed(entry);
    await started.future;
    await h.services.api.setTokens(const TokenPair(accessToken:'replacement',refreshToken:'replacement-r'));
    release.complete();
    expect(await pending,isNull);
    expect(h.backend.calls('POST',endpoint),isEmpty);
  });

  testWidgets('explicit review and retry use two live capability checks; unavailable recheck does not send', (tester) async {
    final h=TestHarness();
    h.backend
      ..on('GET','/api/v1/conversations/c1',(_) => {'id':'c1','type':'DIRECT','participants': [
        {'userId':'u-me','handle':'viewer'}, {'userId':'other','handle':'other'},
      ]})
      ..on('GET',endpoint,(_) => {'items':<Object>[]})
      ..on('POST','/api/v1/presence/query',(_) => {});
    var attempts=0;
    Map? original;
    h.backend.on('POST',endpoint,(request) {
      final body=jsonDecode(request.body) as Map;
      attempts++;
      if(attempts==1) {
        original=body;
        throw http.ClientException('response lost');
      }
      expect(body,original);
      return FakeBackend.json(posted(body),201);
    });
    await h.boot();
    var enabled=true;
    h.backend.on('GET',configPath,(_) => capability(enabled));
    await pumpScreen(tester,h,const ConversationScreen(conversationId:'c1'));
    await tester.pumpAndSettle();
    final l10n=await english();
    await tester.enterText(find.byType(TextField).last,'original body');
    await tester.tap(find.byTooltip(l10n.actionSend));
    await tester.pumpAndSettle();
    expect(attempts,1);
    expect(find.text(l10n.messagesRetrySameMessage),findsNothing);
    await tester.tap(find.text(l10n.messagesReviewConversation));
    await tester.pumpAndSettle();
    expect(attempts,1);
    expect(find.text(l10n.messagesRetrySameMessage),findsOneWidget);
    enabled=false;
    await tester.tap(find.text(l10n.messagesRetrySameMessage));
    await tester.pumpAndSettle();
    expect(attempts,1);
    expect(find.text(l10n.messagesRetrySameMessage),findsNothing);
    enabled=true;
    await tester.tap(find.text(l10n.messagesReviewConversation));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.messagesRetrySameMessage));
    await tester.pumpAndSettle();
    expect(attempts,2);
    expect(find.text(l10n.messagesSendUnconfirmed),findsNothing);
    expect(find.text('original body'),findsOneWidget);
    expect(h.services.outbox.failedMessagesFor('c1'),isEmpty);
  });
  testWidgets('restored attachment review explicitly labels unavailable preview and only reuses its exact asset on manual retry', (tester) async {
    final h=TestHarness();
    h.backend
      ..on('GET','/api/v1/conversations/c1',(_) => {'id':'c1','type':'DIRECT','participants': [
        {'userId':'u-me','handle':'viewer'}, {'userId':'other','handle':'other'},
      ]})
      ..on('GET',endpoint,(_) => {'items':<Object>[]})
      ..on('POST','/api/v1/presence/query',(_) => {});
    await h.boot();
    await ambiguous(h,asset:'prior-asset');
    h.backend
      ..on('GET',configPath,(_) => capability(true))
      ..on('POST',endpoint,(request) {
        final body=jsonDecode(request.body) as Map;
        expect(body,{'body':'original body','clientId':key,'mediaAssetId':'prior-asset'});
        return FakeBackend.json(posted(body),201);
      });
    await pumpScreen(tester,h,const ConversationScreen(conversationId:'c1'));
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(find.text(l10n.messagesPreviousAttachment),findsOneWidget);
    expect(find.text(l10n.messagesRetrySameMessage),findsNothing);
    await tester.tap(find.text(l10n.messagesReviewConversation));
    await tester.pumpAndSettle();
    expect(find.text(l10n.messagesRetrySameMessage),findsOneWidget);
    await tester.tap(find.text(l10n.messagesRetrySameMessage));
    await tester.pumpAndSettle();
    expect(find.text(l10n.messagesPreviousAttachment),findsNothing);
    expect(h.backend.calls('POST',endpoint),hasLength(1));
    expect(h.backend.calls('POST','/api/v1/media/tickets'),isEmpty);
  });

}
