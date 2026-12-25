import 'dart:async';
import 'dart:io' show Platform;

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import '../config/environment.dart';
import '../core/api_client.dart';

/// A device push token and who delivers to it.
class PushToken {
  const PushToken({required this.token, required this.provider, required this.platform});

  final String token;

  /// `FCM` or `APNS` — the API's two senders.
  final String provider;

  /// `android` or `ios`.
  final String platform;
}

/// Where push tokens and taps come from. Separate from [PushService] so the registration rules can be
/// tested without a Firebase project.
abstract class PushPlatform {
  /// Prepares the platform and returns the token — or null when push is not configured in this build, the
  /// person declined, or [prompt] is false and they have not been asked yet.
  ///
  /// [prompt] decides whether the OS permission dialog may appear. It is false for the silent
  /// re-registration on every sign-in and true only after the app has explained what it will send.
  Future<PushToken?> obtainToken({required bool prompt});

  /// Tokens the platform rotates while the app runs.
  Stream<PushToken> get tokenRefreshes;

  /// The `path` of each notification the person taps, including the one that launched the app.
  Stream<String?> get openedPaths;
}

/// Firebase Messaging, initialised from `--dart-define` values.
///
/// Android registers its FCM token. iOS registers the **raw APNs token** with provider `APNS`: the API
/// holds its own APNs key and sends to Apple directly, so an iOS notification does not depend on Firebase
/// relaying it. Firebase is still used on iOS for the permission prompt and the APNs token itself.
class FirebasePushPlatform implements PushPlatform {
  final _opened = StreamController<String?>.broadcast();
  bool _ready = false;

  @override
  Future<PushToken?> obtainToken({required bool prompt}) async {
    if (kIsWeb || !(Platform.isAndroid || Platform.isIOS) || !Environment.pushConfigured) return null;

    if (!_ready) {
      if (Firebase.apps.isEmpty) {
        await Firebase.initializeApp(
          options: FirebaseOptions(
            apiKey: Environment.firebaseApiKey,
            appId: Environment.firebaseAppId,
            messagingSenderId: Environment.firebaseSenderId,
            projectId: Environment.firebaseProjectId,
          ),
        );
      }
      final messaging = FirebaseMessaging.instance;
      // iOS does not show a notification that arrives while the app is open unless asked to; the realtime
      // socket already updates the screen, so only the banner is kept.
      await messaging.setForegroundNotificationPresentationOptions(alert: true, badge: true);
      FirebaseMessaging.onMessageOpenedApp.listen((message) => _opened.add(message.data['path'] as String?));
      final initial = await messaging.getInitialMessage();
      if (initial != null) _opened.add(initial.data['path'] as String?);
      _ready = true;
    }

    final messaging = FirebaseMessaging.instance;
    // Without [prompt], only read the current state. `getNotificationSettings` never shows a dialog, so a
    // person who has not yet seen the explanation is not asked cold.
    final settings = prompt
        ? await messaging.requestPermission(alert: true, badge: true, sound: true)
        : await messaging.getNotificationSettings();
    final status = settings.authorizationStatus;
    if (status != AuthorizationStatus.authorized && status != AuthorizationStatus.provisional) {
      return null;
    }

    if (Platform.isIOS) {
      // Arrives asynchronously after registration with APNs; usually within a second.
      String? apns;
      for (var attempt = 0; attempt < 10 && apns == null; attempt++) {
        apns = await messaging.getAPNSToken();
        if (apns == null) await Future<void>.delayed(const Duration(milliseconds: 500));
      }
      return apns == null ? null : PushToken(token: apns, provider: 'APNS', platform: 'ios');
    }

    final fcm = await messaging.getToken();
    return fcm == null ? null : PushToken(token: fcm, provider: 'FCM', platform: 'android');
  }

  @override
  Stream<PushToken> get tokenRefreshes => !_ready || Platform.isIOS
      ? const Stream<PushToken>.empty()
      : FirebaseMessaging.instance.onTokenRefresh
          .map((token) => PushToken(token: token, provider: 'FCM', platform: 'android'));

  @override
  Stream<String?> get openedPaths => _opened.stream;
}

/// Keeps this device registered for push while somebody is signed in.
///
/// Registered on sign-in (`PUT /notifications/devices`, idempotent on the token) and unregistered before
/// sign-out, so a shared or handed-down phone stops receiving the previous account's notifications. What
/// is sent, and when, is the server's decision — preferences, quiet hours and the category rules all run
/// there.
class PushService {
  PushService({required NexoraApiClient api, PushPlatform? platform})
      // ignore: prefer_initializing_formals — the field is private but the parameter is public.
      : _api = api,
        _platform = platform ?? FirebasePushPlatform();

  final NexoraApiClient _api;
  final PushPlatform _platform;

  PushToken? _registered;
  StreamSubscription<PushToken>? _refresh;
  StreamSubscription<String?>? _taps;

  /// The route a tapped notification should open. Set once by the app, which owns the router.
  void Function(String route)? onOpen;

  /// The token this device registered, if any.
  PushToken? get registered => _registered;

  /// Registers this device. Safe to call on every sign-in; a failure leaves the app without push rather
  /// than failing anything else. Returns whether a token was registered.
  ///
  /// [prompt] is false on sign-in, so an already-allowed device re-registers silently and nobody is asked
  /// cold. Onboarding's notifications step and Settings pass true, after saying what will be sent.
  Future<bool> register({bool prompt = false}) async {
    _taps ??= _platform.openedPaths.listen((path) => onOpen?.call(pushTargetRoute(path)));
    try {
      final token = await _platform.obtainToken(prompt: prompt);
      if (token == null) return false;
      await _put(token);
      await _refresh?.cancel();
      _refresh = _platform.tokenRefreshes.listen((next) => _put(next).catchError((_) {}));
      return true;
    } catch (error) {
      debugPrint('Push registration skipped: $error');
      return false;
    }
  }

  Future<void> _put(PushToken token) async {
    await _api.put('/api/v1/notifications/devices', body: {
      'token': token.token,
      'provider': token.provider,
      'platform': token.platform,
    });
    _registered = token;
  }

  /// Unregisters this device. Called while the session is still valid.
  Future<void> unregister() async {
    await _refresh?.cancel();
    _refresh = null;
    final token = _registered;
    if (token == null) return;
    _registered = null;
    await _api.post('/api/v1/notifications/devices/unregister', body: {'token': token.token});
  }

  void dispose() {
    _refresh?.cancel();
    _taps?.cancel();
  }
}

/// Maps a notification's `path` — written for the web app — to a route in this one.
///
/// Anything unrecognised opens the activity tab rather than a route that does not exist: a notification
/// the app cannot place is still a notification the person wanted to see.
String pushTargetRoute(String? path) {
  if (path == null || !path.startsWith('/')) return '/activity';
  final clean = path.split('?').first.split('#').first;
  // An EVENT_DISCUSSION push opens `/e/{id}?focus=discussion#discussion-heading` (the query for this app, the anchor
  // for the web). Only that one known focus is carried over: the rest of a query is the web's business and is
  // dropped, as before, so a push cannot smuggle arbitrary parameters into a route.
  if (clean.startsWith('/e/') && clean.length > 3 && !clean.substring(3).contains('/')) {
    final uri = Uri.tryParse(path);
    final focused = uri?.queryParameters['focus'] == 'discussion' || uri?.fragment == 'discussion-heading';
    return focused ? '$clean?focus=discussion' : clean;
  }
  // The same shape on both clients. `/c/` is not here: the web addresses a community by slug and this app
  // by id, so the path would not resolve.
  const direct = ['/p/', '/u/', '/e/', '/messages/'];
  for (final prefix in direct) {
    if (clean.startsWith(prefix) && clean.length > prefix.length) return clean;
  }
  return switch (clean) {
    '/messages' => '/messages',
    '/requests' => '/requests',
    '/communities/invites' => '/communities/invites',
    '/events' => '/events',
    '/settings/notifications' => '/settings/notifications',
    '/settings/security' => '/settings/security',
    '/settings/security/sessions' => '/settings/sessions',
    // DATA_REQUEST_READY: the web's account page is where the export is downloaded; here that is the data screen.
    '/settings/account' => '/settings/data',
    _ => '/activity',
  };
}
