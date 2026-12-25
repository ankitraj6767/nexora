import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/features/stories/story_viewer_screen.dart';
import 'support/harness.dart';

const storyId='11111111-1111-4111-8111-111111111111';
const conversation='22222222-2222-4222-8222-222222222222';
const messageId='33333333-3333-4333-8333-333333333333';
const endpoint='/api/v1/stories/$storyId/replies';
Map<String,Object?> row(String key,{String owner='u-me',String story=storyId,String text='reply'}) => {
 'id':messageId,'senderId':owner,'conversationId':conversation,'clientId':key,'storyId':story,
 'kind':'STORY_REPLY','body':text,'sentAt':'2026-12-25T00:00:00Z',
 'media':<Object>[],'attachments':<Object>[],
};
void main(){
 test('an ambiguous reply retains immutable owner key across restart, rejects new sends and reconciles only exact own story message',() async{
  final h=TestHarness(); await h.boot(); addTearDown(h.services.dispose);
  h.backend.on('POST',endpoint,(_)=>throw http.ClientException('lost response'));
  await expectLater(h.services.stories.reply(storyId,'reply',owner:'u-me'),throwsA(anything));
  final attempt=(await h.services.stories.pendingReply(storyId))!;
  expect(attempt.body,'reply');
  final sent=jsonDecode(h.backend.calls('POST',endpoint).single.body) as Map;
  expect(sent['clientId'],attempt.clientId);
  await expectLater(h.services.stories.reply(storyId,'changed',owner:'u-me'),throwsA(anything));
  expect(h.backend.calls('POST',endpoint),hasLength(1));
  final restart=TestHarness(storage:h.storage); await restart.boot();addTearDown(restart.services.dispose);
  expect((await restart.services.stories.pendingReply(storyId))?.clientId,attempt.clientId);
  await restart.services.stories.reconcileOwnStoryReply(Message.fromJson(row(attempt.clientId,owner:'other')));
  await restart.services.stories.reconcileOwnStoryReply(Message.fromJson(row(attempt.clientId,text:'different')));
  expect(await restart.services.stories.pendingReply(storyId),isNotNull);
  await restart.services.stories.reconcileOwnStoryReply(Message.fromJson(row(attempt.clientId)));
  expect(await restart.services.stories.pendingReply(storyId),isNull);
  expect(restart.backend.calls('POST',endpoint),isEmpty);
 });
 test('exact 201 own matching story reply confirms and clears durable marker',() async{
  final h=TestHarness(); await h.boot(); addTearDown(h.services.dispose);
  h.backend.on('POST',endpoint,(r){final body=jsonDecode(r.body) as Map;
    return FakeBackend.json({'conversationId':conversation,'message':row(body['clientId'] as String)},201);
  });
  final result=await h.services.stories.reply(storyId,'reply',owner:'u-me');
  expect(result.message.id,messageId);expect(await h.services.stories.pendingReply(storyId),isNull);
 });
 testWidgets('lost reply shows immutable original text and review rather than second submit', (tester) async{
  final h=TestHarness(); h.backend
   ..on('GET','/api/v1/stories/$storyId',(_)=>{'id':storyId,'authorId':'other','kind':'TEXT','textBody':'story','createdAt':'2026-12-25T00:00:00Z','expiresAt':'2026-12-26T00:00:00Z'})
   ..on('POST',endpoint,(_)=>throw http.ClientException('lost response'));
  await h.boot();await pumpScreen(tester,h,const StoryViewerScreen.single(storyId:storyId));
  await tester.pump();await tester.pump(const Duration(milliseconds:100));
  final l10n=await english();
  await tester.enterText(find.byType(TextField),'reply');await tester.pump();
  await tester.tap(find.byTooltip(l10n.actionSend));await tester.pumpAndSettle();
  expect(find.text(l10n.storyReplyReviewMessages),findsOneWidget);
  expect(find.text('reply'),findsOneWidget);
  expect(find.byTooltip(l10n.actionSend),findsNothing);
  expect(h.backend.calls('POST',endpoint),hasLength(1));
 });
}
