import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';

import 'support/fake_storage.dart';

/// Tests for [NexoraApiClient].
///
/// This is the riskiest code in the app and was previously untested. The seams for testing it already
/// existed — it accepts an injected `http.Client` and the token store accepts injected storage — they were
/// simply unused.
void main() {
  late Map<String, String> stored;

  TokenStore storeWith({String? access, String? refresh}) {
    stored = {
      'nx_access_token': ?access,
      'nx_refresh_token': ?refresh,
    };
    return TokenStore(inMemorySecureStorage(stored));
  }

  group('query building', () {
    test('omits null values and encodes the rest', () async {
      final seen = <Uri>[];
      final client = NexoraApiClient(
        tokenStore: storeWith(),
        httpClient: MockClient((request) async {
          seen.add(request.url);
          return http.Response('[]', 200);
        }),
      );

      await client.get('/api/v1/feed', query: {'limit': 20, 'before': null, 'q': 'a b'});

      // `before=null` would be a literal string the server has to reject, which would break the first
      // page of every list in the app.
      expect(seen.single.query, isNot(contains('before')));
      expect(seen.single.queryParameters['limit'], '20');
      expect(seen.single.queryParameters['q'], 'a b');
    });

    test('repeats a key for an iterable, as /users/summaries needs', () async {
      final seen = <Uri>[];
      final client = NexoraApiClient(
        tokenStore: storeWith(),
        httpClient: MockClient((request) async {
          seen.add(request.url);
          return http.Response('[]', 200);
        }),
      );

      await client.get('/api/v1/users/summaries', query: {'ids': ['a', 'b']});

      expect(seen.single.queryParametersAll['ids'], ['a', 'b']);
    });
  });

  group('refresh on 401', () {
    test('collapses concurrent refreshes onto one attempt', () async {
      var refreshCalls = 0;
      var protectedCalls = 0;
      var accessToken = 'old';

      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'old', refresh: 'r1'),
        httpClient: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            refreshCalls++;
            // A little latency, so the three callers genuinely overlap rather than serialising.
            await Future<void>.delayed(const Duration(milliseconds: 20));
            accessToken = 'new';
            return http.Response(
              jsonEncode({'accessToken': 'new', 'refreshToken': 'r2'}),
              200,
            );
          }
          protectedCalls++;
          final auth = request.headers['Authorization'];
          if (auth == 'Bearer old') return http.Response('{}', 401);
          return http.Response(jsonEncode({'ok': true}), 200);
        }),
      );
      await client.restore();

      // Three requests in flight at once, all of which will see a 401. Without single-flight each would
      // spend the single-use refresh token and the server would revoke the whole family.
      final results = await Future.wait([
        client.get('/api/v1/one'),
        client.get('/api/v1/two'),
        client.get('/api/v1/three'),
      ]);

      expect(refreshCalls, 1, reason: 'the refresh must be shared, not one per caller');
      expect(results.every((result) => (result as Map)['ok'] == true), isTrue);
      // 3 initial 401s + 3 replays.
      expect(protectedCalls, 6);
      expect(accessToken, 'new');
      expect(stored['nx_refresh_token'], 'r2', reason: 'the rotated token must be persisted');
    });

    test('a rejected refresh clears the session and announces it once', () async {
      var authLost = 0;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'dead', refresh: 'spent'),
        httpClient: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            return http.Response('{}', 401);
          }
          return http.Response('{}', 401);
        }),
      )..onAuthLost = () => authLost++;
      await client.restore();

      await expectLater(client.get('/api/v1/one'), throwsA(isA<ApiException>()));

      expect(authLost, 1);
      expect(client.hasSession, isFalse);
      expect(stored, isEmpty, reason: 'a refused refresh means the tokens are worthless');
    });

    test('a network failure during refresh leaves the tokens alone', () async {
      var authLost = 0;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a', refresh: 'r'),
        httpClient: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            throw const SocketishException();
          }
          return http.Response('{}', 401);
        }),
      )..onAuthLost = () => authLost++;
      await client.restore();

      await expectLater(client.get('/api/v1/one'), throwsA(isA<ApiException>()));

      // The distinction this whole design rests on: unreachable is not revoked.
      expect(authLost, 0);
      expect(client.hasSession, isTrue);
      expect(stored['nx_refresh_token'], 'r');
    });

    test('a delayed 401 never refreshes or replays a mutation under a new account', () async {
      final sent = Completer<void>();
      final oldResponse = Completer<http.Response>();
      final calls = <String>[];
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a1', refresh: 'r1'),
        httpClient: MockClient((request) async {
          calls.add('${request.url.path} ${request.headers['Authorization']}');
          if (!sent.isCompleted) {
            sent.complete();
            return oldResponse.future;
          }
          return http.Response('{}', 200);
        }),
      );
      await client.restore();

      final failure = expectLater(
        client.post('/api/v1/posts', body: {'text': 'First account only'}),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'SESSION_SCOPE_RETIRED')),
      );
      await sent.future;
      await client.setTokens(const TokenPair(accessToken: 'a2', refreshToken: 'r2'));
      oldResponse.complete(http.Response('{}', 401));
      await failure;

      expect(calls, ['/api/v1/posts Bearer a1']);
      expect(client.tokens?.accessToken, 'a2');
      expect(stored['nx_refresh_token'], 'r2');
    });

    for (final status in [200, 401]) {
      test('a retired refresh ($status) cannot overwrite or clear replacement credentials', () async {
        final refreshStarted = Completer<void>();
        final oldRefresh = Completer<http.Response>();
        var replayed = false;
        var authLost = 0;
        final client = NexoraApiClient(
          tokenStore: storeWith(access: 'a1', refresh: 'r1'),
          httpClient: MockClient((request) async {
            if (request.url.path.endsWith('/auth/refresh')) {
              final body = jsonDecode(request.body) as Map;
              if (body['refreshToken'] == 'r1') {
                refreshStarted.complete();
                return oldRefresh.future;
              }
              expect(body['refreshToken'], 'r2');
              return http.Response(
                jsonEncode({'accessToken': 'a3', 'refreshToken': 'r3'}),
                200,
              );
            }
            if (request.url.path.endsWith('/first-account')) {
              if (request.headers['Authorization'] != 'Bearer a1') replayed = true;
              return http.Response('{}', 401);
            }
            return request.headers['Authorization'] == 'Bearer a3'
                ? http.Response('{"ok":true}', 200)
                : http.Response('{}', 401);
          }),
        )..onAuthLost = () => authLost++;
        await client.restore();

        final failure = expectLater(
          client.get('/api/v1/first-account'),
          throwsA(isA<ApiException>()),
        );
        await refreshStarted.future;
        await client.clear();
        await client.setTokens(const TokenPair(accessToken: 'a2', refreshToken: 'r2'));

        // A new account can refresh independently even while the old request
        // is still awaiting its response.
        final result = await client.get('/api/v1/second-account');
        expect(result, {'ok': true});
        oldRefresh.complete(
          http.Response(
            jsonEncode({'accessToken': 'obsolete', 'refreshToken': 'obsolete'}),
            status,
          ),
        );
        await failure;

        expect(replayed, isFalse);
        expect(authLost, 0);
        expect(client.tokens?.accessToken, 'a3');
        expect(stored['nx_access_token'], 'a3');
        expect(stored['nx_refresh_token'], 'r3');
      });
    }

    test('an ordinary private read from a retired session is discarded', () async {
      final sent = Completer<void>();
      final oldResponse = Completer<http.Response>();
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a1', refresh: 'r1'),
        httpClient: MockClient((request) async {
          sent.complete();
          return oldResponse.future;
        }),
      );
      await client.restore();

      final failure = expectLater(
        client.get('/api/v1/users/me'),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'SESSION_SCOPE_RETIRED')),
      );
      await sent.future;
      await client.clear();
      await client.setTokens(const TokenPair(accessToken: 'a2', refreshToken: 'r2'));
      oldResponse.complete(http.Response('{"userId":"old"}', 200));
      await failure;
      expect(client.tokens?.accessToken, 'a2');
    });

    test('does not retry an anonymous request', () async {
      var refreshCalls = 0;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a', refresh: 'r'),
        httpClient: MockClient((request) async {
          if (request.url.path.endsWith('/auth/refresh')) {
            refreshCalls++;
            return http.Response(jsonEncode({'accessToken': 'n', 'refreshToken': 'n'}), 200);
          }
          return http.Response(
            jsonEncode({
              'error': {'code': 'INVALID_CREDENTIALS', 'message': 'Wrong.'}
            }),
            401,
          );
        }),
      );
      await client.restore();

      // A wrong password is a 401 that means "wrong password", not "expired token". Refreshing would hide
      // the real answer behind a token rotation.
      await expectLater(
        client.post('/api/v1/auth/login', anonymous: true, body: {'x': 1}),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'INVALID_CREDENTIALS')),
      );
      expect(refreshCalls, 0);
    });
  });

  group('error decoding', () {
    test('reads the server envelope', () async {
      final client = NexoraApiClient(
        tokenStore: storeWith(),
        httpClient: MockClient((request) async => http.Response(
              jsonEncode({
                'error': {'code': 'POST_NOT_FOUND', 'message': 'Gone.', 'requestId': 'abc'}
              }),
              404,
            )),
      );

      await expectLater(
        client.get('/api/v1/posts/x'),
        throwsA(isA<ApiException>()
            .having((e) => e.code, 'code', 'POST_NOT_FOUND')
            .having((e) => e.message, 'message', 'Gone.')
            .having((e) => e.requestId, 'requestId', 'abc')
            .having((e) => e.isNotFound, 'isNotFound', isTrue)),
      );
    });

    test('survives a non-JSON body', () async {
      final client = NexoraApiClient(
        tokenStore: storeWith(),
        httpClient: MockClient((request) async => http.Response('<html>502</html>', 502)),
      );

      await expectLater(
        client.get('/api/v1/posts/x'),
        throwsA(isA<ApiException>().having((e) => e.status, 'status', 502)),
      );
    });

    test('a 426 announces that the build is refused', () async {
      var updateRequired = 0;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a', refresh: 'r'),
        httpClient: MockClient((request) async => http.Response(
              jsonEncode({
                'error': {'code': 'UPGRADE_REQUIRED', 'message': 'Update the app.'}
              }),
              426,
            )),
      )..onUpdateRequired = () => updateRequired++;
      await client.restore();

      await expectLater(client.get('/api/v1/feed'), throwsA(isA<ApiException>()));

      expect(updateRequired, 1);
      // Still throws: a caller waiting on a result must not hang because the app is putting up a wall.
      expect(client.hasSession, isTrue, reason: 'a 426 is not an authentication failure');
    });
  });

  group('reachability', () {
    test('reports unreachable then reachable, without repeating itself', () async {
      final events = <bool>[];
      var failNext = true;

      final client = NexoraApiClient(
        tokenStore: storeWith(),
        httpClient: MockClient((request) async {
          if (failNext) throw const SocketishException();
          return http.Response('{}', 200);
        }),
      )..onReachabilityChanged = events.add;

      await expectLater(client.get('/api/v1/a'), throwsA(isA<ApiException>()));
      await expectLater(client.get('/api/v1/b'), throwsA(isA<ApiException>()));
      failNext = false;
      await client.get('/api/v1/c');
      await client.get('/api/v1/d');

      // Edge-triggered, not level-triggered: the banner must not re-announce on every request.
      expect(events, [false, true]);
    });
  });

  group('signed uploads', () {
    test('sends the ticket method, headers and bytes, and no bearer token', () async {
      http.BaseRequest? seen;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'secret-access', refresh: 'r'),
        httpClient: MockClient((request) async {
          seen = request;
          return http.Response('', 200);
        }),
      );
      await client.restore();

      await client.uploadToSignedUrl(
        url: 'https://storage.example/put/abc?sig=1',
        method: 'PUT',
        headers: {'Content-Type': 'image/png', 'Content-Length': '4'},
        bytes: Uint8List.fromList([1, 2, 3, 4]),
      );

      expect(seen!.method, 'PUT');
      expect(seen!.url.host, 'storage.example');
      expect(seen!.headers['Content-Type'], 'image/png');
      // The bearer token must never be sent to object storage — it is a different trust domain, and the
      // signature is what authorises this request.
      expect(seen!.headers.containsKey('Authorization'), isFalse);
    });

    test('a storage refusal is reported as an upload failure, not a session failure', () async {
      var authLost = 0;
      final client = NexoraApiClient(
        tokenStore: storeWith(access: 'a', refresh: 'r'),
        httpClient: MockClient((request) async => http.Response('', 403)),
      )..onAuthLost = () => authLost++;
      await client.restore();

      await expectLater(
        client.uploadToSignedUrl(
          url: 'https://storage.example/put/abc',
          method: 'PUT',
          headers: const {},
          bytes: Uint8List.fromList([1]),
        ),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'UPLOAD_REJECTED')),
      );
      // An expired signature must not sign the user out of the app.
      expect(authLost, 0);
      expect(client.hasSession, isTrue);
    });
  });
}

/// A stand-in for a transport-level failure.
///
/// Any thrown object works — the client normalises everything that is not a timeout into a network error —
/// so this is a named type purely so the tests read as intentional rather than as an accident.
class SocketishException implements Exception {
  const SocketishException();
}
