import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/auth/passkey_sign_in.dart';
import 'package:nexora_mobile/src/models/app_config.dart';
import 'package:passkeys/types.dart';

/// `POST /auth/webauthn/login/options` → the platform `AuthenticateRequestType` for a passwordless passkey
/// sign-in. Pure mapping, so it is tested without a platform channel: what the OS sheet is asked for is exactly
/// what the server issued, for this build's relying party only.
void main() {
  const rpId = 'nexora.example';

  Map<String, dynamic> options({
    String rpId = rpId,
    String challenge = 'c2VydmVyLWNoYWxsZW5nZQ',
    Object? userVerification = 'required',
    List<dynamic> allowCredentials = const [],
  }) =>
      {
        'challenge': challenge,
        'rpId': rpId,
        'timeoutMs': 120000,
        'allowCredentials': allowCredentials,
        'userVerification': userVerification,
      };

  group('passkeyLoginRequest', () {
    test('carries the server challenge, rp id, timeout and required user verification', () {
      final request = passkeyLoginRequest(options(), expectedRpId: rpId)!;

      expect(request.relyingPartyId, rpId);
      expect(request.challenge, 'c2VydmVyLWNoYWxsZW5nZQ');
      expect(request.timeout, 120000);
      expect(request.userVerification, 'required');
      expect(request.mediation, MediationType.Required);
    });

    test('an empty allow-list becomes "any discoverable credential" (null), not an empty filter', () {
      final request = passkeyLoginRequest(options(), expectedRpId: rpId)!;

      expect(request.allowCredentials, isNull);
    });

    test('offers passkeys from another device, since no account has been chosen yet', () {
      final request = passkeyLoginRequest(options(), expectedRpId: rpId)!;

      expect(request.preferImmediatelyAvailableCredentials, isFalse);
    });

    test('user verification defaults to required when the server leaves it out', () {
      final request =
          passkeyLoginRequest(options(userVerification: null), expectedRpId: rpId)!;

      expect(request.userVerification, 'required');
    });

    test('a non-empty allow-list is passed through with its transports', () {
      final request = passkeyLoginRequest(
        options(allowCredentials: [
          {
            'id': 'Y3JlZA',
            'transports': ['internal', 'hybrid'],
          },
          {'transports': <String>[]}, // no id: dropped rather than sent as an empty credential
        ]),
        expectedRpId: rpId,
      )!;

      expect(request.allowCredentials, hasLength(1));
      expect(request.allowCredentials!.single.id, 'Y3JlZA');
      expect(request.allowCredentials!.single.type, 'public-key');
      expect(request.allowCredentials!.single.transports, ['internal', 'hybrid']);
    });

    test('options for another relying party are refused before the OS sheet opens', () {
      expect(passkeyLoginRequest(options(rpId: 'elsewhere.example'), expectedRpId: rpId), isNull);
    });

    test('a build with no relying party configured never builds a request', () {
      expect(passkeyLoginRequest(options(rpId: ''), expectedRpId: ''), isNull);
    });

    test('options without a challenge are refused', () {
      expect(passkeyLoginRequest(options(challenge: ''), expectedRpId: rpId), isNull);
    });
  });

  group('passwordlessPasskeyAvailable', () {
    test('is off on a build without NEXORA_PASSKEY_RP_ID, whatever the server says', () {
      final config = AppConfig.fromJson({
        'capabilities': {'passkeySignIn': true},
      });
      // Tests run without the dart-define, so the build half is false.
      expect(passwordlessPasskeyAvailable(config), isFalse);
      expect(config.passkeySignInAvailable, isTrue);
    });

    test('the capability is false on a server that predates it', () {
      expect(AppConfig.fallback.passkeySignInAvailable, isFalse);
    });
  });
}
