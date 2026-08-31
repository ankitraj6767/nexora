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

  /// Sent as `X-Nexora-App-Version`. Kept in step with `pubspec.yaml`'s version so the server's
  /// minimum-version floor is enforced against a truthful value.
  static const String appVersion = String.fromEnvironment(
    'NEXORA_APP_VERSION',
    defaultValue: '0.1.0',
  );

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
