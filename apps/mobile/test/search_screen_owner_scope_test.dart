import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/search/search_screen.dart';

import 'support/harness.dart';

void main() {
  testWidgets('a retired account recent history never appears after late trending completion', (tester) async {
    final h = TestHarness();
    final held = Completer<Object?>();
    h.backend
      ..on('GET','/api/v1/search/recent',(request) => [
        {'query':request.headers['Authorization']=='Bearer access' ? 'first owner private query':'new owner query','searchedAt':'2026-12-12T09:00:00Z'}
      ])
      ..on('GET','/api/v1/search/trending',(request) => request.headers['Authorization']=='Bearer access'
          ? held.future : {'terms':<Object>[]});
    await h.boot();
    await pumpScreen(tester,h,const SearchScreen());
    for (var i=0;i<5;i++) { await tester.pump(const Duration(milliseconds: 50)); }
    expect(h.backend.calls('GET','/api/v1/search/trending'),hasLength(1));

    await h.services.api.setTokens(const TokenPair(accessToken:'replacement-search-access',refreshToken:'replacement-search-refresh'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'new-search-owner'});
    await h.services.session.refreshProfile();
    held.complete({'terms':<Object>[]});
    await tester.pumpAndSettle();
    expect(find.text('first owner private query'),findsNothing);
    expect(find.text('new owner query'),findsOneWidget);
  });

  testWidgets('existing results, query and pending typeahead cannot cross account replacement', (tester) async {
    final h = TestHarness();
    final held = Completer<Object?>();
    h.backend
      ..on('GET','/api/v1/search', (_) => {'results':[
        {'id':'old-private-hit','type':'POST','snippet':'old owner result'}
      ],'hasMore':false})
      ..on('GET','/api/v1/search/users/suggest', (_) => held.future)
      ..on('GET','/api/v1/search/recent', (_) => <Object>[])
      ..on('GET','/api/v1/search/trending', (_) => {'terms':<Object>[]});
    await h.boot();
    await pumpScreen(tester,h,const SearchScreen(initialQuery:'old owner searched words'));
    await tester.pumpAndSettle();
    expect(find.text('old owner result'),findsOneWidget);
    final field = find.byKey(const Key('search-field'));
    await tester.enterText(field,'old owner typed query');
    await tester.pump(const Duration(milliseconds: 300));
    expect(h.backend.calls('GET','/api/v1/search/users/suggest'),hasLength(1));
    await h.services.api.setTokens(const TokenPair(accessToken:'replacement-search-access',refreshToken:'replacement-search-refresh'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'new-search-owner'});
    await h.services.session.refreshProfile();
    held.complete([{'id':'old-suggested-id','type':'USER','handle':'old-suggestion','title':'old owner suggestion'}]);
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(field).controller?.text,isEmpty);
    expect(find.text('old owner result'),findsNothing);
    expect(find.text('old owner suggestion'),findsNothing);
    expect(find.text('old owner typed query'),findsNothing);
  });
}
