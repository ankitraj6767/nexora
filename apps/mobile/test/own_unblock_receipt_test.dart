import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/blocked_screen.dart';

import 'support/harness.dart';

const _list = '/api/v1/graph/blocks';
const _id = '11111111-1111-4111-8111-111111111111';
const _selected = '$_list/$_id';
const _rows = [
  {'userId': _id, 'since': '2026-12-07T10:00:00Z'},
];

Future<void> _confirm(WidgetTester tester, String title) async {
  await tester.tap(find.text(title));
  await tester.pumpAndSettle();
  await tester.tap(find.descendant(
    of: find.byType(AlertDialog),
    matching: find.text(title),
  ));
  await tester.pump();
}

void main() {
  for (final status in [200, 202, 307, 401, 403, 503]) {
    testWidgets('HTTP $status cannot confirm or replay the selected unblock',
        (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', _list, (_) => _rows)
        ..on('DELETE', _selected, (_) => http.Response('', status, headers: {
              if (status == 307) 'location': '/api/v1/graph/blocks/different',
            }));
      await h.boot();
      await pumpScreen(tester, h, const BlockedScreen());
      await tester.pumpAndSettle();
      final words = await english();
      await _confirm(tester, words.actionUnblock);
      await tester.pumpAndSettle();
      expect(find.text(words.blockedScreenUnblockUnconfirmed), findsOneWidget);
      expect(find.text(words.blockedScreenUnblocked), findsNothing);
      expect(h.backend.calls('DELETE', '$_list/*'), hasLength(1));
      expect(h.backend.calls('DELETE', _selected).single.followRedirects, isFalse);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(h.backend.calls('GET', _list), hasLength(1));
      final button = find.widgetWithText(OutlinedButton, words.actionUnblock);
      expect(tester.widget<OutlinedButton>(button).onPressed, isNull);
    });
  }

  testWidgets('a refreshable first 401 never refreshes or repeats the old action',
      (tester) async {
    final h = TestHarness();
    var attempts = 0;
    h.backend
      ..on('GET', _list, (_) => _rows)
      ..on('POST', '/api/v1/auth/refresh', (_) => {
            'accessToken': 'synthetic-would-replay-access',
            'refreshToken': 'synthetic-would-replay-refresh',
          })
      ..on('DELETE', _selected,
          (_) => http.Response('', ++attempts == 1 ? 401 : 204));
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await _confirm(tester, words.actionUnblock);
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    expect(find.text(words.blockedScreenUnblockUnconfirmed), findsOneWidget);
    expect(find.text(words.blockedScreenUnblocked), findsNothing);
  });

  testWidgets('a deliberate check never infers completion from a missing row',
      (tester) async {
    final h = TestHarness();
    var reads = 0;
    h.backend
      ..on('GET', _list, (_) => ++reads == 2 ? [] : _rows)
      ..on('DELETE', _selected, (_) => http.Response('', 503));
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await _confirm(tester, words.actionUnblock);
    await tester.pumpAndSettle();
    expect(find.text(words.blockedScreenUnblockUnconfirmed), findsOneWidget);
    await tester.tap(find.text(words.blockedScreenCheckList));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', _list), hasLength(2));
    expect(find.text(words.blockedScreenUnblockUnconfirmed), findsOneWidget);
    expect(find.text(words.blockedScreenEmptyTitle), findsNothing);
    expect(find.text(words.blockedScreenUnblocked), findsNothing);
    await tester.tap(find.text(words.blockedScreenCheckList));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', _list), hasLength(3));
    expect(find.text(words.blockedScreenUnblockUnconfirmed), findsNothing);
    final button = find.widgetWithText(OutlinedButton, words.actionUnblock);
    expect(tester.widget<OutlinedButton>(button).onPressed, isNotNull);
    expect(find.text(words.blockedScreenUnblocked), findsNothing);
    expect(h.backend.calls('DELETE', '$_list/*'), hasLength(1));
  });

  testWidgets('same active credential with HTTP 204 acknowledges one request',
      (tester) async {
    final h = TestHarness();
    h.backend
      ..on('GET', _list, (_) => _rows)
      ..on('DELETE', _selected, (_) => http.Response('', 204));
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await _confirm(tester, words.actionUnblock);
    await tester.pumpAndSettle();
    expect(find.text(words.blockedScreenUnblocked), findsOneWidget);
    expect(find.text(words.actionUnblock), findsNothing);
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    expect(h.backend.calls('GET', _list), hasLength(1));
  });

  testWidgets('late 401 cannot replay across replacement credentials',
      (tester) async {
    final h = TestHarness();
    final response = Completer<http.Response>();
    var attempts = 0;
    h.backend
      ..on('GET', _list, (_) => _rows)
      ..on('POST', '/api/v1/auth/refresh', (_) => {
            'accessToken': 'synthetic-distinct-replay',
            'refreshToken': 'synthetic-replaced-r',
          })
      ..on('DELETE', _selected,
          (_) => ++attempts == 1 ? response.future : http.Response('', 204));
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await _confirm(tester, words.actionUnblock);
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    await h.services.api.setTokens(const TokenPair(
      accessToken: 'synthetic-next-access',
      refreshToken: 'synthetic-next-refresh',
    ));
    response.complete(http.Response('', 401));
    await tester.pumpAndSettle();
    final actions = h.backend.calls('DELETE', _selected);
    final replayUsedNewToken = actions.any((request) => request.headers.entries.any(
          (header) => header.key.toLowerCase() == 'authorization' &&
              header.value.endsWith('synthetic-distinct-replay'),
        ));
    expect(
      (h.backend.calls('POST', '/api/v1/auth/refresh').length, actions.length, replayUsedNewToken),
      (0, 1, false),
    );
    expect(find.text(words.blockedScreenUnblocked), findsNothing);
  });

  testWidgets('a late HTTP 204 does not cross the same account session change',
      (tester) async {
    final h = TestHarness();
    final held = Completer<http.Response>();
    h.backend
      ..on('GET', _list, (_) => _rows)
      ..on('DELETE', _selected, (_) => held.future);
    await h.boot();
    await pumpScreen(tester, h, const BlockedScreen());
    await tester.pumpAndSettle();
    final words = await english();
    await _confirm(tester, words.actionUnblock);
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    await h.services.api.setTokens(const TokenPair(
      accessToken: 'synthetic-relock-access',
      refreshToken: 'synthetic-relock-refresh',
    ));
    held.complete(http.Response('', 204));
    await tester.pumpAndSettle();
    expect(find.text(words.blockedScreenUnblocked), findsNothing);
    expect(find.text(words.blockedScreenUnblockUnconfirmed), findsNothing);
    expect(h.backend.calls('GET', _list), hasLength(1));
    expect(h.backend.calls('DELETE', '$_list/*'), hasLength(1));
    expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  });
}
