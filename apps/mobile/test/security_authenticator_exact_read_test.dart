import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const _path = '/api/v1/auth/mfa';
const _signIns = '/api/v1/auth/signins';
const _retryKey = Key('authenticator-status-retry');
final _retry = find.byKey(_retryKey);

Map<String, Object?> _status(bool enrolled, {bool passkeyOnly = false}) => {
  'totpEnrolled': enrolled,
  'recoveryCodesRemaining': enrolled ? 3 : 0,
  'methods': [
    if (enrolled) ...['totp', 'recovery-code'],
    if (passkeyOnly) 'webauthn',
  ],
  'webauthnCredentials': passkeyOnly ? 1 : 0,
  'webauthnAvailable': true,
};

Future<void> _open(WidgetTester tester, TestHarness h) async {
  tester.view.physicalSize = const Size(800, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  h.backend
    ..on('GET', '/api/v1/auth/webauthn/credentials', (_) => <Object?>[])
    ..on('GET', _signIns, (_) => <Object?>[]);
  await bootApp(tester, h);
  GoRouter.of(
    tester.element(find.byType(HomeShell)),
  ).push('/settings/security');
  await tester.pumpAndSettle();
  expect(find.byType(SecurityScreen), findsOneWidget);
}

Future<Finder> _section() async {
  final words = await english();
  return find.ancestor(
    of: find.text(words.securityScreenAuthenticatorApp),
    matching: find.byType(SettingsSection),
  );
}

Future<void> _unknown() async {
  final words = await english();
  final panel = await _section();
  for (final label in [
    words.privacyScreenValueOff,
    words.privacyScreenValueOn,
    words.securityScreenSetUp,
    words.notificationSettingsScreenTurnOff,
    words.securityScreenRecoveryCodes,
  ]) {
    expect(
      find.descendant(of: panel, matching: find.text(label)),
      findsNothing,
    );
  }
  expect(find.descendant(of: panel, matching: _retry), findsOneWidget);
  expect(
    find.descendant(of: panel, matching: find.text(words.stateErrorGeneric)),
    findsOneWidget,
  );
}

Future<void> _confirmed(bool enrolled) async {
  final words = await english();
  final panel = await _section();
  expect(find.descendant(of: panel, matching: _retry), findsNothing);
  expect(
    find.descendant(
      of: panel,
      matching: find.text(
        enrolled ? words.privacyScreenValueOn : words.privacyScreenValueOff,
      ),
    ),
    findsOneWidget,
  );
  expect(
    find.descendant(
      of: panel,
      matching: find.text(
        enrolled
            ? words.notificationSettingsScreenTurnOff
            : words.securityScreenSetUp,
      ),
    ),
    findsOneWidget,
  );
  expect(
    find.descendant(
      of: panel,
      matching: find.text(words.securityScreenRecoveryCodes),
    ),
    enrolled ? findsOneWidget : findsNothing,
  );
}

void _noAuthWrites(TestHarness h) {
  expect(
    h.backend.requests.where(
      (r) => r.url.path.startsWith('/api/v1/auth/') && r.method != 'GET',
    ),
    isEmpty,
  );
}

void main() {
  final invalid = <(String, Object?)>[
    ('absent flag', _status(false)..remove('totpEnrolled')),
    ('old shortcut', {'totp': true}),
    ('non-boolean value', {..._status(false), 'totpEnrolled': 'false'}),
    ('contradictory methods', {..._status(true), 'methods': <Object?>[]}),
    ('incomplete counters', _status(true)..remove('recoveryCodesRemaining')),
    (
      'empty body',
      http.Response('', 200, headers: {'content-type': 'application/json'}),
    ),
    ('unexpected partial status', FakeBackend.json(_status(true), 206)),
    (
      'malformed JSON',
      http.Response('{', 200, headers: {'content-type': 'application/json'}),
    ),
    (
      'mismatched media',
      http.Response(
        jsonEncode(_status(true)),
        200,
        headers: {'content-type': 'text/plain'},
      ),
    ),
  ];
  for (final (name, reply) in invalid) {
    testWidgets('$name is not a confirmed Authenticator state', (tester) async {
      final h = TestHarness();
      h.backend.on('GET', _path, (_) => reply);
      await _open(tester, h);
      await _unknown();
      final words = await english();
      expect(find.text(words.settingsChangePassword), findsOneWidget);
      expect(h.backend.calls('GET', _path).length, 1);
      expect(h.backend.calls('GET', _signIns).length, 1);
      expect(h.backend.calls('GET', _path).single.followRedirects, isFalse);
      _noAuthWrites(h);
    });
  }

  for (final on in [true, false]) {
    testWidgets('a real $on factor status shows the ordinary control only', (
      tester,
    ) async {
      final h = TestHarness();
      h.backend.on('GET', _path, (_) => _status(on, passkeyOnly: !on));
      await _open(tester, h);
      await _confirmed(on);
      expect(h.backend.calls('GET', _path).length, 1);
      _noAuthWrites(h);
    });
  }

  testWidgets(
    'unavailable primary factor read preserves neutral screen Retry',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _path,
        (_) => FakeBackend.json({
          'error': {
            'code': 'UNAVAILABLE',
            'message': 'A fictional upstream error',
          },
        }, 503),
      );
      await _open(tester, h);
      final words = await english();
      final err = find.byType(ErrorStateView);
      expect(err, findsOneWidget);
      expect(find.text('A fictional upstream error'), findsNothing);
      expect(find.text(words.securityScreenSetUp), findsNothing);
      expect(h.backend.calls('GET', _path).length, 1);
      expect(h.backend.calls('GET', _signIns), isEmpty);
      h.backend.on('GET', _path, (_) => _status(true));
      await tester.tap(
        find.descendant(
          of: err,
          matching: find.widgetWithText(OutlinedButton, words.actionRetry),
        ),
      );
      await tester.pumpAndSettle();
      await _confirmed(true);
      expect(h.backend.calls('GET', _path).length, 2);
      _noAuthWrites(h);
    },
  );

  testWidgets('isolated Retry reads only the existing factor status', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _path, (_) => <String, Object?>{});
    await _open(tester, h);
    await _unknown();
    final before = h.backend.requests.length;
    h.backend.on('GET', _path, (_) => _status(true));
    await tester.tap(_retry);
    await tester.pumpAndSettle();
    await _confirmed(true);
    expect(h.backend.requests.skip(before).map((r) => (r.method, r.url.path)), [
      ('GET', _path),
    ]);
    _noAuthWrites(h);
  });

  for (final sameActor in [true, false]) {
    testWidgets(
      'ordinary renewal retires a pending old factor read: $sameActor',
      (tester) async {
        final h = TestHarness();
        h.backend.on('GET', _path, (_) => <String, Object?>{});
        await _open(tester, h);
        await _unknown();
        final delayed = Completer<Object?>();
        h.backend.on('GET', _path, (_) => delayed.future);
        await tester.tap(_retry);
        await tester.pump();
        expect(h.backend.calls('GET', _path).length, 2);
        h.backend.on(
          'GET',
          '/api/v1/users/me',
          (_) => {
            ...viewerProfile,
            if (!sameActor) 'userId': 'new-synthetic-account-owner',
          },
        );
        await h.services.session.adoptSession(
          const TokenPair(
            accessToken: 'renewed-fixture-session',
            refreshToken: 'renewed-fixture-refresh',
          ),
        );
        await tester.pumpAndSettle();
        delayed.complete(_status(true));
        await tester.pumpAndSettle();
        await _unknown();
        expect(h.backend.calls('GET', _path).length, 2);
        h.backend.on('GET', _path, (_) => _status(false));
        await tester.tap(_retry);
        await tester.pumpAndSettle();
        await _confirmed(false);
        expect(h.backend.calls('GET', _path).length, 3);
        _noAuthWrites(h);
      },
    );
  }
  testWidgets('an already visible factor is retired without a new read', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _path, (_) => _status(true));
    await _open(tester, h);
    await _confirmed(true);
    await h.services.session.adoptSession(
      const TokenPair(
        accessToken: 'replacement-fixture-session',
        refreshToken: 'replacement-fixture-refresh',
      ),
    );
    await tester.pumpAndSettle();
    await _unknown();
    expect(h.backend.calls('GET', _path).length, 1);
    _noAuthWrites(h);
  });
}
