import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/reels/reel_create_screen.dart';
import 'package:nexora_mobile/src/util/video_pick.dart';
import 'support/harness.dart';

const create='/api/v1/shortvideos', tickets='/api/v1/media/tickets';
const id='11111111-1111-4111-8111-111111111111', post='22222222-2222-4222-8222-222222222222';
Map<String,Object?> receipt(Map draft,{String owner='u-me',String video='asset'}) => {
  'id':id,'postId':post,'authorId':owner,'audience':draft['audience'],'caption':draft['caption'],
  'durationMs':1234,'createdAt':'2026-12-25T00:00:00Z',
  'media':{'id':video,'kind':'VIDEO','status':'PROCESSING'},
};
PickedVideo clip() {
 final dir=Directory.systemTemp.createTempSync('nx-reel-synthetic');
 addTearDown(()=>dir.deleteSync(recursive:true));
 final file=File('${dir.path}/clip.mp4')..writeAsBytesSync([1,2,3,4]);
 return PickedVideo(file:file,contentType:'video/mp4',byteSize:4,durationMs:1200,name:'synthetic clip');
}
Future<void> replace(TestHarness h) async {
 await h.services.api.setTokens(const TokenPair(accessToken:'replacement-reel',refreshToken:'replacement-r'));
 h.backend.on('GET','/api/v1/users/me',(_)=>{...viewerProfile,'userId':'replacement-reel-owner'});
 await h.services.session.refreshProfile();
}
Future<FilledButton> postButton(WidgetTester t) async =>
 t.widget<FilledButton>(find.widgetWithText(FilledButton,(await english()).actionPost));
void main(){
 test('exact reel 201 requires own matching companion post, video asset, caption and valid duration', () async{
  final h=TestHarness();await h.boot();addTearDown(h.services.dispose);
  final draft={'audience':'PUBLIC','caption':'caption'};
  for(final bad in [
   FakeBackend.json(receipt(draft),200),FakeBackend.json(receipt(draft,owner:'other'),201),
   FakeBackend.json(receipt(draft,video:'wrong'),201),FakeBackend.json({...receipt(draft),'postId':'missing'},201),
   FakeBackend.json({...receipt(draft),'durationMs':180001},201),
  ]){
   h.backend.on('POST',create,(_)=>bad);
   await expectLater(h.services.stories.createReel(owner:'u-me',mediaAssetId:'asset',caption:'caption',durationMs:1200),throwsA(anything));
  }
  h.backend.on('POST',create,(_)=>FakeBackend.json(receipt(draft),201));
  final reel=await h.services.stories.createReel(owner:'u-me',mediaAssetId:'asset',caption:'caption',durationMs:1200);
  expect(reel.postId,post);expect(reel.durationMs,1234);
 });
 testWidgets('old held clip picker does not upload or retain old caption after account replacement',(t) async{
  final h=TestHarness();final pending=Completer<PickedVideo?>();
  await h.boot();await pumpScreen(t,h,ReelCreateScreen(pickClip:()=>pending.future));await t.pumpAndSettle();
  final l=await english();await t.enterText(find.byType(TextField),'private old caption');
  await t.tap(find.text(l.reelCreateChooseVideo));await t.pump();
  await replace(h);await t.pumpAndSettle();pending.complete(clip());await t.pumpAndSettle();
  expect(find.text('private old caption'),findsNothing);expect(h.backend.calls('POST',tickets),isEmpty);
  expect(h.backend.calls('POST',create),isEmpty);
 });
 testWidgets('ticket cannot post, confirmed processing asset can post once; ambiguous receipt is review-only',(t) async{
  final h=TestHarness();final file=clip();final started=Completer<void>(),release=Completer<void>();
  h.backend
   ..on('POST',tickets,(_)=>FakeBackend.json({'assetId':'asset','url':'https://storage.test/reel','method':'PUT','headers':{}},201))
   ..on('PUT','/reel',(_)async{started.complete();await release.future;return http.Response('',200);})
   ..on('POST','/api/v1/media/asset/complete',(_)=>{'id':'asset','kind':'VIDEO','status':'PROCESSING'})
   ..on('GET','/api/v1/media/asset',(_)=>{'id':'asset','kind':'VIDEO','status':'READY'})
   ..on('POST',create,(r)=>FakeBackend.json(receipt(jsonDecode(r.body) as Map),200));
  await h.boot();await pumpScreen(t,h,ReelCreateScreen(pickClip:()async=>file));await t.pumpAndSettle();
  final l=await english();await t.enterText(find.byType(TextField),'caption');
  await t.tap(find.text(l.reelCreateChooseVideo));
  for(var i=0;i<30&&!started.isCompleted;i++){
   await t.runAsync(() async { await Future<void>.delayed(const Duration(milliseconds:15)); });
   await t.pump(const Duration(milliseconds:40));
  }
  expect(started.isCompleted,isTrue);expect((await postButton(t)).onPressed,isNull);
  release.complete();await t.pumpAndSettle();expect((await postButton(t)).onPressed,isNotNull);
  await t.tap(find.widgetWithText(FilledButton,l.actionPost));await t.pumpAndSettle();
  expect(h.backend.calls('POST',create),hasLength(1));expect(find.text(l.reelCreatePosted),findsNothing);
  expect(find.text(l.reelCreateUnconfirmed),findsWidgets);expect(find.text('caption'),findsOneWidget);
  expect((await postButton(t)).onPressed,isNull);
 });
}
