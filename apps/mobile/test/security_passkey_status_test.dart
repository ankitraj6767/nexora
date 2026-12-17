import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';

import 'support/harness.dart';

const _credentials = '/api/v1/auth/webauthn/credentials';
const _mfa = '/api/v1/auth/mfa';
const _signIns = '/api/v1/auth/signins';
const _id = '11111111-1111-7111-8111-111111111111';
const _createdAt = '2026-12-16T09:30:00.000012Z';
const _key = {
  'id': _id,
  'label': 'Synthetic backup key',
  'backedUp': true,
  'userVerificationCapable': true,
  'createdAt': _createdAt,
};

void _noMutationsOrRefresh(TestHarness h) {
  expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  expect(
    h.backend.requests.where(
      (r) => r.url.path.startsWith(_credentials) && r.method != 'GET',
    ),
    isEmpty,
  );
}

Future<void> _open(WidgetTester tester, TestHarness h, {bool hasPasskey = false}) async {
  tester.view.physicalSize = const Size(800, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  h.backend
    ..on('GET', _mfa, (_) => {
      'totpEnrolled': false,
      'recoveryCodesRemaining': 0,
      'methods': [if (hasPasskey) 'webauthn'],
      'webauthnCredentials': hasPasskey ? 1 : 0,
      'webauthnAvailable': true,
    })
    ..on('GET', _signIns, (_) => <Object>[]);
  await h.boot();
  await pumpScreen(tester, h, const SecurityScreen());
  await tester.pumpAndSettle();
  expect(find.byType(SecurityScreen), findsOneWidget);
}

void main() {
  test('only the complete native list supplies own passkey display metadata', () async {
    final h = TestHarness();
    h.backend.on('GET', _credentials, (_) => [_key]);
    await h.boot();
    final passkeys = await h.services.account.ownPasskeys();
    expect(passkeys?.single, (
      id: _id,
      label: 'Synthetic backup key',
      createdAt: DateTime.parse(_createdAt),
    ));
    final request = h.backend.calls('GET', _credentials).single;
    expect(request.followRedirects, isFalse);
    expect(request.headers['authorization'], 'Bearer access');
    _noMutationsOrRefresh(h);
  });

  for (final (name, result) in <(String, Object)>[
    ('shape alias', {'items': <Object>[]}),
    ('malformed row', [{..._key, 'backedUp': 'true'}]),
    ('impossible UTC date', [{..._key, 'createdAt': '2026-12-32T09:30:00Z'}]),
    ('duplicate own id', [_key, _key]),
    ('partial response', FakeBackend.json(<Object>[], 206)),
    ('revoked response', FakeBackend.json(<Object>[], 401)),
    ('redirect', FakeBackend.json(<Object>[], 307)),
    ('wrong media', http.Response('[]', 200, headers: {'content-type': 'text/plain'})),
    ('partial header', http.Response(
      jsonEncode(<Object>[]),
      200,
      headers: {'content-type': 'application/json', 'content-range': 'bytes 0-1/8'},
    )),
  ]) {
    test('$name cannot be mistaken for no registered passkeys', () async {
      final h = TestHarness();
      h.backend.on('GET', _credentials, (_) => result);
      await h.boot();
      expect(await h.services.account.ownPasskeys(), isNull);
      expect(h.backend.calls('GET', _credentials), hasLength(1));
      _noMutationsOrRefresh(h);
    });
  }

  test('a delayed old session response cannot supply passkey metadata after adoption', () async {
    final h = TestHarness();
    final dispatched = Completer<void>();
    final response = Completer<List<Map<String, Object>>>();
    h.backend.on('GET', _credentials, (_) {
      dispatched.complete();
      return response.future;
    });
    await h.boot();
    final read = h.services.account.ownPasskeys();
    await dispatched.future;
    h.backend.on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId': 'u-second'});
    await h.services.session.adoptSession(
      const TokenPair(accessToken: 'other-account', refreshToken: 'other-refresh'),
    );
    response.complete([_key]);
    expect(await read, isNull);
    expect(h.backend.calls('GET', _credentials), hasLength(1));
    _noMutationsOrRefresh(h);
  });

  testWidgets('unavailable passkeys retry separately and only an exact empty list says none', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _credentials, (_) => FakeBackend.json(<Object>[], 503));
    await _open(tester, h);
    final words = await english();
    final retry = find.byKey(const Key('passkeys-status-retry'));
    expect(find.text(words.securityScreenPasskeysUnavailable), findsOneWidget);
    expect(find.text(words.securityScreenNoPasskeys), findsNothing);
    expect(find.text(words.settingsChangePassword), findsOneWidget);
    expect(h.backend.calls('GET', _credentials), hasLength(1));

    h.backend.on('GET', _credentials, (_) => <Object>[]);
    await tester.ensureVisible(retry);
    await tester.tap(retry);
    await tester.pumpAndSettle();
    expect(find.text(words.securityScreenNoPasskeys), findsOneWidget);
    expect(find.text(words.securityScreenPasskeysUnavailable), findsNothing);
    expect(retry, findsNothing);
    expect(h.backend.calls('GET', _credentials), hasLength(2));
    expect(h.backend.calls('GET', _mfa), hasLength(1));
    expect(h.backend.calls('GET', _signIns), hasLength(1));
    _noMutationsOrRefresh(h);
  });

  testWidgets('a visible key and its remove control retire when the mounted account changes', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _credentials, (_) => [_key]);
    await _open(tester, h, hasPasskey: true);
    final words = await english();
    expect(find.text('Synthetic backup key'), findsOneWidget);
    expect(find.byTooltip(words.actionRemove), findsOneWidget);
    h.backend.on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId': 'u-second'});
    await h.services.session.adoptSession(
      const TokenPair(accessToken: 'other-account', refreshToken: 'other-refresh'),
    );
    await tester.pumpAndSettle();

    expect(find.byType(SecurityScreen), findsOneWidget);
    expect(find.text('Synthetic backup key'), findsNothing);
    expect(find.byTooltip(words.actionRemove), findsNothing);
    expect(find.text(words.securityScreenPasskeysUnavailable), findsOneWidget);
    expect(find.text(words.securityScreenNoPasskeys), findsNothing);
    expect(h.backend.calls('GET', _credentials), hasLength(1));
    _noMutationsOrRefresh(h);
  });
}
