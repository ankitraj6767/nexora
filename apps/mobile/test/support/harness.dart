import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/app.dart';
import 'package:nexora_mobile/src/core/connectivity.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/push_service.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'fake_storage.dart';

/// The signed-in viewer every harness boots as.
const viewerProfile = {
  'userId': 'u-me',
  'handle': 'ankit',
  'displayName': 'Ankit Raj',
  'verified': false,
  'canMessage': true,
  'isSelf': true,
};

/// A scripted API: `on('GET', '/api/v1/posts/*', …)` answers a request, anything unscripted is a 404.
///
/// Paths match segment by segment, `*` matching exactly one segment. [offline] makes every request fail
/// at the transport, which the API client reports as a network error — the offline path, without a
/// network.
class FakeBackend {
  FakeBackend({bool signedIn = true}) {
    if (signedIn) on('GET', '/api/v1/users/me', (_) => viewerProfile);
    on('GET', '/api/v1/meta/config', (_) => const <String, Object?>{});
    on('GET', '/api/v1/meta/reaction-types', (_) => [
          for (final (i, key) in const ['LIKE', 'LOVE', 'LAUGH', 'WOW', 'SAD', 'SUPPORT'].indexed)
            {'key': key, 'iconKey': key, 'sortOrder': i},
        ]);
  }

  final List<http.Request> requests = [];
  final List<(String, List<String>, FutureOr<Object?> Function(http.Request))> _routes = [];
  bool offline = false;

  /// Adds (or overrides — later wins) a route. The handler returns a JSON-encodable body, or an
  /// [http.Response] for a non-200 answer.
  void on(String method, String path, FutureOr<Object?> Function(http.Request request) handler) {
    _routes.insert(0, (method, path.split('/'), handler));
  }

  /// The requests made to [method] [path] (a `*` pattern), in order.
  List<http.Request> calls(String method, String path) {
    final pattern = path.split('/');
    return requests.where((r) => r.method == method && _matches(pattern, r.url.path)).toList();
  }

  static bool _matches(List<String> pattern, String path) {
    final segments = path.split('/');
    if (segments.length != pattern.length) return false;
    for (var i = 0; i < pattern.length; i++) {
      if (pattern[i] != '*' && pattern[i] != segments[i]) return false;
    }
    return true;
  }

  http.Client get client => MockClient((request) async {
        requests.add(request);
        if (offline) throw http.ClientException('offline (scripted)');
        for (final (method, pattern, handler) in _routes) {
          if (method == request.method && _matches(pattern, request.url.path)) {
            final result = await handler(request);
            if (result is http.Response) return result;
            return json(result);
          }
        }
        return json({
          'error': {'code': 'NOT_FOUND', 'message': 'Not scripted: ${request.method} ${request.url.path}'},
        }, 404);
      });

  static http.Response json(Object? body, [int status = 200]) => http.Response(
        jsonEncode(body),
        status,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
}

/// A push platform that never touches Firebase, recording whether it was allowed to prompt.
class FakePushPlatform implements PushPlatform {
  FakePushPlatform({this.grant = false});

  bool grant;
  final List<bool> prompts = [];
  final _taps = StreamController<String?>.broadcast();

  @override
  Future<PushToken?> obtainToken({required bool prompt}) async {
    prompts.add(prompt);
    return grant && prompt ? const PushToken(token: 'device-token', provider: 'FCM', platform: 'android') : null;
  }

  @override
  Stream<PushToken> get tokenRefreshes => const Stream.empty();

  @override
  Stream<String?> get openedPaths => _taps.stream;

  void tap(String? path) => _taps.add(path);
}

/// A connectivity source a test can flip.
class FakeConnectivity implements ConnectivitySource {
  final _changes = StreamController<bool>.broadcast();
  bool? state;

  void set(bool online) {
    state = online;
    _changes.add(online);
  }

  @override
  Stream<bool> get changes => _changes.stream;

  @override
  Future<bool?> current() async => state;
}

/// Everything a widget or integration test needs to run the real service graph against fakes.
class TestHarness {
  TestHarness({bool signedIn = true, Map<String, String>? storage})
      : backend = FakeBackend(signedIn: signedIn),
        storage = storage ??
            {
              if (signedIn) 'nx_access_token': 'access',
              if (signedIn) 'nx_refresh_token': 'refresh',
            };

  final FakeBackend backend;
  final Map<String, String> storage;
  final push = FakePushPlatform();
  final connectivity = FakeConnectivity();

  late final Services services = Services.create(
    httpClient: backend.client,
    secureStorage: inMemorySecureStorage(storage),
    pushPlatform: push,
    connectivity: connectivity,
    realtimeConnect: (_) => SilentSocket(),
    // No flush or retry timers: a pending timer fails a widget test. Tests flush explicitly.
    analyticsTimers: false,
    // Likewise no presence heartbeat timer; presence_test drives PresenceService directly.
    presenceHeartbeat: false,
  );

  /// Signs in (from the scripted `/users/me`) and loads config, as the app's bootstrap does.
  Future<void> boot() async {
    await services.settings.load();
    await services.outbox.load();
    await services.analytics.load();
    await services.session.bootstrap();
    await services.config.load();
  }
}

/// Pumps [child] as the only route of a real [GoRouter], with the app's theme, localisations and
/// [NexoraScope]. Anything the screen pushes lands on a page that names the location, so a test can
/// assert where a tap went without building the whole app.
Future<void> pumpScreen(
  WidgetTester tester,
  TestHarness harness,
  Widget child, {
  Locale locale = const Locale('en'),
  TextDirection? textDirection,
}) async {
  final router = GoRouter(
    routes: [GoRoute(path: '/', builder: (context, state) => child)],
    errorBuilder: (context, state) => Scaffold(body: Text('route:${state.uri}')),
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    NexoraScope(
      services: harness.services,
      child: MaterialApp.router(
        theme: nexoraLightTheme,
        locale: locale,
        localizationsDelegates: const [
          L10n.delegate,
          GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate,
          GlobalCupertinoLocalizations.delegate,
        ],
        supportedLocales: L10n.supportedLocales,
        routerConfig: router,
        builder: textDirection == null
            ? null
            : (context, child) => Directionality(textDirection: textDirection, child: child!),
      ),
    ),
  );
  await tester.pump();
}

/// English strings, for assertions that should not hardcode copy.
Future<L10n> english() => L10n.delegate.load(const Locale('en'));

/// A realtime socket that accepts frames and never answers, so a signed-in harness does no real IO.
class SilentSocket extends Fake implements WebSocketChannel {
  final _incoming = StreamController<dynamic>();
  final _sink = _SilentSink();

  @override
  Stream<dynamic> get stream => _incoming.stream;

  @override
  WebSocketSink get sink => _sink;

  @override
  int? get closeCode => null;
}

class _SilentSink extends Fake implements WebSocketSink {
  @override
  void add(dynamic data) {}

  @override
  Future<void> close([int? closeCode, String? closeReason]) async {}

  @override
  Future<void> get done => Future.value();
}

/// Boots the whole app — router, redirect, shell — against [harness].
Future<void> bootApp(WidgetTester tester, TestHarness harness) async {
  await tester.pumpWidget(NexoraApp(services: harness.services));
  // Bootstrap is a few awaited fakes; pump until the redirect has settled on a screen.
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}
