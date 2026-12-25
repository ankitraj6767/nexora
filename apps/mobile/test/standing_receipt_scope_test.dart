import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/standing_screen.dart';

import 'support/harness.dart';

const decision='00000000-0000-4000-8000-000000000801';
const enforcement='00000000-0000-4000-8000-000000000802';
const filedId='00000000-0000-4000-8000-000000000803';
const status='/api/v1/account-status';
const appeals='/api/v1/appeals';
Map<String,Object?> limited()=> {
  'inGoodStanding':false,'activeStrikes':1,'activeStrikeWeight':1,
  'nextStrikeExpiry':null,'restrictions':<Object>[],
  'notices':[{'enforcementId':enforcement,'action':'WARN','reason':'Synthetic enforcement reason',
    'policyRule':'SYNTHETIC','appealable':true,'decisionId':decision,
    'createdAt':'2026-12-01T00:00:00Z','expiresAt':null}],
};
Map<String,Object?> good()=> {
  'inGoodStanding':true,'activeStrikes':0,'activeStrikeWeight':0,
  'nextStrikeExpiry':null,'restrictions':<Object>[],'notices':<Object>[],
};
Map<String,Object?> receipt()=>{'appealId':filedId,'slaDeadline':'2027-01-02T00:00:00Z'};
TestHarness fixture(){
  final h=TestHarness();
  h.backend
    ..on('GET',status,(_) => limited())
    ..on('GET',appeals,(_) => <Object>[]);
  return h;
}
Future<void> replacement(TestHarness h) async {
  await h.services.api.setTokens(const TokenPair(accessToken:'replacement-standing-access',refreshToken:'replacement-standing-refresh'));
  h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-standing-owner'});
  await h.services.session.refreshProfile();
}
Future<void> openForm(WidgetTester tester,TestHarness h) async {
  await h.boot();
  await pumpScreen(tester,h,const StandingScreen());
  await tester.pumpAndSettle();
  final words=await english();
  await tester.ensureVisible(find.text(words.appealAction));
  await tester.tap(find.text(words.appealAction));
  await tester.pumpAndSettle();
  expect(find.byType(AppealForm),findsOneWidget);
  await tester.enterText(find.descendant(of:find.byType(AppealForm),matching:find.byType(TextField)),
    'Synthetic private appeal statement');
}

void main(){
  testWidgets('missing standing receipt is unavailable, not an invented good standing', (tester) async {
    final h=fixture();
    h.backend.on('GET',status,(_) => <String,Object?>{});
    await h.boot();
    await pumpScreen(tester,h,const StandingScreen());
    await tester.pumpAndSettle();
    final words=await english();
    expect(find.text(words.stateErrorTitle),findsOneWidget);
    expect(find.text(words.standingGood),findsNothing);
    expect(find.text(words.appealAction),findsNothing);
    h.backend.on('GET',status,(_) => good());
    await tester.tap(find.text(words.actionRetry));
    await tester.pumpAndSettle();
    expect(find.text(words.standingGood),findsOneWidget);
  });
  test('non-native standing and appeal receipts cannot establish success', () async {
    final h=fixture();
    addTearDown(h.services.dispose);
    await h.boot();
    for(final body in [
      <String,Object?>{},
      {...good(),'activeStrikeWeight':'0'},
      {...good(),'restrictions':[{'capability':'POST_CREATE'}]},
      {...limited(),'notices':[{'appealable':true,'decisionId':decision}]},
    ]) {
      h.backend.on('GET',status,(_) => body);
      await expectLater(h.services.account.status(),throwsFormatException);
    }
    for(final response in [
      FakeBackend.json(receipt(),200),
      FakeBackend.json({'appealId':filedId},201),
      FakeBackend.json({'appealId':'malformed','slaDeadline':'2027-01-02T00:00:00Z'},201),
    ]) {
      h.backend.on('POST',appeals,(_) => response);
      await expectLater(h.services.moderation.appeal(decisionId:decision),throwsA(isA<ApiException>()));
    }
    h.backend.on('POST',appeals,(_) => FakeBackend.json(receipt(),201));
    expect((await h.services.moderation.appeal(decisionId:decision)).appealId,filedId);
  });

  testWidgets('old appeal form clears and cannot send private statement with replacement credentials', (tester) async {
    final h=fixture();
    await openForm(tester,h);
    await replacement(h);
    await tester.pumpAndSettle();
    final words=await english();
    final field=tester.widget<TextField>(find.descendant(of:find.byType(AppealForm),matching:find.byType(TextField)));
    expect(field.controller?.text,isEmpty);
    expect(field.enabled,isFalse);
    final send=tester.widget<FilledButton>(find.widgetWithText(FilledButton,words.appealSubmit));
    expect(send.onPressed,isNull);
    expect(h.backend.calls('POST',appeals),isEmpty);
    expect(find.text('Synthetic enforcement reason'),findsNothing);
  });
  testWidgets('late appeal 201 after replacement gives no confirmation or old private text', (tester) async {
    final h=fixture();
    final held=Completer<Object?>();
    h.backend.on('POST',appeals,(_) => held.future);
    await openForm(tester,h);
    final words=await english();
    await tester.tap(find.widgetWithText(FilledButton,words.appealSubmit));
    await tester.pump();
    expect(h.backend.calls('POST',appeals),hasLength(1));
    await replacement(h);
    held.complete(FakeBackend.json(receipt(),201));
    await tester.pumpAndSettle();
    expect(find.byType(AppealForm),findsOneWidget);
    expect(find.text('Synthetic private appeal statement'),findsNothing);
    expect(find.text(words.appealSent),findsNothing);
    expect(find.text('Synthetic enforcement reason'),findsNothing);
  });
}
