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

  /// Where the realtime gateway lives. Override with
  /// `--dart-define=NEXORA_REALTIME_URL=wss://realtime.example.com/ws`.
  ///
  /// A separate value from [apiBaseUrl] rather than a scheme rewrite of it, because the gateway is a
  /// separate deployable on a separate port (`:8081` locally) and is expected to move behind its own
  /// hostname when it scales independently — that being the whole reason it is its own process. The
  /// default derives from [apiBaseUrl] only as a convenience for the common local case.
  static const String _realtimeOverride = String.fromEnvironment('NEXORA_REALTIME_URL');

  static String get realtimeUrl {
    if (_realtimeOverride.isNotEmpty) return _realtimeOverride;
    final uri = Uri.parse(apiBaseUrl);
    final scheme = uri.scheme == 'https' ? 'wss' : 'ws';
    // 8080 -> 8081 mirrors scripts/run-realtime.sh. Any other port is assumed to be a proxy that
    // routes /ws itself, so the port is left alone.
    final port = uri.hasPort && uri.port == 8080 ? 8081 : uri.port;
    final authority = uri.hasPort ? '${uri.host}:$port' : uri.host;
    return '$scheme://$authority/ws';
  }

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
