import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/account_data_screen.dart';
import 'package:nexora_mobile/src/models/export_download_receipt.dart';
import 'package:nexora_mobile/src/util/external_links.dart';

import 'support/harness.dart';

const requestId='00000000-0000-4000-8000-000000000501';
const endpoint='/api/v1/users/me/export/$requestId/download';
const statusPath='/api/v1/users/me/data-requests';
const signed='https://files.example/export.zip?X-Amz-Credential=synthetic%2Ftest&X-Amz-Signature=fake';

Map<String,Object?> receipt({DateTime? now}) {
  final date=(now ?? DateTime.now()).toUtc();
  return {
    'requestId':requestId,'url':signed,'part':1,'partCount':1,
    'urlExpiresAt':date.add(const Duration(minutes:10)).toIso8601String(),
    'archiveExpiresAt':date.add(const Duration(days:1)).toIso8601String(),
    'manifestSha256':null,'partBytes':null,
  };
}
Map<String,Object?> status()=> {
  'requestId':requestId,'type':'EXPORT','status':'COMPLETED',
  'createdAt':DateTime.now().toUtc().subtract(const Duration(hours:1)).toIso8601String(),
  'downloadable':true,'exportPartCount':1,
  'downloadExpiresAt':DateTime.now().toUtc().add(const Duration(days:1)).toIso8601String(),
};
TestHarness fixture(){
  final h=TestHarness();
  h.backend.on('GET',statusPath,(_) => [status()]);
  return h;
}
Future<void> password(WidgetTester tester) async {
  final words=await english();
  await tester.tap(find.text(words.accountDataScreenDownload));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField),'synthetic-password');
}
Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(const TokenPair(accessToken:'replacement-export-token',refreshToken:'replacement-export-refresh'));
  h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-export-owner'});
  h.backend.on('GET',statusPath,(_) => <Object>[]);
  await h.services.session.refreshProfile();
}

void main(){
  final clipboard=<String>[];
  final opened=<Uri>[];
  late Future<bool> Function(Uri) previous;
  setUp((){
    clipboard.clear();opened.clear();
    previous=ExternalLinks.launcher;
    ExternalLinks.launcher=(uri) async { opened.add(uri); return true; };
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,(call) async {
      if(call.method=='Clipboard.setData') clipboard.add((call.arguments as Map)['text'] as String);
      return null;
    });
  });
  tearDown((){
    ExternalLinks.launcher=previous;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform,null);
  });
  test('exact receipt binds request, part, UTC expiry and URL without normalization', (){
    final now=DateTime.utc(2026,12,26);
    ExportDownloadReceipt? parse(Map<String,Object?> json,{bool local=false}) => ExportDownloadReceipt.parse(
      json,expectedRequestId:requestId,expectedPart:1,expectedPartCount:1,now:now,allowLocalHttp:local);
    expect(parse(receipt(now:now))?.rawUrl,signed);
    expect(parse(receipt(now:now))?.uri.toString(),signed);
    for(final wrong in [
      {'requestId':'00000000-0000-4000-8000-000000000502'},
      {'part':2}, {'partCount':2}, {'partCount':10001},
      {'urlExpiresAt':now.toIso8601String()},
      {'archiveExpiresAt':now.toIso8601String()},
      {'urlExpiresAt':'2026-02-30T00:00:00Z'},
      {'urlExpiresAt':'2026-12-26T00:10:00+00:00'},
      {'manifestSha256':'invalid'}, {'partBytes':-1}, {'partBytes':2.2},
      {'url':'file:///secret.zip'}, {'url':'https://user:pass@files.example/a'},
      {'url':'https://files.example/a#secret'}, {'url':'http://files.example/a'},
      {'url':'https://files.example/a\n'},
    ]) {
      expect(parse({...receipt(now:now),...wrong}),isNull,reason:wrong.keys.single);
    }
    expect(parse({...receipt(now:now),'url':'http://localhost:9000/archive.zip?signature=fake'},local:true),isNotNull);
    expect(parse({...receipt(now:now),'url':'http://files.example/a'},local:true),isNull);
  });
  testWidgets('password confirmation returns exact receipt, explicit open only, no automatic clipboard', (tester) async {
    final h=fixture();
    h.backend.on('POST',endpoint,(_) => receipt());
    await h.boot();
    await pumpScreen(tester,h,const AccountDataScreen());
    await tester.pumpAndSettle();
    final words=await english();
    await password(tester);
    await tester.tap(find.text(words.accountDataScreenGetLink));
    await tester.pumpAndSettle();
    expect(clipboard,isEmpty);
    expect(opened,isEmpty);
    expect(find.byKey(const Key('export-open-confirmed-link')),findsOneWidget);
    expect(jsonDecode(h.backend.calls('POST',endpoint).single.body),{'password':'synthetic-password'});
    expect(h.backend.calls('POST',endpoint).single.followRedirects,isFalse);
    await tester.tap(find.byKey(const Key('export-open-confirmed-link')));
    await tester.pumpAndSettle();
    expect(opened.map((uri)=>uri.toString()),[signed]);
    expect(clipboard,isEmpty);
  });
  testWidgets('replacement while password dialog is open cannot dispatch prior account request', (tester) async {
    final h=fixture();
    await h.boot();
    await pumpScreen(tester,h,const AccountDataScreen());
    await tester.pumpAndSettle();
    await password(tester);
    await replace(h);
    await tester.pumpAndSettle();
    final words=await english();
    await tester.tap(find.text(words.accountDataScreenGetLink));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST',endpoint),isEmpty);
    expect(opened,isEmpty);expect(clipboard,isEmpty);
  });
  testWidgets('late signed capability after replacement is never shown, opened or copied', (tester) async {
    final h=fixture();
    final held=Completer<Object?>();
    h.backend.on('POST',endpoint,(_) => held.future);
    await h.boot();
    await pumpScreen(tester,h,const AccountDataScreen());
    await tester.pumpAndSettle();
    await password(tester);
    final words=await english();
    await tester.tap(find.text(words.accountDataScreenGetLink));
    await tester.pump();
    expect(h.backend.calls('POST',endpoint),hasLength(1));
    await replace(h);
    held.complete(receipt());
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('export-open-confirmed-link')),findsNothing);
    expect(opened,isEmpty);expect(clipboard,isEmpty);
  });
  testWidgets('a retired capability dialog cannot copy or open the old URL', (tester) async {
    final h=fixture();
    h.backend.on('POST',endpoint,(_) => receipt());
    await h.boot();
    await pumpScreen(tester,h,const AccountDataScreen());
    await tester.pumpAndSettle();
    await password(tester);
    final words=await english();
    await tester.tap(find.text(words.accountDataScreenGetLink));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('export-copy-confirmed-link')),findsOneWidget);
    await replace(h);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('export-copy-confirmed-link')));
    await tester.pumpAndSettle();
    expect(opened,isEmpty);expect(clipboard,isEmpty);
  });
}
