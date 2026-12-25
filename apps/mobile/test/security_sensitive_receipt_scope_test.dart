import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';

import 'support/harness.dart';

const mfa = '/api/v1/auth/mfa';
const totp = '$mfa/totp';
const regen = '$mfa/recovery-codes';
const phone = '/api/v1/auth/contact/phone';
const oauth = '/api/v1/auth/oauth';
const stepUp = '/api/v1/auth/step-up';
const syntheticSecret = 'SYNTHETIC-NOT-A-REAL-SECRET';
const syntheticUri =
    'otpauth://totp/Synthetic?secret=SYNTHETIC-NOT-A-REAL-SECRET';
const syntheticCodes = ['synthetic-code-one', 'synthetic-code-two'];
const syntheticPhone = '+00 •••• 01';
const syntheticEmail = 'synthetic-linked@example.invalid';

Map<String, Object?> status(bool enrolled) => {
  'totpEnrolled': enrolled,
  'recoveryCodesRemaining': enrolled ? 2 : 0,
  'methods': enrolled ? ['totp', 'recovery-code'] : <String>[],
  'webauthnCredentials': 0,
  'webauthnAvailable': false,
};

TestHarness fixture({bool enrolled = false}) {
  final h = TestHarness();
  h.backend
    ..on('GET', mfa, (_) => status(enrolled))
    ..on('GET', '/api/v1/auth/webauthn/credentials', (_) => <Object>[])
    ..on('GET', '/api/v1/auth/signins', (_) => <Object>[]);
  return h;
}

Map<String, Object?> maskedPhone() => {
  'available': true,
  'number': syntheticPhone,
  'lastDigits': '01',
  'confirmWith': 'password',
  'allowedPrefixes': ['+00'],
};
Map<String, Object?> connected() => {
  'providers': ['GOOGLE'],
  'connected': [
    {'provider': 'GOOGLE', 'email': syntheticEmail},
  ],
  'confirmWith': 'password',
  'hasPassword': true,
};
Map<String, Object?> enrolment() => {
  'secret': syntheticSecret,
  'provisioningUri': syntheticUri,
  'issuer': 'Synthetic',
};
Map<String, Object?> codes() => {'codes': syntheticCodes, 'shownOnce': true};

Future<void> open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
}) async {
  tester.view.physicalSize = const Size(900, 1350);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester, h, const SecurityScreen());
  if (settle) await tester.pumpAndSettle();
}

Future<void> replaceOwner(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-security-fixture',
      refreshToken: 'replacement-security-refresh',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-security-owner'},
  );
  await h.services.session.refreshProfile();
}

void main() {
  test(
    'authenticator and step-up require exact native response shape, no partial material',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      h.backend.on('POST', totp, (_) => enrolment());
      expect(
        (await h.services.account.beginTotpEnrolment())['provisioningUri'],
        syntheticUri,
      );
      h.backend.on('POST', totp, (_) => FakeBackend.json(enrolment(), 201));
      await expectLater(
        h.services.account.beginTotpEnrolment(),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'POST',
        regen,
        (_) => {'codes': syntheticCodes, 'shownOnce': false},
      );
      await expectLater(
        h.services.account.regenerateRecoveryCodes(),
        throwsA(isA<ApiException>()),
      );
      h.backend.on('POST', regen, (_) => codes());
      expect(
        await h.services.account.regenerateRecoveryCodes(),
        syntheticCodes,
      );
      h.backend.on('DELETE', totp, (_) => FakeBackend.json(null, 200));
      await expectLater(
        h.services.account.disableTotp(),
        throwsA(isA<ApiException>()),
      );
      h.backend.on('DELETE', totp, (_) => FakeBackend.json(null, 204));
      await h.services.account.disableTotp();
      h.backend.on('POST', stepUp, (_) => {});
      await expectLater(
        h.services.auth.stepUp('000000'),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'POST',
        stepUp,
        (_) => {'steppedUpAt': '2026-12-12T09:00:00Z', 'validForSeconds': 900},
      );
      await h.services.auth.stepUp('000000');
    },
  );

  testWidgets(
    'held old phone receipt cannot populate or dispatch next private read under replacement account',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on('GET', phone, (_) => held.future);
      h.backend.on('GET', oauth, (_) => connected());
      await open(tester, h, settle: false);
      for (var i = 0; i < 15 && h.backend.calls('GET', phone).isEmpty; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(h.backend.calls('GET', phone), hasLength(1));
      await replaceOwner(h);
      held.complete(maskedPhone());
      await tester.pumpAndSettle();
      expect(find.text(syntheticPhone), findsNothing);
      expect(find.text(syntheticEmail), findsNothing);
      expect(h.backend.calls('GET', oauth), isEmpty);
    },
  );

  testWidgets('visible masked contact status disappears on owner retirement', (
    tester,
  ) async {
    final h = fixture();
    h.backend
      ..on('GET', phone, (_) => maskedPhone())
      ..on('GET', oauth, (_) => connected());
    await open(tester, h);
    expect(find.text(syntheticPhone), findsOneWidget);
    expect(find.text(syntheticEmail), findsOneWidget);
    await replaceOwner(h);
    await tester.pumpAndSettle();
    expect(find.text(syntheticPhone), findsNothing);
    expect(find.text(syntheticEmail), findsNothing);
  });

  testWidgets(
    'actual setup link is available to explicit copy only, and retires before confirm',
    (tester) async {
      final h = fixture();
      h.backend.on('POST', totp, (_) => enrolment());
      final copied = <String>[];
      final channel =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      channel.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          copied.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(
        () => channel.setMockMethodCallHandler(SystemChannels.platform, null),
      );
      await open(tester, h);
      final words = await english();
      await tester.tap(find.text(words.securityScreenSetUp));
      await tester.pumpAndSettle();
      expect(find.text(syntheticSecret), findsOneWidget);
      expect(find.text(words.securityScreenCopySetupLink), findsOneWidget);
      expect(copied, isEmpty);
      await tester.tap(find.text(words.securityScreenCopySetupLink));
      await tester.pumpAndSettle();
      expect(copied, [syntheticUri]);
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.text(syntheticSecret), findsNothing);
      expect(find.text(words.securityScreenCopySetupLink), findsNothing);
      expect(find.text(words.securityScreenTurnOnTotp), findsNothing);
      expect(h.backend.calls('POST', '$totp/confirm'), isEmpty);
    },
  );

  testWidgets(
    'shown-once recovery dialog removes codes and copy action on owner retirement',
    (tester) async {
      final h = fixture(enrolled: true);
      h.backend.on('POST', regen, (_) => codes());
      await open(tester, h);
      final words = await english();
      await tester.tap(find.text(words.securityScreenRegenerate));
      await tester.pumpAndSettle();
      expect(find.text(syntheticCodes.join('\n')), findsOneWidget);
      expect(find.text(words.securityScreenCopyAndClose), findsOneWidget);
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.text(syntheticCodes.join('\n')), findsNothing);
      expect(find.text(words.securityScreenCopyAndClose), findsNothing);
      expect(h.backend.calls('POST', regen), hasLength(1));
    },
  );

  testWidgets(
    'session retirement while step-up dialog is open prevents sensitive retry',
    (tester) async {
      final h = fixture(enrolled: true);
      h.backend.on(
        'POST',
        regen,
        (_) => FakeBackend.json({
          'error': {
            'code': 'STEP_UP_REQUIRED',
            'message': 'Synthetic verification required',
          },
        }, 403),
      );
      await open(tester, h);
      final words = await english();
      await tester.tap(find.text(words.securityScreenRegenerate));
      await tester.pumpAndSettle();
      expect(find.text(words.stepUpCodeLabel), findsOneWidget);
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.text(words.stepUpCodeLabel), findsNothing);
      expect(find.text(words.actionConfirm), findsNothing);
      expect(h.backend.calls('POST', stepUp), isEmpty);
      expect(h.backend.calls('POST', regen), hasLength(1));
    },
  );
  testWidgets(
    'exact step-up success retries only once for same owner and displays confirmed codes',
    (tester) async {
      final h = fixture(enrolled: true);
      var requests = 0;
      h.backend
        ..on('POST', regen, (_) {
          if (++requests == 1) {
            return FakeBackend.json({
              'error': {
                'code': 'STEP_UP_REQUIRED',
                'message': 'Synthetic confirmation required',
              },
            }, 403);
          }
          return codes();
        })
        ..on(
          'POST',
          stepUp,
          (_) => {
            'steppedUpAt': '2026-12-12T09:00:00Z',
            'validForSeconds': 900,
          },
        );
      await open(tester, h);
      final words = await english();
      await tester.tap(find.text(words.securityScreenRegenerate));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), '000000');
      await tester.tap(find.text(words.actionConfirm));
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', stepUp), hasLength(1));
      expect(h.backend.calls('POST', regen), hasLength(2));
      expect(find.text(syntheticCodes.join('\n')), findsOneWidget);
    },
  );

  testWidgets(
    'retired modal does not resurrect when observed profile returns to previous actor',
    (tester) async {
      final h = fixture(enrolled: true);
      h.backend.on('POST', regen, (_) => codes());
      await open(tester, h);
      final words = await english();
      await tester.tap(find.text(words.securityScreenRegenerate));
      await tester.pumpAndSettle();
      expect(find.text(syntheticCodes.join('\n')), findsOneWidget);
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'other-observed-actor'},
      );
      await h.services.session.refreshProfile();
      await tester.pumpAndSettle();
      expect(find.text(syntheticCodes.join('\n')), findsNothing);
      h.backend.on('GET', '/api/v1/users/me', (_) => viewerProfile);
      await h.services.session.refreshProfile();
      await tester.pumpAndSettle();
      expect(find.text(syntheticCodes.join('\n')), findsNothing);
      expect(find.text(words.securityScreenCopyAndClose), findsNothing);
    },
  );
}
