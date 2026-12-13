import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/settings/sessions_screen.dart';

import 'support/harness.dart';

const _list = '/api/v1/auth/sessions';
const _mutation = '$_list/revoke-others';
const _currentOnlyJson =
    '[{"sessionId":"11111111-1111-4111-8111-111111111111","platform":"ios","current":true}]';
const _sessions = [
  {
    'sessionId': '11111111-1111-4111-8111-111111111111',
    'platform': 'ios',
    'current': true,
  },
  {
    'sessionId': '22222222-2222-4222-8222-222222222222',
    'platform': 'macos',
    'current': false,
  },
];

Future<void> _confirm(
  WidgetTester tester,
  String control,
  String confirm,
) async {
  await tester.tap(find.text(control));
  await tester.pumpAndSettle();
  await tester.tap(
    find.descendant(of: find.byType(AlertDialog), matching: find.text(confirm)),
  );
  await tester.pumpAndSettle();
}

void main() {
  for (final (tag, response) in [
    ('202 Accepted', FakeBackend.json({'sessionsEnded': 1}, 202)),
    ('204 empty', FakeBackend.json(null, 204)),
    ('negative', FakeBackend.json({'sessionsEnded': -1})),
    ('noninteger', FakeBackend.json({'sessionsEnded': 1.5})),
    ('unknown type', FakeBackend.json({'sessionsEnded': '1'})),
    ('overflow', FakeBackend.json({'sessionsEnded': 2147483648})),
    ('malformed', http.Response('not a receipt', 200)),
    (
      'wrong media type',
      http.Response(
        '{"sessionsEnded":1}',
        200,
        headers: {'content-type': 'text/plain'},
      ),
    ),
    ('missing media type', http.Response('{"sessionsEnded":0}', 200)),
    (
      'ranged 200',
      http.Response(
        '{"sessionsEnded":1}',
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'bytes 0-18/100',
        },
      ),
    ),
    ('408 timeout', FakeBackend.json(null, 408)),
    ('502 upstream', FakeBackend.json(null, 502)),
    (
      'redirect',
      http.Response('', 307, headers: {'location': '/api/v1/auth/logout'}),
    ),
  ]) {
    testWidgets('$tag is unconfirmed, with a read-only explicit recheck', (
      tester,
    ) async {
      final h = TestHarness();
      h.backend
        ..on('GET', _list, (_) => _sessions)
        ..on('POST', _mutation, (request) {
          expect(request.followRedirects, isFalse);
          return response;
        });
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const SessionsScreen());
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', _mutation), isEmpty);
      await _confirm(
        tester,
        words.settingsSignOutEverywhere,
        words.sessionsScreenOthersConfirm,
      );
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsOneWidget,
      );
      expect(find.text(words.sessionsScreenOthersEnded), findsNothing);
      expect(h.backend.calls('GET', _list), hasLength(1));
      expect(h.backend.calls('POST', _mutation), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/auth/logout'), isEmpty);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      final button = find.ancestor(
        of: find.text(words.settingsSignOutEverywhere),
        matching: find.byWidgetPredicate((widget) => widget is OutlinedButton),
      );
      expect(tester.widget<OutlinedButton>(button).onPressed, isNull);
      await tester.tap(find.text(words.sessionsScreenReloadDevices));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(2));
      expect(h.backend.calls('POST', _mutation), hasLength(1));
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsNothing,
      );
    });
  }

  testWidgets(
    'only a fresh exact current-device list clears an uncertain outcome',
    (tester) async {
      const newCurrentId = '33333333-3333-4333-8333-333333333333';
      final h = TestHarness();
      var reads = 0;
      h.backend
        ..on('GET', _list, (request) {
          reads++;
          if (reads > 1) expect(request.followRedirects, isFalse);
          return switch (reads) {
            1 => _sessions,
            2 => <String, Object>{
              'unexpectedCredential': 'synthetic-do-not-display',
            },
            3 => [_sessions.first, ..._sessions],
            4 => [
              {'sessionId': newCurrentId, 'current': true},
            ],
            5 => FakeBackend.json([_sessions.first], 206),
            6 => FakeBackend.json({
              'error': {'message': 'synthetic-do-not-display'},
            }, 401),
            7 => http.Response(
              _currentOnlyJson,
              200,
              headers: {
                'content-type': 'application/json',
                'content-range': 'bytes 0-69/100',
              },
            ),
            8 => http.Response(_currentOnlyJson, 200),
            9 => http.Response(
              _currentOnlyJson,
              200,
              headers: {'content-type': 'text/plain'},
            ),
            _ => [
              {
                ..._sessions.first,
                'unexpectedCredential': 'synthetic-do-not-display',
              },
            ],
          };
        })
        ..on('POST', _mutation, (_) => FakeBackend.json(null, 502));
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const SessionsScreen());
      await tester.pumpAndSettle();
      await _confirm(
        tester,
        words.settingsSignOutEverywhere,
        words.sessionsScreenOthersConfirm,
      );
      for (var expectedCalls = 2; expectedCalls <= 9; expectedCalls++) {
        await tester.tap(find.text(words.sessionsScreenReloadDevices));
        await tester.pumpAndSettle();
        expect(h.backend.calls('GET', _list), hasLength(expectedCalls));
        expect(
          find.text(words.sessionsScreenRevocationUnconfirmed),
          findsOneWidget,
        );
        expect(find.text('Mac'), findsOneWidget);
        expect(find.text(words.settingsThisDevice), findsOneWidget);
        expect(find.text('synthetic-do-not-display'), findsNothing);
      }
      await tester.tap(find.text(words.sessionsScreenReloadDevices));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(10));
      expect(h.backend.calls('POST', _mutation), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(find.text(words.settingsThisDevice), findsOneWidget);
      expect(find.text('Mac'), findsNothing);
      expect(find.text('synthetic-do-not-display'), findsNothing);
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsNothing,
      );
      expect(find.text(words.sessionsScreenOthersEnded), findsNothing);
      expect(find.text(words.sessionsScreenNoOtherRevocations), findsNothing);
    },
  );

  for (final count in [0, 1]) {
    testWidgets('a valid 200 count $count controls the positive message', (
      tester,
    ) async {
      final h = TestHarness();
      h.backend
        ..on('GET', _list, (_) => _sessions)
        ..on('POST', _mutation, (_) => {'sessionsEnded': count});
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const SessionsScreen());
      await tester.pumpAndSettle();
      await _confirm(
        tester,
        words.settingsSignOutEverywhere,
        words.sessionsScreenOthersConfirm,
      );
      expect(h.backend.calls('POST', _mutation), hasLength(1));
      expect(h.backend.calls('GET', _list), hasLength(2));
      expect(
        find.text(words.sessionsScreenOthersEnded),
        count > 0 ? findsOneWidget : findsNothing,
      );
      expect(
        find.text(words.sessionsScreenNoOtherRevocations),
        count == 0 ? findsOneWidget : findsNothing,
      );
    });
  }

  testWidgets(
    'pending bulk confirmation cannot issue another sign-out or refresh',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', _list, (_) => _sessions)
        ..on('POST', _mutation, (_) => held.future);
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const SessionsScreen());
      await tester.pumpAndSettle();
      try {
        await _confirm(
          tester,
          words.settingsSignOutEverywhere,
          words.sessionsScreenOthersConfirm,
        );
        final control = find.ancestor(
          of: find.text(words.settingsSignOutEverywhere),
          matching: find.byWidgetPredicate(
            (widget) => widget is OutlinedButton,
          ),
        );
        expect(tester.widget<OutlinedButton>(control).onPressed, isNull);
        final item = tester.widget<IconButton>(
          find.byWidgetPredicate(
            (widget) =>
                widget is IconButton &&
                widget.tooltip == words.sessionsScreenEndTooltip,
          ),
        );
        expect(item.onPressed, isNull);
        expect(h.backend.calls('POST', _mutation), hasLength(1));
        expect(h.backend.calls('GET', _list), hasLength(1));
        expect(h.backend.calls('DELETE', '$_list/*'), isEmpty);
        expect(find.text(words.sessionsScreenOthersEnded), findsNothing);
      } finally {
        held.complete({'sessionsEnded': 1});
        await tester.pumpAndSettle();
      }
      expect(find.text(words.sessionsScreenOthersEnded), findsOneWidget);
      expect(h.backend.calls('POST', _mutation), hasLength(1));
    },
  );

  testWidgets('a late positive receipt cannot confirm an expired session', (
    tester,
  ) async {
    final h = TestHarness();
    final held = Completer<Object?>();
    h.backend
      ..on('GET', _list, (_) => _sessions)
      ..on('POST', _mutation, (_) => held.future);
    await h.boot();
    final words = await english();
    await pumpScreen(tester, h, const SessionsScreen());
    await tester.pumpAndSettle();
    await _confirm(
      tester,
      words.settingsSignOutEverywhere,
      words.sessionsScreenOthersConfirm,
    );
    try {
      expect(h.backend.calls('POST', _mutation), hasLength(1));
      await h.services.api.clear();
    } finally {
      held.complete({'sessionsEnded': 1});
      await tester.pumpAndSettle();
    }
    expect(find.text(words.sessionsScreenOthersEnded), findsNothing);
    expect(find.text(words.sessionsScreenNoOtherRevocations), findsNothing);
    expect(h.backend.calls('GET', _list), hasLength(1));
    expect(h.backend.calls('POST', _mutation), hasLength(1));
    expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  });

  testWidgets('credential refusal is not replayed or reported as a success', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend
      ..on('GET', _list, (_) => _sessions)
      ..on(
        'POST',
        _mutation,
        (_) => FakeBackend.json({
          'error': {
            'code': 'UNAUTHENTICATED',
            'message': 'Synthetic credential refusal',
          },
        }, 401),
      );
    await h.boot();
    final words = await english();
    await pumpScreen(tester, h, const SessionsScreen());
    await tester.pumpAndSettle();
    await _confirm(
      tester,
      words.settingsSignOutEverywhere,
      words.sessionsScreenOthersConfirm,
    );
    expect(find.text('Synthetic credential refusal'), findsOneWidget);
    expect(find.text(words.sessionsScreenOthersEnded), findsNothing);
    expect(h.backend.calls('POST', _mutation), hasLength(1));
    expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
    expect(h.backend.calls('GET', _list), hasLength(1));
  });
}
