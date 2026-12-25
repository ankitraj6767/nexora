import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/auth_service.dart';
import 'package:nexora_mobile/src/services/session_controller.dart';

import 'support/fake_storage.dart';

/// Tests for the offline-launch defect.
///
/// The old behaviour: `bootstrap()` treated *any* failure of `GET /users/me` as a dead session, cleared the
/// tokens and dropped to sign-in. So launching with no connectivity signed the user out — and because the
/// tokens were gone, reconnecting did not bring the session back; the password had to be retyped.
///
/// These tests pin the three outcomes apart: rejected, unreachable-with-cache, unreachable-without-cache.
void main() {
  const profileJson = {
    'userId': 'u1',
    'handle': 'ankit',
    'displayName': 'Ankit Raj',
    'verified': false,
    'canMessage': true,
    'isSelf': true,
  };

  ({SessionController session, Map<String, String> tokens, Map<String, String> local}) build(
    Future<http.Response> Function(http.Request request) handler,
  ) {
    final tokenData = <String, String>{
      'nx_access_token': 'access',
      'nx_refresh_token': 'refresh',
    };
    final localData = <String, String>{};

    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(tokenData)),
      httpClient: MockClient(handler),
    );
    final store = LocalStore(inMemorySecureStorage(localData));
    final session = SessionController(api: api, auth: AuthService(api), store: store);
    return (session: session, tokens: tokenData, local: localData);
  }

  test('a validated session signs in and caches the profile', () async {
    final harness = build((request) async => http.Response(jsonEncode(profileJson), 200));

    await harness.session.bootstrap();

    expect(harness.session.status, AuthStatus.signedIn);
    expect(harness.session.isValidated, isTrue);
    expect(harness.session.me?.handle, 'ankit');
    expect(harness.local.containsKey('nx_cached_profile'), isTrue);
  });

  test('a server that rejects the token clears the session', () async {
    final harness = build((request) async => http.Response('{}', 401));

    await harness.session.bootstrap();

    // The one branch that may destroy credentials: the server answered and would not accept them.
    expect(harness.session.status, AuthStatus.signedOut);
    expect(harness.tokens, isEmpty);
  });

  test('an unreachable server with a cached profile stays signed in, unvalidated', () async {
    // First launch online: caches the profile.
    final tokenData = <String, String>{
      'nx_access_token': 'access',
      'nx_refresh_token': 'refresh',
    };
    final localData = <String, String>{};
    var online = true;

    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(tokenData)),
      httpClient: MockClient((request) async {
        if (!online) throw Exception('no network');
        return http.Response(jsonEncode(profileJson), 200);
      }),
    );
    final store = LocalStore(inMemorySecureStorage(localData));
    final session = SessionController(api: api, auth: AuthService(api), store: store);

    await session.bootstrap();
    expect(session.status, AuthStatus.signedIn);

    // Second launch, offline.
    online = false;
    final offlineSession =
        SessionController(api: api, auth: AuthService(api), store: store);
    await offlineSession.bootstrap();

    expect(offlineSession.status, AuthStatus.signedIn,
        reason: 'no connectivity is not a revoked session');
    expect(offlineSession.isValidated, isFalse,
        reason: 'the app must know it is showing cached identity');
    expect(offlineSession.me?.handle, 'ankit');
    expect(tokenData['nx_refresh_token'], 'refresh', reason: 'the tokens must survive');
  });

  test('an unreachable server with no cache reports unreachable, keeping the tokens', () async {
    final harness = build((request) async => throw Exception('no network'));

    await harness.session.bootstrap();

    expect(harness.session.status, AuthStatus.unreachable);
    // The whole point: recoverable. `retryValidation` can fix this; a sign-out could not.
    expect(harness.tokens['nx_refresh_token'], 'refresh');
  });

  test('retryValidation recovers an unreachable launch once the network returns', () async {
    var online = false;
    final tokenData = <String, String>{
      'nx_access_token': 'access',
      'nx_refresh_token': 'refresh',
    };
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(tokenData)),
      httpClient: MockClient((request) async {
        if (!online) throw Exception('no network');
        return http.Response(jsonEncode(profileJson), 200);
      }),
    );
    final session = SessionController(
      api: api,
      auth: AuthService(api),
      store: LocalStore(inMemorySecureStorage(<String, String>{})),
    );

    await session.bootstrap();
    expect(session.status, AuthStatus.unreachable);

    online = true;
    await session.retryValidation();

    expect(session.status, AuthStatus.signedIn);
    expect(session.isValidated, isTrue);
  });

  test('a delayed profile failure cannot discard a newly adopted session', () async {
    final firstRequest = Completer<void>();
    final firstResponse = Completer<http.Response>();
    final harness = build((request) async {
      if (request.headers['Authorization'] == 'Bearer access') {
        firstRequest.complete();
        return firstResponse.future;
      }
      expect(request.headers['Authorization'], 'Bearer replacement');
      return http.Response(
        jsonEncode({...profileJson, 'userId': 'u2', 'handle': 'second'}),
        200,
      );
    });

    final oldBootstrap = harness.session.bootstrap();
    await firstRequest.future;
    await harness.session.adoptSession(
      const TokenPair(accessToken: 'replacement', refreshToken: 'replacement-refresh'),
    );

    firstResponse.complete(http.Response('{}', 403));
    await oldBootstrap;
    expect(harness.session.status, AuthStatus.signedIn);
    expect(harness.session.me?.handle, 'second');
    expect(harness.tokens['nx_access_token'], 'replacement');
    expect(jsonDecode(harness.local['nx_cached_profile']!)['userId'], 'u2');
  });

  test('a delayed sign-out hook cannot revoke a replacement session', () async {
    var logoutCalls = 0;
    final hookStarted = Completer<void>();
    final hookFinished = Completer<void>();
    final harness = build((request) async {
      if (request.url.path.endsWith('/auth/logout')) {
        logoutCalls++;
        return http.Response('', 204);
      }
      final replacement = request.headers['Authorization'] == 'Bearer replacement';
      return http.Response(
        jsonEncode(replacement ? {...profileJson, 'userId': 'u2', 'handle': 'second'} : profileJson),
        200,
      );
    });
    await harness.session.bootstrap();
    harness.session.beforeSignOut = () {
      hookStarted.complete();
      return hookFinished.future;
    };

    final oldLogout = harness.session.signOut();
    await hookStarted.future;
    await harness.session.adoptSession(
      const TokenPair(accessToken: 'replacement', refreshToken: 'replacement-refresh'),
    );
    hookFinished.complete();
    await oldLogout;

    expect(logoutCalls, 0);
    expect(harness.session.status, AuthStatus.signedIn);
    expect(harness.session.me?.handle, 'second');
    expect(harness.tokens['nx_access_token'], 'replacement');
  });

  test('no persisted token means signed out without any request', () async {
    var requests = 0;
    final api = NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage(<String, String>{})),
      httpClient: MockClient((request) async {
        requests++;
        return http.Response('{}', 200);
      }),
    );
    final session = SessionController(
      api: api,
      auth: AuthService(api),
      store: LocalStore(inMemorySecureStorage(<String, String>{})),
    );

    await session.bootstrap();

    expect(session.status, AuthStatus.signedOut);
    expect(requests, 0, reason: 'there is nothing to validate');
  });

  test('signing out clears the cached profile as well as the tokens', () async {
    final harness = build((request) async {
      return http.Response(jsonEncode(profileJson), 200);
    });
    await harness.session.bootstrap();
    expect(harness.local.containsKey('nx_cached_profile'), isTrue);

    await harness.session.signOut();

    expect(harness.session.status, AuthStatus.signedOut);
    expect(harness.tokens, isEmpty);
    // Content and identity must not survive a sign-out on a shared device.
    expect(harness.local.containsKey('nx_cached_profile'), isFalse);
  });
}
