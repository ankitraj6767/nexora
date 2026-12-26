import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'support/harness.dart';

const path='/api/v1/posts', id='11111111-1111-4111-8111-111111111111';
const text='Synthetic immutable post';
Map<String,Object?> receipt({String body=text,String? owner='u-me',String? community,String? page,
  String state='PUBLISHED',bool pending=false,String audience='PUBLIC',DateTime? time}) => {
  'id':id,'authorId':owner,'isOwn':true,'body':body,'state':state,'pendingApproval':pending,
  'audience':audience,'communityId':community,'scheduledFor':time?.toUtc().toIso8601String(),
  if(page!=null)'authorPage':{'pageId':page,'slug':'synthetic','name':'Synthetic','verified':false},
};
Future<void> open(WidgetTester t,TestHarness h) async {
  await bootApp(t,h);
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose');
  await t.pumpAndSettle();
}
Future<void> submit(WidgetTester t) async {
  final words=await english();await t.enterText(find.byType(TextField).first,text);await t.pump();
  await t.tap(find.widgetWithText(FilledButton,words.actionPost));await t.pump();
}
void main(){
 testWidgets('ambiguous attempted create has exactly one dispatch, durable review and no queue',(t)async{
  final h=TestHarness();h.backend.on('POST',path,(_) => throw http.ClientException('synthetic lost response'));
  await open(t,h);await submit(t);await t.pumpAndSettle();
  final l=await english();
  expect(h.backend.calls('POST',path),hasLength(1));
  expect(h.backend.calls('POST',path).single.followRedirects,isFalse);
  expect(h.backend.calls('POST',path).single.headers.entries.any((e)=>e.key.toLowerCase()=='idempotency-key'),isTrue);
  expect(h.services.outbox.entries,isEmpty);
  expect(find.text(l.composerPublishUnconfirmed),findsOneWidget);
  expect(find.text(text),findsOneWidget);
  expect(find.widgetWithText(FilledButton,l.actionPost),findsNothing);
  final saved=jsonDecode(h.storage['nx_composer_draft']!) as Map;
  expect(saved['data']['reviewOnly'],isTrue);
  expect(h.storage['nx_post_create_reviews'],isNotNull);
  // A fresh editor reads the durable review, not a sendable draft.
  GoRouter.of(t.element(find.byType(ComposerScreen))).pop();
  await t.pumpAndSettle();
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose');
  await t.pumpAndSettle();
  expect(find.text(l.composerPublishUnconfirmed),findsOneWidget);
  expect(find.widgetWithText(FilledButton,l.actionPost),findsNothing);
  expect(h.backend.calls('POST',path),hasLength(1));
 });
 testWidgets('late old owner 201 cannot clear a replacement draft or report success',(t)async{
  final h=TestHarness();final held=Completer<Object?>();
  h.backend.on('POST',path,(_) => held.future);
  await open(t,h);await submit(t);
  expect(h.backend.calls('POST',path),hasLength(1));
  await h.services.api.setTokens(const TokenPair(accessToken:'new-create-token',refreshToken:'new-create-refresh'));
  h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-owner'});
  await h.services.session.refreshProfile();
  await h.services.store.writeDraft({'body':'replacement draft'},viewerId:'replacement-owner',
    generation:h.services.store.privatePageGeneration);
  held.complete(FakeBackend.json(receipt(),201));await t.pumpAndSettle();
  final l=await english();
  expect(find.text(l.composerPosted),findsNothing);
  expect((await h.services.store.readDraft(viewerId:'replacement-owner'))?['body'],'replacement draft');
  expect(h.services.outbox.entries,isEmpty);
 });
 test('exact 201 owner/context/state/body, page operator hidden, audience narrower',()async{
  final h=TestHarness();await h.boot();addTearDown(h.services.dispose);
  for(final bad in [
    FakeBackend.json(receipt(),200),
    FakeBackend.json(receipt(owner:'other'),201),
    FakeBackend.json(receipt(body:'different'),201),
    FakeBackend.json(receipt(audience:'PUBLIC'),201),
  ]){
    h.backend.on('POST',path,(_) => bad);
    await expectLater(h.services.posts.create(body:text,audience:'PRIVATE',exactOwner:'u-me'),throwsA(anything));
  }
  h.backend.on('POST',path,(_) => FakeBackend.json(receipt(owner:null,page:'page'),201));
  expect((await h.services.posts.create(body:text,authorPageId:'page',exactOwner:'u-me')).authorPage?.pageId,'page');
  h.backend.on('POST',path,(_) => FakeBackend.json(receipt(community:'community',state:'PENDING_APPROVAL',pending:true),201));
  expect((await h.services.posts.create(body:text,communityId:'community',exactOwner:'u-me')).pendingApproval,isTrue);
  final time=DateTime.utc(2027,1,2);
  h.backend.on('POST',path,(_) => FakeBackend.json(receipt(state:'SCHEDULED',time:time,audience:'FRIENDS'),201));
  expect((await h.services.posts.create(body:text,scheduledFor:time,exactOwner:'u-me')).scheduledFor,time);
 });
 testWidgets('quote exact route and immediate original receipt, never ordinary create',(t)async{
  final h=TestHarness();await bootApp(t,h);
  const target='22222222-2222-4222-8222-222222222222';
  h.backend.on('POST','/api/v1/posts/$target/share',(_) => FakeBackend.json({
    ...receipt(),'kind':'QUOTE','originalPost':{'id':target,'authorId':'another-user'},
  },201));
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose',extra:{'quotePostId':target});
  await t.pumpAndSettle();
  final words=await english();
  expect(find.byTooltip(words.composerAddPhoto),findsNothing);
  expect(find.byTooltip(words.composerAddGif),findsNothing);
  expect(find.byKey(const Key('composer-schedule')),findsNothing);
  await submit(t);await t.pumpAndSettle();
  expect(h.backend.calls('POST',path),isEmpty);
  final sent=h.backend.calls('POST','/api/v1/posts/$target/share');
  expect(sent,hasLength(1));
  expect(jsonDecode(sent.single.body),{'body':text,'audience':'PUBLIC'});
  expect(find.byType(ComposerScreen),findsNothing);
  expect(h.services.outbox.entries,isEmpty);
 });
 testWidgets('wrong quote original receipt remains durable review only',(t)async{
  final h=TestHarness();await bootApp(t,h);
  const target='22222222-2222-4222-8222-222222222222';
  h.backend.on('POST','/api/v1/posts/$target/share',(_) => FakeBackend.json({
    ...receipt(),'kind':'QUOTE','originalPost':{'id':'wrong-target','authorId':'another-user'},
  },201));
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose',extra:{'quotePostId':target});
  await t.pumpAndSettle();await submit(t);await t.pumpAndSettle();
  final words=await english();
  expect(find.text(words.composerPublishUnconfirmed),findsOneWidget);
  expect(h.backend.calls('POST',path),isEmpty);
  expect(h.backend.calls('POST','/api/v1/posts/$target/share'),hasLength(1));
  expect(h.services.outbox.entries,isEmpty);
  GoRouter.of(t.element(find.byType(ComposerScreen))).pop();await t.pumpAndSettle();
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose',extra:{'quotePostId':target});
  await t.pumpAndSettle();
  expect(find.text(text),findsOneWidget);
  expect(find.text(words.composerPublishUnconfirmed),findsOneWidget);
  expect(find.widgetWithText(FilledButton,words.actionPost),findsNothing);
  expect(h.backend.calls('POST','/api/v1/posts/$target/share'),hasLength(1));
 });
 testWidgets('ambiguous page review survives reopening without touching ordinary draft',(t)async{
  final h=TestHarness();await bootApp(t,h);
  await h.services.store.writeDraft({'body':'ordinary draft'},viewerId:'u-me',generation:h.services.store.privatePageGeneration);
  const page='synthetic-page';
  h.backend.on('POST',path,(_) => FakeBackend.json(receipt(),503));
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose',extra:{'authorPageId':page});
  await t.pumpAndSettle();await submit(t);await t.pumpAndSettle();
  expect(find.text((await english()).composerPublishUnconfirmed),findsOneWidget);
  expect((await h.services.store.readDraft(viewerId:'u-me'))?['body'],'ordinary draft');
  GoRouter.of(t.element(find.byType(ComposerScreen))).pop();await t.pumpAndSettle();
  GoRouter.of(t.element(find.byType(HomeShell))).push<String>('/compose',extra:{'authorPageId':page});
  await t.pumpAndSettle();
  expect(find.text(text),findsOneWidget);
  expect(find.text('ordinary draft'),findsNothing);
  expect(find.widgetWithText(FilledButton,(await english()).actionPost),findsNothing);
  expect(h.backend.calls('POST',path),hasLength(1));
 });

}
