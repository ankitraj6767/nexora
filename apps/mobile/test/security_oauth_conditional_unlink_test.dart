import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';

import 'support/harness.dart';

const oauth = '/api/v1/auth/oauth';
const unlink = '$oauth/google/unlink';
const firstLink = '2026-12-12T09:00:00.123456789Z';
const secondLink = '2026-12-12T09:00:01.987654321Z';
const firstEmail = 'synthetic-first@example.invalid';
const secondEmail = 'synthetic-second@example.invalid';

Map<String, Object?> status({String? stamp = firstLink, String email = firstEmail,
    bool linked = true}) => {
  'providers': ['GOOGLE'], 'connected': [
    if (linked) {'provider': 'GOOGLE', 'email': email, 'linkedAt': ?stamp},
  ], 'confirmWith': 'password', 'hasPassword': true,
};

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on('GET', '/api/v1/auth/mfa', (_) => {
      'totpEnrolled': false, 'recoveryCodesRemaining': 0, 'methods': <String>[],
      'webauthnCredentials': 0, 'webauthnAvailable': false,
    })
    ..on('GET', '/api/v1/auth/webauthn/credentials', (_) => <Object>[])
    ..on('GET', '/api/v1/auth/signins', (_) => <Object>[])
    ..on('GET', oauth, (_) => status());
  return h;
}

Future<void> open(WidgetTester tester, TestHarness h) async {
  tester.view.physicalSize = const Size(900, 1350);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester, h, const SecurityScreen());
  await tester.pumpAndSettle();
}

Future<void> confirm(WidgetTester tester) async {
  final l10n = await english();
  await tester.tap(find.text(l10n.securityScreenDisconnect));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField).last, 'synthetic-password');
  await tester.tap(find.widgetWithText(TextButton, l10n.securityScreenDisconnect).last);
  await tester.pumpAndSettle();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('raw linked-at precision is preserved and only an exact empty 204 confirms', () async {
    final h = fixture();
    addTearDown(h.services.dispose);
    await h.boot();
    final receipt = (await h.services.account.connectedAccounts()).linked('GOOGLE')!;
    expect(receipt.linkedAtReceipt, firstLink);
    expect(receipt.linkedAt!.toIso8601String(), isNot(firstLink));
    for (final response in [
      http.Response('', 200),
      http.Response('unexpected', 204),
      FakeBackend.json({'error': {'code': 'CONFLICT', 'message': 'Review current linkage'}}, 409),
    ]) {
      h.backend.on('POST', unlink, (request) {
        expect(jsonDecode(request.body), {'expectedLinkedAt': firstLink, 'currentPassword': 'synthetic-password'});
        return response;
      });
      await expectLater(h.services.account.unlink('google',
          expectedLinkedAt: receipt.linkedAtReceipt!, currentPassword: 'synthetic-password'),
          throwsA(isA<ApiException>()));
    }
    h.backend.on('POST', unlink, (_) => http.Response('', 204));
    await h.services.account.unlink('google', expectedLinkedAt: receipt.linkedAtReceipt!);
    expect(h.backend.calls('POST', unlink), hasLength(4));

    for (final bad in ['', '2026-02-31T00:00:00Z', '2026-12-12T09:00:00+00:00']) {
      await expectLater(h.services.account.unlink('google', expectedLinkedAt: bad), throwsA(isA<ApiException>()));
    }
    expect(h.backend.calls('POST', unlink), hasLength(4));
  });

  test('old held 204 receipt cannot confirm after credentials retire', () async {
    final h = fixture();
    addTearDown(h.services.dispose);
    await h.boot();
    final started = Completer<void>();
    final release = Completer<void>();
    h.backend.on('POST', unlink, (_) async {
      started.complete();
      await release.future;
      return http.Response('', 204);
    });
    final pending = h.services.account.unlink('google', expectedLinkedAt: firstLink);
    final assertion = expectLater(pending, throwsA(isA<ApiException>()));
    await started.future;
    await h.services.api.setTokens(const TokenPair(accessToken: 'replacement', refreshToken: 'replacement-refresh'));
    release.complete();
    await assertion;
    expect(h.backend.calls('POST', unlink), hasLength(1));
  });

  testWidgets('stale disconnect shows current own linked account; another confirmation uses only new timestamp', (tester) async {
    final h = fixture();
    var current = status();
    h.backend.on('GET', oauth, (_) => current);
    h.backend.on('POST', unlink, (request) {
      final body = jsonDecode(request.body) as Map;
      if (body['expectedLinkedAt'] == firstLink) {
        current = status(stamp: secondLink, email: secondEmail);
        return FakeBackend.json({'error': {'code': 'CONFLICT', 'message': 'Review current linkage'}}, 409);
      }
      expect(body['expectedLinkedAt'], secondLink);
      current = status(linked: false);
      return http.Response('', 204);
    });
    await open(tester, h);
    expect(find.text(firstEmail), findsOneWidget);
    await confirm(tester);
    expect(h.backend.calls('POST', unlink), hasLength(1));
    expect(find.text(firstEmail), findsNothing);
    expect(find.text(secondEmail), findsOneWidget);
    await confirm(tester);
    expect(h.backend.calls('POST', unlink), hasLength(2));
    expect(find.text(secondEmail), findsNothing);
  });

  testWidgets('missing timestamp remains visible but cannot dispatch a conditional disconnect', (tester) async {
    final h = fixture();
    h.backend.on('GET', oauth, (_) => status(stamp: null));
    await open(tester, h);
    final l10n = await english();
    expect(find.text(firstEmail), findsOneWidget);
    final button = tester.widget<TextButton>(find.widgetWithText(TextButton, l10n.securityScreenDisconnect));
    expect(button.onPressed, isNull);
    expect(h.backend.calls('POST', unlink), isEmpty);
  });
}
