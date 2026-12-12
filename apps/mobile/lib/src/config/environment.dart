import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';

/// Build-time configuration.
///
/// The API base URL and the client version are read from `--dart-define` so the same source produces
/// a debug build pointing at localhost and a release build pointing at production, without a code
/// change. The defaults are the local development values, matching the web app's `http://localhost:8080`.
class Environment {
  const Environment._();

  /// Where the API lives. Override with `--dart-define=NEXORA_API_URL=https://api.example.com`.
  ///
  /// The default is deliberately the loopback the backend binds to in local development. Note that on
  /// an Android emulator `localhost` is the emulator itself, not the host — a real device build must
  /// pass a reachable address via the dart-define, which is exactly why this is configurable rather
  /// than hardcoded.
  static const String apiBaseUrl = String.fromEnvironment(
    'NEXORA_API_URL',
    defaultValue: 'http://localhost:8080',
  );

  /// The public web client's origin, for links this app hands to other apps (a shared post, an invite).
  /// Override with `--dart-define=NEXORA_WEB_URL=https://staging.example.com`; no trailing slash.
  ///
  /// Not derived from [apiBaseUrl]: the API and the web client are separate origins everywhere, and
  /// `GET /meta/config` does not publish the web origin. The default is the production origin, because a
  /// link pasted into another app has to open for its recipient, and a localhost link never does.
  static const String webBaseUrl = String.fromEnvironment(
    'NEXORA_WEB_URL',
    defaultValue: 'https://nexora.app',
  );

  /// Sent as `X-Nexora-App-Version`. Kept in step with `pubspec.yaml`'s version so the server's
  /// minimum-version floor is enforced against a truthful value.
  static const String appVersion = String.fromEnvironment(
    'NEXORA_APP_VERSION',
    defaultValue: '0.1.0',
  );

  /// Where the realtime gateway lives. Override with
  /// `--dart-define=NEXORA_REALTIME_URL=wss://realtime.example.com/ws`.
  ///
  /// A separate value from [apiBaseUrl] rather than a scheme rewrite of it, because the gateway is a
  /// separate deployable on a separate port (`:8081` locally) and is expected to move behind its own
  /// hostname when it scales independently — that being the whole reason it is its own process. The
  /// default derives from [apiBaseUrl] only as a convenience for the common local case.
  static const String _realtimeOverride = String.fromEnvironment('NEXORA_REALTIME_URL');

  static String get realtimeUrl =>
      resolveRealtimeUrl(apiBaseUrl, override: _realtimeOverride);

  @visibleForTesting
  static String resolveRealtimeUrl(String apiUrl, {String override = ''}) {
    if (override.isNotEmpty) return override;
    final uri = Uri.parse(apiUrl);
    final scheme = uri.scheme == 'https' ? 'wss' : 'ws';
    // 8080 -> 8081 mirrors scripts/run-realtime.sh. Any other port is assumed to be a proxy that
    // routes /ws itself, so the port is left alone.
    final port = uri.port == 8080 ? 8081 : uri.port;
    // Uri.host is unbracketed on IPv6. Construct the websocket URI so its authority is valid.
    return Uri(
      scheme: scheme,
      host: uri.host,
      port: uri.hasPort ? port : null,
      path: '/ws',
    ).toString();
  }

  // ------------------------------------------------------------------ push (Firebase)
  //
  // Firebase is initialised from these rather than from google-services.json / GoogleService-Info.plist,
  // so the repository carries no project file and a build without them has no push instead of failing
  // at start-up. The values are public client identifiers, not secrets: the server's FCM service account
  // and APNs key are what authorise sending.

  static const String firebaseApiKey = String.fromEnvironment('NEXORA_FIREBASE_API_KEY');
  static const String firebaseProjectId = String.fromEnvironment('NEXORA_FIREBASE_PROJECT_ID');
  static const String firebaseSenderId = String.fromEnvironment('NEXORA_FIREBASE_SENDER_ID');
  static const String firebaseAndroidAppId = String.fromEnvironment('NEXORA_FIREBASE_ANDROID_APP_ID');
  static const String firebaseIosAppId = String.fromEnvironment('NEXORA_FIREBASE_IOS_APP_ID');

  /// The Firebase app id for this platform, or empty when push is not configured for it.
  static String get firebaseAppId {
    if (kIsWeb) return '';
    if (Platform.isAndroid) return firebaseAndroidAppId;
    if (Platform.isIOS) return firebaseIosAppId;
    return '';
  }

  static bool get pushConfigured =>
      firebaseApiKey.isNotEmpty &&
      firebaseProjectId.isNotEmpty &&
      firebaseSenderId.isNotEmpty &&
      firebaseAppId.isNotEmpty;

  // ------------------------------------------------------------------ Google / Apple sign-in

  /// The **web** OAuth client id. On Android the ID token is minted for this audience, which the API
  /// accepts as `NEXORA_GOOGLE_CLIENT_ID`.
  static const String googleServerClientId = String.fromEnvironment('NEXORA_GOOGLE_SERVER_CLIENT_ID');

  /// The iOS OAuth client id; its token audience must be listed in the API's
  /// `NEXORA_GOOGLE_NATIVE_CLIENT_IDS`. The reversed id also has to be a URL scheme in Info.plist
  /// (see ios/Flutter/Secrets.xcconfig.example).
  static const String googleIosClientId = String.fromEnvironment('NEXORA_GOOGLE_IOS_CLIENT_ID');

  /// Whether this build can run the native Google flow at all. The server's `googleSignIn` capability
  /// is the other half: both must be true for the button to appear.
  static bool get googleConfigured {
    if (kIsWeb) return false;
    if (Platform.isAndroid) return googleServerClientId.isNotEmpty;
    if (Platform.isIOS) return googleIosClientId.isNotEmpty;
    return false;
  }

  // ------------------------------------------------------------------ passkeys

  /// The WebAuthn relying-party id this build is associated with, e.g. `nexora.app`. Empty by default.
  ///
  /// Set with `--dart-define=NEXORA_PASSKEY_RP_ID=…` only on a build whose native association is in place
  /// (iOS `webcredentials:` entitlement plus apple-app-site-association, Android assetlinks.json and the
  /// server's `android:apk-key-hash:` origin — README → Passkeys). Without it the platform authenticator
  /// refuses the ceremony, so the enrolment control is not offered at all.
  static const String passkeyRpId = String.fromEnvironment('NEXORA_PASSKEY_RP_ID');

  static bool get passkeysConfigured {
    if (kIsWeb || passkeyRpId.isEmpty) return false;
    return Platform.isAndroid || Platform.isIOS;
  }

  /// Apple's native sheet exists only on Apple platforms; Android would need the web flow.
  static bool get appleSupported => !kIsWeb && Platform.isIOS;

  /// Sent as `X-Nexora-Platform`, so the server can tell an Android request from an iOS one in the
  /// access log and in any platform-scoped feature flag or version policy.
  static String get platform {
    if (kIsWeb) return 'web';
    if (Platform.isAndroid) return 'android';
    if (Platform.isIOS) return 'ios';
    if (Platform.isMacOS) return 'macos';
    return 'mobile';
  }
}
