import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/settings_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';

import 'support/harness.dart';

const search=Key('settings-hub-search');
const clear=Key('settings-hub-clear-search');
const status='/api/v1/account-status';

Map<String,Object?> limited(String reason)=> {
  'inGoodStanding':false,'activeStrikes':1,'activeStrikeWeight':1,'restrictions':<Object>[],
  'notices':[{'decisionId':'00000000-0000-4000-8000-000000000701','enforcementId':'00000000-0000-4000-8000-000000000702','action':'WARN',
    'appealable':true,'reason':reason,'policyRule':'SYNTHETIC','createdAt':'2026-12-01T00:00:00Z'}],
};
Map<String,Object?> good()=> {'inGoodStanding':true,'activeStrikes':0,'activeStrikeWeight':0,'restrictions':<Object>[],'notices':<Object>[]};

void main(){
  testWidgets('local settings search matches visible titles and descriptions and keeps navigation', (tester) async {
    final h=TestHarness();
    h.backend.on('GET',status,(_) => good());
    await h.boot();
    await pumpScreen(tester,h,const SettingsScreen());
    await tester.pumpAndSettle();
    final words=await english();
    final requests=h.backend.requests.length;
    await tester.enterText(find.byKey(search),'two-factor');
    await tester.pumpAndSettle();
    expect(find.widgetWithText(ListTile,words.settingsSecurity),findsOneWidget);
    expect(find.widgetWithText(ListTile,words.settingsPrivacy),findsNothing);
    expect(h.backend.requests,hasLength(requests));
    await tester.tap(find.byKey(clear));
    await tester.pumpAndSettle();
    final input=tester.widget<TextField>(find.byKey(search));
    expect(input.controller?.text,isEmpty);
    expect(input.focusNode?.hasFocus,isTrue);
    await tester.enterText(find.byKey(search),words.settingsThisDevice);
    await tester.pumpAndSettle();
    expect(find.widgetWithText(ListTile,words.settingsAppearance),findsOneWidget);
    expect(find.widgetWithText(ListTile,words.settingsSecurity),findsNothing);
    await tester.enterText(find.byKey(search),'two-factor');
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ListTile,words.settingsSecurity));
    await tester.pumpAndSettle();
    expect(find.text('route:/settings/security'),findsOneWidget);
    expect(h.backend.requests,hasLength(requests));
  });

  testWidgets('empty results and clear are accessible, no fetch while typing', (tester) async {
    final h=TestHarness();
    h.backend.on('GET',status,(_) => good());
    await h.boot();
    await pumpScreen(tester,h,const SettingsScreen());
    await tester.pumpAndSettle();
    final words=await english();
    final requests=h.backend.requests.length;
    await tester.enterText(find.byKey(search),'no-such-settings-fixture');
    await tester.pumpAndSettle();
    expect(find.text(words.settingsSearchEmptyTitle),findsOneWidget);
    expect(find.text(words.settingsSearchEmptyBody),findsOneWidget);
    expect(find.byTooltip(words.settingsSearchClear),findsOneWidget);
    await tester.tap(find.byKey(clear));
    await tester.pumpAndSettle();
    expect(find.text(words.settingsSearchEmptyTitle),findsNothing);
    expect(find.byKey(const Key('settings-hub-list')),findsOneWidget);
    expect(h.backend.requests,hasLength(requests));
  });

  for(final locale in [const Locale('hi'),const Locale('ar')]){
    testWidgets('search uses actual localized security subtitle in ${locale.languageCode}', (tester) async {
      final h=TestHarness();
      h.backend.on('GET',status,(_) => good());
      await h.boot();
      await pumpScreen(tester,h,const SettingsScreen(),locale:locale);
      await tester.pumpAndSettle();
      final words=L10n.of(tester.element(find.byType(SettingsScreen)));
      await tester.enterText(find.byKey(search),words.settingsHubSecuritySubtitle);
      await tester.pumpAndSettle();
      expect(find.widgetWithText(ListTile,words.settingsSecurity),findsOneWidget);
      expect(find.widgetWithText(ListTile,words.settingsPrivacy),findsNothing);
      expect(find.text(words.settingsSearchEmptyTitle),findsNothing);
    });
  }

  testWidgets('replacement clears already visible private status and local query', (tester) async {
    final h=TestHarness();
    h.backend.on('GET',status,(req)=>req.headers['Authorization']=='Bearer access'
      ? limited('Old account private enforcement reason') : good());
    await h.boot();
    await pumpScreen(tester,h,const SettingsScreen());
    await tester.pumpAndSettle();
    final words=await english();
    expect(find.text('Old account private enforcement reason'),findsOneWidget);
    await tester.enterText(find.byKey(search),words.standingTitle);
    await tester.pumpAndSettle();
    await h.services.api.setTokens(const TokenPair(accessToken:'new-settings-access',refreshToken:'new-settings-refresh'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'new-settings-owner'});
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    expect(find.text('Old account private enforcement reason'),findsNothing);
    expect(tester.widget<TextField>(find.byKey(search)).controller?.text,isEmpty);
    expect(h.backend.calls('GET',status),hasLength(2));
  });

  testWidgets('late private status for retired account never appears', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    h.backend.on('GET',status,(req)=>req.headers['Authorization']=='Bearer access'
      ? held.future : good());
    await h.boot();
    await pumpScreen(tester,h,const SettingsScreen());
    await tester.pump();
    expect(h.backend.calls('GET',status),hasLength(1));
    await h.services.api.setTokens(const TokenPair(accessToken:'new-settings-access',refreshToken:'new-settings-refresh'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'new-settings-owner'});
    await h.services.session.refreshProfile();
    held.complete(limited('Retired synthetic private reason'));
    await tester.pumpAndSettle();
    expect(find.text('Retired synthetic private reason'),findsNothing);
    expect(h.backend.calls('GET',status),hasLength(2));
  });
}
