import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:passkeys/authenticator.dart';
import 'package:passkeys/types.dart';

import '../../config/environment.dart';
import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/auth.dart';
import '../../services/services.dart';

/// Whether the second-factor step may offer a passkey: the build is configured for the platform
/// authenticator (`NEXORA_PASSKEY_RP_ID`, see README → Passkeys) and the server listed `webauthn` among the
/// account's methods. Neither alone is enough — a button for a factor the account lacks, or one the OS will
/// refuse for this build, is a button that always fails.
bool passkeySignInAvailable(List<String> methods) =>
    Environment.passkeysConfigured && methods.contains('webauthn');

/// The outcome of [signInWithPasskey]: a session, a cancellation, or a message to show.
sealed class PasskeySignInOutcome {
  const PasskeySignInOutcome();
}

class PasskeySignedIn extends PasskeySignInOutcome {
  const PasskeySignedIn(this.result);
  final LoginResult result;
}

class PasskeyCancelled extends PasskeySignInOutcome {
  const PasskeyCancelled();
}

class PasskeyFailed extends PasskeySignInOutcome {
  const PasskeyFailed(this.message, {this.ticketSpent = false});
  final String message;

  /// The ticket is no longer usable (expired, spent, attempts exhausted): only the password step issues a
  /// new one, so the screen goes back to it.
  final bool ticketSpent;
}

/// The WebAuthn assertion ceremony for the second factor of a sign-in, mirroring the web `/login/mfa`
/// passkey button: options against the MFA ticket, the platform sheet, then the signed response back.
///
/// This is the passkey as a **second factor** — both routes take the ticket from the password step — so
/// it never runs before a password (or a provider sign-in) has been accepted. Signing in with a passkey
/// alone is [signInWithPasskeyAlone], below. The relying-party id is checked against the build's before the OS
/// sheet opens, as enrolment does, so a build pointed at another deployment says so plainly.
Future<PasskeySignInOutcome> signInWithPasskey(BuildContext context, String mfaTicket) async {
  final l10n = L10n.of(context);
  final auth = NexoraScope.of(context).auth;
  try {
    final options = await auth.passkeyAssertionOptions(mfaTicket);
    final rpId = options['rpId'] as String? ?? '';
    if (rpId != Environment.passkeyRpId) return PasskeyFailed(l10n.passkeyWrongServer);
    final request = AuthenticateRequestType(
      relyingPartyId: rpId,
      challenge: options['challenge'] as String? ?? '',
      timeout: (options['timeoutMs'] as num?)?.toInt(),
      userVerification: options['userVerification'] as String? ?? 'required',
      allowCredentials: [
        for (final credential
            in (options['allowCredentials'] as List<dynamic>? ?? const []).whereType<Map<String, dynamic>>())
          if (credential['id'] is String)
            CredentialType(
              type: 'public-key',
              id: credential['id'] as String,
              transports: (credential['transports'] as List<dynamic>? ?? const [])
                  .whereType<String>()
                  .toList(growable: false),
            ),
      ],
      mediation: MediationType.Required,
      // Offer only credentials this device holds; the account's other devices are what a code is for.
      preferImmediatelyAvailableCredentials: true,
    );
    final response = await PasskeyAuthenticator().authenticate(request);
    final result = await auth.completePasskeyAssertion(
      mfaTicket: mfaTicket,
      responseJson: jsonEncode(response.toJson()),
    );
    return PasskeySignedIn(result);
  } on PasskeyAuthCancelledException {
    return const PasskeyCancelled();
  } on NoCredentialsAvailableException {
    return PasskeyFailed(l10n.passkeySignInNoneOnDevice);
  } on DomainNotAssociatedException {
    return PasskeyFailed(l10n.passkeyNotAssociated);
  } on DeviceNotSupportedException {
    return PasskeyFailed(l10n.passkeyUnsupported);
  } on PasskeyUnsupportedException {
    return PasskeyFailed(l10n.passkeyUnsupported);
  } on ApiException catch (e) {
    // SESSION_REVOKED: the ticket is dead. Anything else (a signature that did not verify) leaves it usable.
    return PasskeyFailed(e.message, ticketSpent: e.code == 'SESSION_REVOKED');
  } on PlatformException {
    return PasskeyFailed(l10n.passkeySignInFailed);
  } catch (_) {
    return PasskeyFailed(l10n.passkeySignInFailed);
  }
}

// ------------------------------------------------------------------ passwordless sign-in

/// Whether the sign-in screen may offer "Sign in with a passkey" before anything else: the build is configured
/// for the platform authenticator (`NEXORA_PASSKEY_RP_ID`) and the server reports `capabilities.passkeySignIn`.
bool passwordlessPasskeyAvailable(AppConfig config) =>
    Environment.passkeysConfigured && config.passkeySignInAvailable;

/// Maps `POST /auth/webauthn/login/options` onto the platform request, or null when the options cannot be used.
///
/// Null for options naming a relying party other than [expectedRpId] — the OS would refuse them anyway, with an
/// error that reads as a broken phone rather than a build pointed at another server — and for options with no
/// challenge. `allowCredentials` is the server's, empty for this ceremony and passed on as null: the
/// authenticator offers whichever of its own passkeys belong to the relying party, and the one picked names
/// the account. User verification defaults to `required`, which the server demands here whatever it says.
///
/// Unlike the second-factor request, credentials on another device are allowed
/// (`preferImmediatelyAvailableCredentials: false`): with no account chosen yet, the platform's "use a passkey
/// from another device" option is the only way in for somebody whose passkey lives on their other phone.
AuthenticateRequestType? passkeyLoginRequest(
  Map<String, dynamic> options, {
  String expectedRpId = Environment.passkeyRpId,
}) {
  final rpId = options['rpId'] as String? ?? '';
  final challenge = options['challenge'] as String? ?? '';
  if (rpId.isEmpty || rpId != expectedRpId || challenge.isEmpty) return null;
  final userVerification = options['userVerification'] as String?;
  final allowed = [
    for (final credential
        in (options['allowCredentials'] as List<dynamic>? ?? const []).whereType<Map<String, dynamic>>())
      if (credential['id'] is String)
        CredentialType(
          type: 'public-key',
          id: credential['id'] as String,
          transports: (credential['transports'] as List<dynamic>? ?? const [])
              .whereType<String>()
              .toList(growable: false),
        ),
  ];
  return AuthenticateRequestType(
    relyingPartyId: rpId,
    challenge: challenge,
    timeout: (options['timeoutMs'] as num?)?.toInt(),
    userVerification:
        userVerification == null || userVerification.isEmpty ? 'required' : userVerification,
    // Null, not an empty list, is the plugin's "any discoverable credential for this relying party" — the
    // same value its own fromJson produces for an empty allow-list.
    allowCredentials: allowed.isEmpty ? null : allowed,
    mediation: MediationType.Required,
    preferImmediatelyAvailableCredentials: false,
  );
}

/// Signs in with a passkey and nothing else, mirroring the web `/login` "Sign in with a passkey" button.
///
/// Fresh options (a single-use, device-bound challenge), the platform sheet, then the signed response back to
/// `POST /auth/webauthn/login`. The result is the same [LoginResult] a password sign-in returns, so the caller
/// hands it to the same code path. Every refusal of the passkey itself is the server's one
/// `PASSKEY_NOT_ACCEPTED`, shown as the server words it.
Future<PasskeySignInOutcome> signInWithPasskeyAlone(BuildContext context) async {
  final l10n = L10n.of(context);
  final auth = NexoraScope.of(context).auth;
  try {
    final options = await auth.passkeyLoginOptions();
    final request = passkeyLoginRequest(options);
    if (request == null) return PasskeyFailed(l10n.passkeyWrongServer);
    final response = await PasskeyAuthenticator().authenticate(request);
    final result = await auth.completePasskeyLogin(jsonEncode(response.toJson()));
    return PasskeySignedIn(result);
  } on PasskeyAuthCancelledException {
    return const PasskeyCancelled();
  } on NoCredentialsAvailableException {
    return PasskeyFailed(l10n.passkeyLoginNoneOnDevice);
  } on DomainNotAssociatedException {
    return PasskeyFailed(l10n.passkeyNotAssociated);
  } on DeviceNotSupportedException {
    return PasskeyFailed(l10n.passkeyUnsupported);
  } on PasskeyUnsupportedException {
    return PasskeyFailed(l10n.passkeyUnsupported);
  } on ApiException catch (e) {
    return PasskeyFailed(e.message);
  } on PlatformException {
    return PasskeyFailed(l10n.passkeyLoginFailed);
  } catch (_) {
    return PasskeyFailed(l10n.passkeyLoginFailed);
  }
}
