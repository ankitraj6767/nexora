import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/auth/forgot_password_screen.dart';
import 'package:nexora_mobile/src/features/auth/register_screen.dart';
import 'package:nexora_mobile/src/features/auth/reset_password_screen.dart';
import 'package:nexora_mobile/src/services/session_controller.dart';

import 'support/harness.dart';

/// 22 characters of base64url: the shape the server mints.
const inviteToken = 'AbCdEfGhIjKlMnOpQrSt-_';

/// `GET /meta/config` with the SMS capability (`capabilities.phoneSignIn`) set as given.
void smsCapability(TestHarness harness, {required bool on}) {
  harness.backend.on('GET', '/api/v1/meta/config', (_) => {
        'capabilities': {'phoneSignIn': on},
      });
}

Future<void> tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> enterVisible(WidgetTester tester, Finder finder, String text) async {
  await tester.ensureVisible(finder);
  await tester.enterText(finder, text);
}

void main() {
  group('phone-first registration', () {
    testWidgets('the phone option is hidden when the server cannot text', (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: false);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const RegisterScreen());
      await tester.pumpAndSettle();

      expect(find.text(l10n.authChannelPhone), findsNothing);
      expect(find.byType(SegmentedButton<RegisterMethod>), findsNothing);
      expect(find.widgetWithText(TextField, l10n.registerScreenEmail), findsOneWidget);
    });

    testWidgets('texts a code, then creates the account with the invite and signs in', (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: true);
      harness.backend
        ..on('POST', '/api/v1/auth/register/phone/start', (_) => FakeBackend.json({
              'destinationHint': '+91 ******3210',
              'channel': 'SMS',
              'validForSeconds': 600,
            }, 202))
        ..on('POST', '/api/v1/auth/register/phone/verify', (_) => {
              'tokenType': 'Bearer',
              'accessToken': 'phone-access',
              'expiresIn': 900,
              'refreshToken': 'phone-refresh',
            })
        ..on('GET', '/api/v1/users/me', (_) => viewerProfile);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const RegisterScreen(inviteToken: inviteToken));
      await tester.pumpAndSettle();

      expect(find.text(l10n.authChannelPhone), findsOneWidget);
      await tapVisible(tester, find.text(l10n.authChannelPhone));
      expect(find.text(l10n.registerScreenInvitedPhone), findsOneWidget);
      expect(find.widgetWithText(TextField, l10n.registerScreenEmail), findsNothing);

      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenName), 'Ravi');
      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenUsername), 'Ravi');
      await enterVisible(
          tester, find.widgetWithText(TextField, l10n.phoneSignInNumberLabel), '+91 98765 43210');
      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenCountry), 'in');
      await tapVisible(tester, find.text(l10n.registerScreenTapToChoose));
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();

      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.phoneSignInSendCode));
      final start = jsonDecode(
          harness.backend.calls('POST', '/api/v1/auth/register/phone/start').single.body) as Map;
      expect(start['phoneE164'], '+91 98765 43210');
      expect(start.containsKey('phone'), isFalse);
      expect(start['locale'], 'en');
      expect(find.text(l10n.registerScreenPhoneCodeSent('+91 ******3210')), findsOneWidget);

      // A malformed code is refused before a request.
      await enterVisible(tester, find.widgetWithText(TextField, l10n.phoneSignInCodeLabel), '123');
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.authCreateAccount));
      expect(find.text(l10n.phoneSignInCodeInvalid), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/auth/register/phone/verify'), isEmpty);

      await enterVisible(tester, find.widgetWithText(TextField, l10n.phoneSignInCodeLabel), '123456');
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.authCreateAccount));

      final verify = jsonDecode(
          harness.backend.calls('POST', '/api/v1/auth/register/phone/verify').single.body) as Map;
      final birthDate = verify['birthDate'] as String;
      expect(RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(birthDate), isTrue);
      expect(Map.of(verify)..remove('birthDate'), {
        'phone': '+91 98765 43210',
        'code': '123456',
        'handle': 'ravi',
        'displayName': 'Ravi',
        'country': 'IN',
        'locale': 'en',
        'inviteToken': inviteToken,
      });
      // No password typed, so none is sent: the account signs in by texted code.
      expect(verify.containsKey('password'), isFalse);

      // The same session hand-off as email verification.
      expect(harness.services.session.status, AuthStatus.signedIn);
      expect(harness.storage['nx_access_token'], 'phone-access');
      expect(harness.storage['nx_refresh_token'], 'phone-refresh');
    });

    testWidgets('shows the server\'s refusal, e.g. a wrong code', (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: true);
      harness.backend
        ..on('POST', '/api/v1/auth/register/phone/start',
            (_) => FakeBackend.json({'destinationHint': '+44 ******0000', 'channel': 'SMS'}, 202))
        ..on('POST', '/api/v1/auth/register/phone/verify', (_) => FakeBackend.json({
              'error': {'code': 'OTP_INVALID', 'message': "That code isn't correct."},
            }, 401));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const RegisterScreen());
      await tester.pumpAndSettle();

      await tapVisible(tester, find.text(l10n.authChannelPhone));
      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenName), 'Ravi');
      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenUsername), 'ravi');
      await enterVisible(
          tester, find.widgetWithText(TextField, l10n.phoneSignInNumberLabel), '+447700900000');
      await enterVisible(tester, find.widgetWithText(TextField, l10n.registerScreenCountry), 'GB');
      await tapVisible(tester, find.text(l10n.registerScreenTapToChoose));
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.phoneSignInSendCode));
      await enterVisible(tester, find.widgetWithText(TextField, l10n.phoneSignInCodeLabel), '000000');
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.authCreateAccount));

      expect(find.text("That code isn't correct."), findsOneWidget);
      expect(harness.services.session.status, isNot(AuthStatus.signedIn));
    });
  });

  group('phone password recovery', () {
    testWidgets('forgot password offers phone only with the SMS capability, and texts the code',
        (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: true);
      harness.backend.on('POST', '/api/v1/auth/password/forgot/phone', (_) => http.Response('', 202));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const ForgotPasswordScreen());
      await tester.pumpAndSettle();

      await tapVisible(tester, find.text(l10n.authChannelPhone));
      await enterVisible(tester, find.widgetWithText(TextFormField, l10n.phoneSignInNumberLabel), '+919876543210');
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.forgotPasswordSubmit));

      final body = jsonDecode(
          harness.backend.calls('POST', '/api/v1/auth/password/forgot/phone').single.body) as Map;
      expect(body['phone'], '+919876543210');
      expect(find.text(l10n.forgotPasswordPhoneSent), findsOneWidget);

      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.forgotPasswordHaveCode));
      expect(find.text('route:/reset-password?phone=%2B919876543210'), findsOneWidget);
    });

    testWidgets('forgot password has no phone option without the capability', (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: false);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const ForgotPasswordScreen());
      await tester.pumpAndSettle();
      expect(find.text(l10n.authChannelPhone), findsNothing);
      expect(find.widgetWithText(TextFormField, l10n.registerScreenEmail), findsOneWidget);
    });

    testWidgets('reset by phone sends number, code and new password, then returns to sign-in',
        (tester) async {
      final harness = TestHarness(signedIn: false);
      smsCapability(harness, on: true);
      harness.backend.on('POST', '/api/v1/auth/password/reset/phone', (_) => http.Response('', 204));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const ResetPasswordScreen(phone: '+919876543210'));
      await tester.pumpAndSettle();

      await enterVisible(tester, find.widgetWithText(TextFormField, l10n.phoneSignInCodeLabel), '654321');
      await enterVisible(
          tester, find.widgetWithText(TextFormField, l10n.resetPasswordTitle), 'a long new passphrase');
      await enterVisible(tester, find.widgetWithText(TextFormField, l10n.resetPasswordConfirmLabel),
          'a long new passphrase');
      await tapVisible(tester, find.widgetWithText(FilledButton, l10n.settingsChangePassword));

      final body = jsonDecode(
          harness.backend.calls('POST', '/api/v1/auth/password/reset/phone').single.body) as Map;
      expect(body, {'phone': '+919876543210', 'code': '654321', 'newPassword': 'a long new passphrase'});
      expect(find.text('route:/login'), findsOneWidget);
    });
  });
}
