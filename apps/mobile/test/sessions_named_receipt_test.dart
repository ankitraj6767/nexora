import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/sessions_screen.dart';

import 'support/harness.dart';

const _list = '/api/v1/auth/sessions';
const _selected = '$_list/22222222-2222-4222-8222-222222222222';
const _current = '$_list/11111111-1111-4111-8111-111111111111';
const _other = '$_list/33333333-3333-4333-8333-333333333333';
const _devices = [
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
  {
    'sessionId': '33333333-3333-4333-8333-333333333333',
    'platform': 'web',
    'current': false,
  },
];

Finder _tile(String name) =>
    find.ancestor(of: find.text(name), matching: find.byType(ListTile));
Finder _end(String name) =>
    find.descendant(of: _tile(name), matching: find.byType(IconButton));

Future<void> _open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await pumpScreen(tester, h, const SessionsScreen());
  await tester.pumpAndSettle();
}

Future<void> _chooseMac(WidgetTester tester) async {
  await tester.ensureVisible(_end('Mac'));
  await tester.tap(_end('Mac'));
  await tester.pump();
  // The per-attempt progress indicator intentionally remains live while the dialog is open.
  await tester.pump(const Duration(milliseconds: 400));
}

Future<void> _approve(WidgetTester tester) async {
  final words = await english();
  await tester.tap(
    find.descendant(
      of: find.byType(AlertDialog),
      matching: find.text(words.sessionsScreenEndConfirm),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
}

Future<void> _relock(TestHarness h) => h.services.api.setTokens(
  const TokenPair(
    accessToken: 'synthetic-device-new-session',
    refreshToken: 'synthetic-device-new-refresh',
  ),
);

void main() {
  testWidgets(
    'only an exact selected device 204 confirms without loading again',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', _list, (_) => _devices)
        ..on('DELETE', _selected, (_) => http.Response('', 204));
      await _open(tester, h);
      final words = await english();
      expect(_end('iPhone or iPad'), findsNothing);
      expect(h.backend.calls('DELETE', _selected), isEmpty);
      await _chooseMac(tester);
      expect(h.backend.calls('DELETE', _selected), isEmpty);
      await _approve(tester);
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(1));
      expect(h.backend.calls('DELETE', _selected), hasLength(1));
      expect(
        h.backend.calls('DELETE', _selected).single.followRedirects,
        isFalse,
      );
      expect(h.backend.calls('DELETE', _current), isEmpty);
      expect(h.backend.calls('DELETE', _other), isEmpty);
      expect(find.text('Mac'), findsNothing);
      expect(find.text('Web browser'), findsOneWidget);
      expect(find.text(words.sessionsScreenEnded), findsOneWidget);
    },
  );

  for (final (reason, receipt) in [
    ('202', http.Response('', 202)),
    ('404', FakeBackend.json(null, 404)),
    ('503', FakeBackend.json(null, 503)),
    ('redirect', http.Response('', 307, headers: {'location': _current})),
    ('retired credential', FakeBackend.json(null, 401)),
  ]) {
    testWidgets('$reason stays neutral until a deliberate exact read', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend
        ..on('GET', _list, (_) {
          reads++;
          return switch (reads) {
            1 => _devices,
            2 => FakeBackend.json([
              _devices[0],
              {'unknown': 'invalid'},
            ]),
            _ => [_devices[0], _devices[2]],
          };
        })
        ..on('DELETE', _selected, (_) => receipt);
      await _open(tester, h);
      final words = await english();
      await _chooseMac(tester);
      await _approve(tester);
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(1));
      expect(h.backend.calls('DELETE', _selected), hasLength(1));
      expect(
        h.backend.calls('DELETE', _selected).single.followRedirects,
        isFalse,
      );
      expect(h.backend.calls('DELETE', _current), isEmpty);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(find.text(words.sessionsScreenEnded), findsNothing);
      expect(find.text('Mac'), findsOneWidget);
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsOneWidget,
      );
      expect(tester.widget<IconButton>(_end('Mac')).onPressed, isNull);

      final refresh = find.text(words.sessionsScreenReloadDevices);
      await tester.ensureVisible(refresh);
      await tester.tap(refresh);
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(2));
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsOneWidget,
      );
      expect(find.text('Mac'), findsOneWidget);
      await tester.tap(refresh);
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _list), hasLength(3));
      expect(
        find.text(words.sessionsScreenRevocationUnconfirmed),
        findsNothing,
      );
      expect(find.text(words.sessionsScreenEnded), findsNothing);
      expect(find.text('Mac'), findsNothing);
      expect(find.text('Web browser'), findsOneWidget);
      expect(h.backend.calls('DELETE', _selected), hasLength(1));
    });
  }

  testWidgets(
    'confirmation cannot write after the selected session epoch retires',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', _list, (_) => _devices)
        ..on('DELETE', _selected, (_) => http.Response('', 204));
      await _open(tester, h);
      await _chooseMac(tester);
      await _relock(h);
      await _approve(tester);
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', _selected), isEmpty);
      expect(h.backend.calls('GET', _list), hasLength(1));
    },
  );

  testWidgets('a late named 204 is ignored after its session epoch retires', (
    tester,
  ) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend
      ..on('GET', _list, (_) => _devices)
      ..on('DELETE', _selected, (_) => pending.future);
    await _open(tester, h);
    final words = await english();
    await _chooseMac(tester);
    await _approve(tester);
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    await _relock(h);
    pending.complete(http.Response('', 204));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', _list), hasLength(1));
    expect(h.backend.calls('DELETE', _selected), hasLength(1));
    expect(find.text('Mac'), findsOneWidget);
    expect(find.text(words.sessionsScreenEnded), findsNothing);
    expect(find.text(words.sessionsScreenRevocationUnconfirmed), findsNothing);
  });
}
