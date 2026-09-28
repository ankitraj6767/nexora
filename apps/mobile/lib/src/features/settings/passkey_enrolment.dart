import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:passkeys/authenticator.dart';
import 'package:passkeys/types.dart';

import '../../config/environment.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/services.dart';
import '../../widgets/states.dart';

/// Adds a passkey on this device: the WebAuthn registration ceremony against
/// `POST /auth/webauthn/registration/options` and `POST /auth/webauthn/registration`, with the platform
/// authenticator (Credential Manager on Android, ASAuthorization on iOS) through the `passkeys` plugin.
///
/// Only reachable when [Environment.passkeysConfigured]: the platform refuses a relying party the app is
/// not associated with, and that association is native setup this code cannot verify (README → Passkeys).
/// The server's relying-party id is also checked against the build's before the sheet opens, so a build
/// pointed at a different deployment says so instead of failing inside the OS dialog.
///
/// Returns true when a passkey was added.
Future<bool> enrolPasskey(BuildContext context) async {
  final l10n = L10n.of(context);
  final services = NexoraScope.of(context);
  final label = await _askLabel(context);
  if (label == null || !context.mounted) return false;

  try {
    final options = await services.account.passkeyRegistrationOptions();
    final rpId = options['rpId'] as String? ?? '';
    if (rpId != Environment.passkeyRpId) {
      if (context.mounted) showMessage(context, l10n.passkeyWrongServer, isError: true);
      return false;
    }
    final request = RegisterRequestType(
      challenge: options['challenge'] as String? ?? '',
      relyingParty: RelyingPartyType(name: options['rpName'] as String? ?? rpId, id: rpId),
      user: UserType(
        id: options['userHandle'] as String? ?? '',
        name: options['userName'] as String? ?? '',
        displayName: options['userDisplayName'] as String? ?? '',
      ),
      // A flat list of base64url ids on this API, not descriptor objects.
      excludeCredentials: [
        for (final id in (options['excludeCredentials'] as List<dynamic>? ?? const []).whereType<String>())
          CredentialType(type: 'public-key', id: id, transports: const []),
      ],
      pubKeyCredParams: [
        for (final alg in (options['algorithms'] as List<dynamic>? ?? const [-7, -257]).whereType<num>())
          PubKeyCredParamType(type: 'public-key', alg: alg.toInt()),
      ],
      authSelectionType: AuthenticatorSelectionType(
        requireResidentKey: true,
        residentKey: 'required',
        userVerification: options['userVerification'] as String? ?? 'required',
        authenticatorAttachment: 'platform',
      ),
      timeout: (options['timeoutMs'] as num?)?.toInt(),
      attestation: 'none',
    );

    final response = await PasskeyAuthenticator().register(request);
    await services.account.registerPasskey(responseJson: jsonEncode(response.toJson()), label: label);
    if (context.mounted) showMessage(context, l10n.passkeyAdded);
    return true;
  } on PasskeyAuthCancelledException {
    return false;
  } on ExcludeCredentialsCanNotBeRegisteredException {
    if (context.mounted) showMessage(context, l10n.passkeyAlreadyOnDevice, isError: true);
  } on DomainNotAssociatedException {
    if (context.mounted) showMessage(context, l10n.passkeyNotAssociated, isError: true);
  } on DeviceNotSupportedException {
    if (context.mounted) showMessage(context, l10n.passkeyUnsupported, isError: true);
  } on PasskeyUnsupportedException {
    if (context.mounted) showMessage(context, l10n.passkeyUnsupported, isError: true);
  } on PlatformException {
    if (context.mounted) showMessage(context, l10n.passkeyFailed, isError: true);
  } catch (error) {
    if (context.mounted) showMessage(context, describeError(error), isError: true);
  }
  return false;
}

/// An optional name for the key. Returns null when cancelled, and an empty string for "no name".
Future<String?> _askLabel(BuildContext context) async {
  final controller = TextEditingController();
  final l10n = L10n.of(context);
  final result = await showDialog<String>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(l10n.passkeyAddTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(l10n.passkeyAddBody),
          const SizedBox(height: 12),
          TextField(
            controller: controller,
            maxLength: 120,
            decoration: InputDecoration(labelText: l10n.passkeyLabel),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(l10n.actionCancel)),
        TextButton(
          onPressed: () => Navigator.of(context).pop(controller.text.trim()),
          child: Text(l10n.actionContinue),
        ),
      ],
    ),
  );
  controller.dispose();
  return result;
}
