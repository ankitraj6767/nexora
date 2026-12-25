import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/stories/story_create_screen.dart';

import 'support/harness.dart';

const create='/api/v1/stories';
const tickets='/api/v1/media/tickets';
const storyId='11111111-1111-4111-8111-111111111111';
final png=Uint8List.fromList(base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='));

Map<String,Object?> receipt(Map draft,{String owner='u-me',String id=storyId}) => {
  'id':id,'authorId':owner,'kind':draft['kind'],'audience':draft['audience'],
  'textBody':draft['textBody'],'background':draft['background'],'stickers':draft['stickers'] ?? <Object>[],
  'createdAt':'2026-12-25T00:00:00Z','expiresAt':'2026-12-26T00:00:00Z',
  if(draft['mediaAssetId']!=null) 'media':{
    'id':draft['mediaAssetId'],'kind':draft['kind']=='VIDEO'?'VIDEO':'IMAGE','status':'READY',
  },
};

Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(const TokenPair(accessToken:'replacement-create',refreshToken:'replacement-create-r'));
  h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-create-owner'});
  await h.services.session.refreshProfile();
}

Future<void> open(WidgetTester tester,TestHarness h,{StoryCreateScreen screen=const StoryCreateScreen()}) async {
  tester.view.physicalSize=const Size(400,900);
  tester.view.devicePixelRatio=1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester,h,screen);
  await tester.pumpAndSettle();
}

Future<FilledButton> postButton(WidgetTester tester) async =>
    tester.widget<FilledButton>(find.widgetWithText(FilledButton,(await english()).actionPost));

void main() {
  test('native story receipt requires exact 201 owner, current audience, ID and valid expiry', () async {
    final h=TestHarness();
    addTearDown(h.services.dispose);
    await h.boot();
    final draft={'kind':'TEXT','audience':'FOLLOWERS','textBody':'synthetic body','background':'ACCENT'};
    for(final invalid in [
      FakeBackend.json(receipt(draft),200),
      FakeBackend.json(receipt(draft,owner:'other'),201),
      FakeBackend.json(receipt(draft,id:'invalid'),201),
      FakeBackend.json({...receipt(draft),'audience':'PUBLIC'},201),
      FakeBackend.json({...receipt(draft),'expiresAt':'malformed'},201),
    ]) {
      h.backend.on('POST',create,(_) => invalid);
      await expectLater(h.services.stories.create(owner:'u-me',kind:'TEXT',textBody:'synthetic body',background:'ACCENT'),
          throwsA(isA<ApiException>()));
    }
    h.backend.on('POST',create,(_) => FakeBackend.json(receipt(draft),201));
    expect((await h.services.stories.create(owner:'u-me',kind:'TEXT',textBody:'synthetic body',background:'ACCENT')).id,storyId);
  });

  testWidgets('old draft disappears on account retirement before any post can be made', (tester) async {
    final h=TestHarness();
    await open(tester,h);
    await tester.enterText(find.byType(TextField).first,'Private old story draft');
    await tester.pump();
    expect((await postButton(tester)).onPressed,isNotNull);
    await replace(h);
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(find.text('Private old story draft'),findsNothing);
    expect(find.text(l10n.storyUnavailableTitle),findsOneWidget);
    expect(h.backend.calls('POST',create),isEmpty);
  });

  testWidgets('held old story creation receipt cannot show success or populate replacement', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    Map? draft;
    h.backend.on('POST',create,(r) {
      draft=jsonDecode(r.body) as Map;
      return held.future;
    });
    await open(tester,h);
    final l10n=await english();
    await tester.enterText(find.byType(TextField).first,'Synthetic held draft');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton,l10n.actionPost));
    await tester.pump();
    expect(h.backend.calls('POST',create),hasLength(1));
    await replace(h);
    await tester.pumpAndSettle();
    held.complete(FakeBackend.json(receipt(draft!),201));
    await tester.pumpAndSettle();
    expect(find.text(l10n.storyCreatePosted),findsNothing);
    expect(find.text('Synthetic held draft'),findsNothing);
    expect(h.backend.calls('POST',create),hasLength(1));
  });

  testWidgets('unconfirmed successful-looking status leaves the actual draft visible and review-only', (tester) async {
    final h=TestHarness();
    h.backend.on('POST',create,(r) => FakeBackend.json(receipt(jsonDecode(r.body) as Map),200));
    await open(tester,h);
    final l10n=await english();
    await tester.enterText(find.byType(TextField).first,'Synthetic draft');
    await tester.pump();
    await tester.tap(find.widgetWithText(FilledButton,l10n.actionPost));
    await tester.pumpAndSettle();
    expect(find.text(l10n.storyCreatePosted),findsNothing);
    expect(find.text(l10n.storyCreateUnconfirmed),findsWidgets);
    expect(find.text('Synthetic draft'),findsOneWidget);
    expect((await postButton(tester)).onPressed,isNull);
    expect(h.backend.calls('POST',create),hasLength(1));
  });

  testWidgets('upload ticket is not attachable before storage bytes and completion; actual confirmed media posts once', (tester) async {
    final h=TestHarness();
    final storeStarted=Completer<void>(), release=Completer<void>();
    h.backend
      ..on('POST',tickets,(_) => FakeBackend.json({'assetId':'asset','url':'https://storage.test/storyasset','method':'PUT','headers':{}},201))
      ..on('PUT','/storyasset',(_) async {
        storeStarted.complete();
        await release.future;
        return http.Response('',200);
      })
      ..on('POST','/api/v1/media/asset/complete',(_) => {'id':'asset','kind':'IMAGE','status':'READY','renditions':<Object>[]})
      ..on('POST',create,(r) {
        final body=jsonDecode(r.body) as Map;
        expect(body['mediaAssetId'],'asset');
        expect(body['kind'],'PHOTO');
        return FakeBackend.json(receipt(body),201);
      });
    await open(tester,h,screen:StoryCreateScreen(pickPhoto:() async => (bytes:png,contentType:'image/png')));
    final l10n=await english();
    await tester.ensureVisible(find.byTooltip(l10n.storyCreateAddPhoto));
    await tester.tap(find.byTooltip(l10n.storyCreateAddPhoto));
    for(var i=0;i<8 && !storeStarted.isCompleted;i++) {
      await tester.pump(const Duration(milliseconds:40));
    }
    expect(storeStarted.isCompleted,isTrue);
    expect((await postButton(tester)).onPressed,isNull);
    expect(h.backend.calls('POST',create),isEmpty);
    release.complete();
    await tester.pumpAndSettle();
    expect((await postButton(tester)).onPressed,isNotNull);
    await tester.tap(find.widgetWithText(FilledButton,l10n.actionPost));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST',create),hasLength(1));
  });

  testWidgets('late OS photo result after owner retirement cannot start upload', (tester) async {
    final h=TestHarness();
    final held=Completer<({Uint8List bytes,String contentType})?>();
    await open(tester,h,screen:StoryCreateScreen(pickPhoto:()=>held.future));
    final l10n=await english();
    await tester.ensureVisible(find.byTooltip(l10n.storyCreateAddPhoto));
    await tester.tap(find.byTooltip(l10n.storyCreateAddPhoto));
    await tester.pump();
    await replace(h);
    await tester.pumpAndSettle();
    held.complete((bytes:png,contentType:'image/png'));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST',tickets),isEmpty);
    expect(find.text(l10n.storyUnavailableTitle),findsOneWidget);
  });
}
