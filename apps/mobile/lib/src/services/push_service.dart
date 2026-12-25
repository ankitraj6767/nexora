import 'dart:async';
import 'dart:io' show Platform;

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';

import '../config/environment.dart';
import '../core/api_client.dart';
import '../core/api_exception.dart';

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
typedef _PushScope = ({int session, String? actor});

class PushService {
  PushService({required NexoraApiClient api, PushPlatform? platform, String? Function()? viewerId})
      // ignore: prefer_initializing_formals — the field is private but the parameter is public.
      : _api = api,
        // ignore: prefer_initializing_formals
        _viewerId = viewerId,
        _platform = platform ?? FirebasePushPlatform() {
    _epochChanges = _api.credentialEpochChanges.listen((_) => retireIfScopeChanged());
  }

  final NexoraApiClient _api;
  final PushPlatform _platform;
  final String? Function()? _viewerId;
  late final StreamSubscription<void> _epochChanges;
  _PushScope? _activeScope;
  PushToken? _registered;
  final _pendingTokens = <String>{};
  StreamSubscription<PushToken>? _refresh;
  StreamSubscription<String?>? _taps;
  Future<void> _writeTail = Future.value();
  int _operation = 0;
  bool _disposed = false;

  /// The route a tapped notification should open. Set once by the app.
  void Function(String route)? onOpen;

  _PushScope? _scope() {
    if (_disposed || !_api.hasSession) return null;
    final actor = _viewerId?.call();
    if (_viewerId != null && actor == null) return null;
    return (session: _api.sessionGeneration, actor: actor);
  }

  bool _current(_PushScope scope, int operation) =>
      !_disposed && _activeScope == scope && _scope() == scope && _operation == operation;

  /// A device receipt belongs only to the session and known viewer that registered it.
  PushToken? get registered => _activeScope != null && _activeScope == _scope() ? _registered : null;

  /// Owner/session replacement cancels old callbacks immediately, without
  /// trying to unregister an old owner's token under replacement credentials.
  void retireIfScopeChanged() {
    if (_activeScope == null || _activeScope == _scope()) return;
    ++_operation;
    unawaited(_refresh?.cancel());
    _refresh = null;
    _activeScope = null;
    _registered = null;
    _pendingTokens.clear();
  }

  Future<T> _serialize<T>(Future<T> Function() write) {
    final result = _writeTail.then((_) => write());
    _writeTail = result.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  /// [prompt] is false on sign-in. A permission sheet is shown only after
  /// an explicit opt-in; its eventual result cannot register another session.
  Future<bool> register({bool prompt = false}) async {
    final scope = _scope();
    if (scope == null) return false;
    retireIfScopeChanged();
    _activeScope = scope;
    final operation = ++_operation;
    _taps ??= _platform.openedPaths.listen((path) {
      if (_activeScope != null && _activeScope == _scope()) onOpen?.call(pushTargetRoute(path));
    });
    final previous = _refresh;
    _refresh = null;
    try {
      await previous?.cancel();
      if (!_current(scope, operation)) return false;
      final token = await _platform.obtainToken(prompt: prompt);
      if (!_current(scope, operation)) return false;
      if (token == null) {
        // An explicit declined opt-in must not keep a known earlier device
        // registration for this same owner. No token means no new PUT.
        if (prompt && (_registered != null || _pendingTokens.isNotEmpty)) {
          await unregister();
        }
        return false;
      }
      final confirmed = await _serialize(() => _put(scope, operation, token));
      if (!confirmed || !_current(scope, operation)) return false;
      _refresh = _platform.tokenRefreshes.listen((next) {
        if (_current(scope, operation)) {
          unawaited(_serialize(() => _put(scope, operation, next)).then<void>((_) {},
              onError: (Object _, StackTrace _) {}));
        }
      });
      return true;
    } catch (_) {
      // Provider or API errors may carry sensitive material. Never log it.
      debugPrint('Push registration skipped.');
      return false;
    }
  }

  static final _deviceId = RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$');

  Future<bool> _put(_PushScope scope, int operation, PushToken token) async {
    if (!_current(scope, operation)) return false;
    _pendingTokens.add(token.token);
    var whole = false;
    final response = await _api.putExactSession('/api/v1/notifications/devices', body: {
      'token': token.token,
      'provider': token.provider,
      'platform': token.platform,
    }, onHeaders: (headers) {
      final type = headers['content-type'];
      whole = type != null && !type.contains(',') &&
          type.split(';').first.trim().toLowerCase() == 'application/json' &&
          !headers.containsKey('content-range');
    });
    if (!_current(scope, operation) || !whole || response is! Map<String,dynamic> ||
        response['id'] is! String || !_deviceId.hasMatch(response['id'] as String) ||
        !const ['FCM','APNS'].contains(response['provider']) ||
        !const ['android','ios'].contains(response['platform']) ||
        response['provider'] != token.provider.trim().toUpperCase() ||
        response['platform'] != token.platform.trim().toLowerCase()) {
      return false;
    }
    _pendingTokens.remove(token.token);
    _registered = token;
    return true;
  }

  /// Unregister while the original session is valid. Serialize behind any
  /// already-dispatched device write so a late registration cannot follow
  /// this opt-out with the same owner's credentials.
  Future<void> unregister() async {
    retireIfScopeChanged();
    final scope = _activeScope;
    final tokens = <String>{..._pendingTokens, if (_registered != null) _registered!.token};
    ++_operation;
    final previous = _refresh;
    _refresh = null;
    _registered = null;
    _activeScope = null;
    _pendingTokens.clear();
    if (scope == null || tokens.isEmpty) {
      await previous?.cancel();
      return;
    }
    final removal = _serialize(() async {
      if (_scope() != scope) return;
      Object? failure;
      for (final token in tokens) {
        if (_scope() != scope) return;
        try {
          await _api.postExactSession('/api/v1/notifications/devices/unregister',
              expectedStatus: 204, body: {'token': token});
        } on ApiException catch (error) {
          if (!error.isNotFound) failure ??= error;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure != null) throw failure;
    });
    await previous?.cancel();
    await removal;
  }

  void dispose() {
    _disposed = true;
    ++_operation;
    _epochChanges.cancel();
    _refresh?.cancel();
    _taps?.cancel();
    _activeScope = null;
    _registered = null;
    _pendingTokens.clear();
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
