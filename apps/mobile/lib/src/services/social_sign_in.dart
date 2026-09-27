import 'dart:convert';
import 'dart:io' show Platform;

import 'package:crypto/crypto.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';

import '../config/environment.dart';
import '../models/app_config.dart';

/// What a platform account sheet hands back: an ID token for the API to verify, and (Apple only, first
/// time only) the person's name.
class ProviderCredential {
  const ProviderCredential({required this.idToken, this.name});
  final String idToken;
  final String? name;
}

/// The native Google and Apple sheets.
///
/// <h2>The nonce comes from the server, every time</h2>
/// The API issues a single-use nonce (`POST /auth/oauth/{p}/nonce`), the SDK embeds it in the ID token, and
/// the API refuses a token whose nonce it did not issue or has already spent. That is what makes a token
/// lifted from another app, or replayed, worthless here. Nothing about the account is decided on the
/// device: the token goes to the API unread.
///
/// Apple receives the SHA-256 of the nonce, as Apple's documentation requires, and the API accepts the
/// hashed value in Apple's token against the raw nonce it issued.
class SocialSignIn {
  const SocialSignIn();

  /// Whether the Google button can work in this build against this server.
  static bool googleAvailable(AppConfig config) =>
      Environment.googleConfigured && config.capability('googleSignIn');

  /// Whether the Apple button can work: iOS, and the server has Apple configured.
  static bool appleAvailable(AppConfig config) =>
      Environment.appleSupported && config.capability('appleSignIn');

  /// Shows Google's account picker. Null when the person dismisses it.
  ///
  /// `initialize` is called per attempt because the nonce is per attempt. The plugin documents a single
  /// call; its Android and iOS implementations only store the parameters (checked against 7.2.x), so
  /// calling it again replaces the nonce and nothing else.
  Future<ProviderCredential?> google(String nonce) async {
    final signIn = GoogleSignIn.instance;
    await signIn.initialize(
      clientId: Platform.isIOS && Environment.googleIosClientId.isNotEmpty
          ? Environment.googleIosClientId
          : null,
      serverClientId:
          Environment.googleServerClientId.isEmpty ? null : Environment.googleServerClientId,
      nonce: nonce,
    );
    try {
      // A previous choice would otherwise be reused silently; signing in should always show whose
      // account is about to be used.
      await signIn.signOut();
    } catch (_) {
      // Nothing to sign out of.
    }
    try {
      final account = await signIn.authenticate();
      final idToken = account.authentication.idToken;
      if (idToken == null || idToken.isEmpty) {
        throw StateError('Google did not return an ID token. Check the server client id.');
      }
      return ProviderCredential(idToken: idToken, name: account.displayName);
    } on GoogleSignInException catch (e) {
      if (e.code == GoogleSignInExceptionCode.canceled) return null;
      rethrow;
    }
  }

  /// Shows the Sign in with Apple sheet. Null when the person dismisses it.
  Future<ProviderCredential?> apple(String nonce) async {
    try {
      final credential = await SignInWithApple.getAppleIDCredential(
        scopes: const [AppleIDAuthorizationScopes.email, AppleIDAuthorizationScopes.fullName],
        nonce: sha256.convert(utf8.encode(nonce)).toString(),
      );
      final idToken = credential.identityToken;
      if (idToken == null || idToken.isEmpty) {
        throw StateError('Apple did not return an identity token.');
      }
      final name = [credential.givenName, credential.familyName]
          .whereType<String>()
          .where((part) => part.trim().isNotEmpty)
          .join(' ');
      return ProviderCredential(idToken: idToken, name: name.isEmpty ? null : name);
    } on SignInWithAppleAuthorizationException catch (e) {
      if (e.code == AuthorizationErrorCode.canceled) return null;
      rethrow;
    }
  }

  /// Runs the sheet for [provider] (`google` | `apple`).
  Future<ProviderCredential?> credential(String provider, String nonce) =>
      provider == 'apple' ? apple(nonce) : google(nonce);
}
