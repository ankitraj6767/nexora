import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/communities/communities_screen.dart';

import 'support/harness.dart';

const countPath='/api/v1/communities/invites/count';
const trayKey=Key('community-invites-open');

Finder badge(String text) => find.descendant(of:find.byKey(trayKey),matching:find.text(text));
String? tooltip(WidgetTester tester) => tester.widget<IconButton>(find.byKey(trayKey)).tooltip;

Future<void> returnFromTray(WidgetTester tester) async {
  final router=GoRouter.of(tester.element(find.byKey(trayKey)));
  await tester.tap(find.byKey(trayKey));
  await tester.pumpAndSettle();
  router.pop();
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('same-owner 503 preserves last exact badge and explicit stale tooltip; confirmed zero clears it', (tester) async {
    final h=TestHarness();
    h.backend.on('GET',countPath,(_) => {'pending':3});
    await h.boot();
    await pumpScreen(tester,h,const CommunitiesScreen());
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(badge('3'),findsOneWidget);
    expect(tooltip(tester),l10n.communitiesInvitations);

    h.backend.on('GET',countPath,(_) => FakeBackend.json({'error':{'code':'DEPENDENCY_UNAVAILABLE','message':'Uncertain'}},503));
    await returnFromTray(tester);
    expect(badge('3'),findsOneWidget);
    expect(tooltip(tester),l10n.communitiesInviteCountLastKnown(3));

    h.backend.on('GET',countPath,(_) => {'pending':0});
    await returnFromTray(tester);
    expect(badge('3'),findsNothing);
    expect(tooltip(tester),l10n.communitiesInvitations);
  });

  testWidgets('newer same-owner count beats late earlier receipt', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    var calls=0;
    h.backend.on('GET',countPath,(_) => ++calls==1 ? held.future : {'pending':2});
    await h.boot();
    await pumpScreen(tester,h,const CommunitiesScreen());
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(tooltip(tester),l10n.communitiesInviteCountUnavailable);
    await returnFromTray(tester);
    expect(badge('2'),findsOneWidget);
    held.complete({'pending':9});
    await tester.pumpAndSettle();
    expect(badge('2'),findsOneWidget);
    expect(badge('9'),findsNothing);
    expect(tooltip(tester),l10n.communitiesInvitations);
  });

  testWidgets('replacement resets old confirmed badge and cannot inherit late old result', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    var oldCalls=0;
    final replacement=Completer<Object?>();
    h.backend.on('GET',countPath,(request) {
      if(request.headers['Authorization']!='Bearer access') return replacement.future;
      return ++oldCalls==1 ? {'pending':7} : held.future;
    });
    await h.boot();
    await pumpScreen(tester,h,const CommunitiesScreen());
    await tester.pumpAndSettle();
    expect(badge('7'),findsOneWidget);
    await returnFromTray(tester);
    await h.services.api.setTokens(const TokenPair(accessToken:'replacement-badge',refreshToken:'replacement-badge-r'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-badge-owner'});
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    final l10n=await english();
    expect(badge('7'),findsNothing);
    expect(tooltip(tester),l10n.communitiesInviteCountUnavailable);
    held.complete({'pending':9});
    replacement.complete({'pending':1});
    await tester.pumpAndSettle();
    expect(badge('1'),findsOneWidget);
    expect(badge('9'),findsNothing);
    expect(badge('7'),findsNothing);
  });
}
