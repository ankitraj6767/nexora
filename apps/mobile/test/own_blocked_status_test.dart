import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/blocked_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/graph/blocks';
const _id = '11111111-1111-4111-8111-111111111111';
const _row = {
  'userId': _id,
  'since': '2026-12-07T10:00:00Z',
};

void main() {
  testWidgets('invalid history is not empty; a deliberate retry can prove empty',
      (tester) async {
    final harness = TestHarness();
    var reads = 0;
    harness.backend.on('GET', _path, (_) {
      reads++;
      return switch (reads) {
        1 => {'partial': []},
        2 => [_row, 'truncated row'],
        3 => FakeBackend.json([_row], 206),
        _ => [],
      };
    });
    await harness.boot();
    await pumpScreen(tester, harness, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    for (var expected = 1; expected <= 3; expected++) {
      expect(harness.backend.calls('GET', _path), hasLength(expected));
      expect(find.text(words.stateErrorTitle), findsOneWidget);
      expect(find.text(words.blockedScreenEmptyTitle), findsNothing);
      expect(find.text(words.actionUnblock), findsNothing);
      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
    }
    expect(find.text(words.blockedScreenEmptyTitle), findsOneWidget);
    final requests = harness.backend.calls('GET', _path);
    expect(requests, hasLength(4));
    expect(requests.every((request) => !request.followRedirects), isTrue);
    expect(harness.backend.calls('DELETE', '$_path/*'), isEmpty);
  });

  testWidgets('blocks never project profile fields outside the native read',
      (tester) async {
    final harness = TestHarness();
    harness.backend.on('GET', _path, (_) => [
          {..._row, 'displayName': 'Unverified synthetic field'},
        ]);
    await harness.boot();
    await pumpScreen(tester, harness, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text(words.actionUnblock), findsOneWidget);
    expect(find.text('Unverified synthetic field'), findsNothing);
    expect(harness.backend.calls('GET', '/api/v1/users/summaries'), isEmpty);
    expect(harness.backend.calls('DELETE', '$_path/*'), isEmpty);
  });

  testWidgets('a late own list cannot cross the same account credential epoch',
      (tester) async {
    final harness = TestHarness();
    final response = Completer<Object?>();
    harness.backend.on('GET', _path, (_) => response.future);
    await harness.boot();
    await pumpScreen(tester, harness, const BlockedScreen());
    await tester.pump();
    expect(harness.backend.calls('GET', _path), hasLength(1));
    await harness.services.api.setTokens(const TokenPair(
      accessToken: 'synthetic-new-list-session',
      refreshToken: 'synthetic-new-list-refresh',
    ));
    response.complete([_row]);
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text(words.stateErrorTitle), findsOneWidget);
    expect(find.text(words.actionUnblock), findsNothing);
    expect(find.text(words.blockedScreenEmptyTitle), findsNothing);
    expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    expect(harness.backend.calls('DELETE', '$_path/*'), isEmpty);
  });

  testWidgets('confirmation from a previous session does not unblock the row',
      (tester) async {
    final harness = TestHarness();
    harness.backend.on('GET', _path, (_) => [_row]);
    await harness.boot();
    await pumpScreen(tester, harness, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await tester.tap(find.text(words.actionUnblock));
    await tester.pumpAndSettle();
    await harness.services.api.setTokens(const TokenPair(
      accessToken: 'synthetic-new-confirm-session',
      refreshToken: 'synthetic-new-confirm-refresh',
    ));
    await tester.pumpAndSettle();
    expect(find.text(words.actionUnblock), findsNothing);
    expect(find.text(words.deleteAccountScreenSessionChanged), findsOneWidget);
    await tester.tap(find.descendant(of: find.byType(AlertDialog), matching: find.text(words.actionClose)));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('DELETE', '$_path/*'), isEmpty);
    expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  });
  testWidgets('already visible private blocked row immediately retires on owner change', (tester) async {
    final h = TestHarness();
    h.backend.on('GET', _path, (_) => [_row]);
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text(words.actionUnblock), findsOneWidget);
    await h.services.api.setTokens(const TokenPair(accessToken:'new-block-owner',refreshToken:'new-block-refresh'));
    await tester.pumpAndSettle();
    expect(find.text(words.actionUnblock), findsNothing);
    expect(find.text(words.stateErrorTitle), findsOneWidget);
    expect(h.backend.calls('GET', _path), hasLength(1));
    expect(h.backend.calls('DELETE', '$_path/*'), isEmpty);
  });

}
