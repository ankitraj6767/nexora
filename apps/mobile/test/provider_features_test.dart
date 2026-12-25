import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/models/auth.dart';
import 'package:nexora_mobile/src/services/account_service.dart';
import 'package:nexora_mobile/src/services/auth_service.dart';
import 'package:nexora_mobile/src/services/media_service.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

import 'support/fake_storage.dart';

/// The client halves of the provider-backed features: push registration, phone and Google/Apple
/// sign-in, the connected-accounts and phone settings calls, and streamed video upload.
///
/// Everything here runs against a recorded HTTP exchange shaped like the real API's responses, so a
/// field-name drift between client and server fails a test rather than a launch.

NexoraApiClient _client(Future<http.Response> Function(http.Request request) handler) =>
    NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage({
        'nx_access_token': 'access',
        'nx_refresh_token': 'refresh',
      })),
      httpClient: MockClient(handler),
    )..setTokens(const TokenPair(accessToken: 'access', refreshToken: 'refresh'));

http.Response _json(Object body, [int status = 200]) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

class _FakePushPlatform implements PushPlatform {
  _FakePushPlatform(this.token);

  PushToken? token;
  final refreshes = StreamController<PushToken>.broadcast();
  final taps = StreamController<String?>.broadcast();

  @override
  Future<PushToken?> obtainToken({required bool prompt}) async => token;

  @override
  Stream<PushToken> get tokenRefreshes => refreshes.stream;

  @override
  Stream<String?> get openedPaths => taps.stream;
}

void main() {
  group('ApiException', () {
    test('carries error.details and resolves a field message', () async {
      final api = _client((request) async => _json({
            'error': {
              'code': 'VALIDATION_FAILED',
              'message': 'Check the highlighted fields.',
              'details': [
                {'field': 'handle', 'code': 'TAKEN', 'message': 'That username is taken.'},
              ],
            },
          }, 400));
      try {
        await api.post('/api/v1/auth/oauth/signup', anonymous: true, body: const {});
        fail('expected a refusal');
      } on ApiException catch (e) {
        expect(e.fieldMessage('handle'), 'That username is taken.');
        expect(e.fieldMessage('birthDate'), isNull);
        expect(e.needsStepUp, isFalse);
      }
    });
  });

  group('push registration', () {
    test('registers the token on sign-in and unregisters it before sign-out', () async {
      final calls = <String>[];
      final bodies = <Map<String, dynamic>>[];
      final api = _client((request) async {
        calls.add('${request.method} ${request.url.path}');
        bodies.add(jsonDecode(request.body) as Map<String, dynamic>);
        return request.method == 'PUT' ? _json({
          'id': '00000000-0000-4000-8000-000000000801',
          'provider': 'FCM', 'platform': 'android',
        }) : http.Response('', 204);
      });
      final platform = _FakePushPlatform(
          const PushToken(token: 'fcm-token', provider: 'FCM', platform: 'android'));
      final push = PushService(api: api, platform: platform);

      await push.register();
      expect(calls, ['PUT /api/v1/notifications/devices']);
      expect(bodies.single, {'token': 'fcm-token', 'provider': 'FCM', 'platform': 'android'});

      // A rotated token is re-registered.
      platform.refreshes.add(const PushToken(token: 'rotated', provider: 'FCM', platform: 'android'));
      await Future<void>.delayed(Duration.zero);
      expect(calls.last, 'PUT /api/v1/notifications/devices');
      expect(push.registered?.token, 'rotated');

      await push.unregister();
      expect(calls.last, 'POST /api/v1/notifications/devices/unregister');
      expect(bodies.last, {'token': 'rotated'});
      expect(push.registered, isNull);
    });

    test('an unconfigured build or a declined prompt registers nothing', () async {
      var requests = 0;
      final api = _client((request) async {
        requests++;
        return _json({});
      });
      final push = PushService(api: api, platform: _FakePushPlatform(null));
      await push.register();
      await push.unregister();
      expect(requests, 0);
    });

    test('a tapped notification opens the matching route', () async {
      final api = _client((request) async => _json({}));
      final platform = _FakePushPlatform(null);
      final opened = <String>[];
      final push = PushService(api: api, platform: platform)..onOpen = opened.add;
      await push.register();
      platform.taps.add('/p/0190-post');
      platform.taps.add('/settings/security/sessions');
      await Future<void>.delayed(Duration.zero);
      expect(opened, ['/p/0190-post', '/settings/sessions']);
    });

    test('web paths map onto routes this app has, and nothing else', () {
      expect(pushTargetRoute('/messages/abc'), '/messages/abc');
      expect(pushTargetRoute('/u/asha?tab=posts'), '/u/asha');
      expect(pushTargetRoute('/e/ev1'), '/e/ev1');
      expect(pushTargetRoute('/notifications'), '/activity');
      // Web addresses communities by slug and this app by id, so it is not passed through.
      expect(pushTargetRoute('/c/riders'), '/activity');
      expect(pushTargetRoute(null), '/activity');
      expect(pushTargetRoute('https://evil.example/p/1'), '/activity');
    });
  });

  group('phone sign-in', () {
    test('a phone code on an account with a second factor still asks for it', () async {
      final api = _client((request) async {
        expect(request.headers.containsKey('Authorization'), isFalse, reason: 'anonymous');
        if (request.url.path.endsWith('/login/phone')) {
          return _json({'validFor': 'PT10M', 'notice': 'If that number is on an account, a code is on its way.'}, 202);
        }
        expect(jsonDecode(request.body), {'phone': '+919876500001', 'code': '123456'});
        return _json({
          'status': 'MFA_REQUIRED',
          'mfa': {
            'mfaTicket': 'ticket-1',
            'methods': ['totp'],
          },
        });
      });
      final auth = AuthService(api);
      expect(await auth.requestPhoneSignIn('+919876500001'), contains('code is on its way'));
      final result = await auth.verifyPhoneSignIn(phone: '+919876500001', code: '123456');
      expect(result.needsMfa, isTrue);
      expect(result.mfaTicket, 'ticket-1');
    });
  });

  group('Google and Apple', () {
    test('a new identity comes back as a signup ticket, which completes the account', () async {
      final paths = <String>[];
      final api = _client((request) async {
        paths.add(request.url.path);
        switch (request.url.path) {
          case '/api/v1/auth/oauth/google/nonce':
            return _json({'nonce': 'n-1', 'expiresAt': '2026-09-26T10:00:00Z'});
          case '/api/v1/auth/oauth/google/token':
            expect(jsonDecode(request.body), {'idToken': 'id.token.sig', 'nonce': 'n-1'});
            return _json({
              'status': 'SIGNUP_REQUIRED',
              'signup': {
                'ticket': 'signup-ticket',
                'email': 'asha@example.com',
                'suggestedName': 'Asha',
                'expiresAt': '2026-09-26T10:30:00Z',
              },
              'newDevice': false,
              'reactivated': false,
            });
          case '/api/v1/auth/oauth/signup':
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            expect(body['ticket'], 'signup-ticket');
            expect(body['birthDate'], '2000-01-02');
            return _json({
              'status': 'AUTHENTICATED',
              'tokens': {'accessToken': 'a2', 'refreshToken': 'r2'},
            });
        }
        return _json({}, 404);
      });
      final auth = AuthService(api);
      final nonce = await auth.oauthNonce('google');
      final first = await auth.oauthSignIn(provider: 'google', idToken: 'id.token.sig', nonce: nonce);
      expect(first.needsSignup, isTrue);
      expect(first.signup?.email, 'asha@example.com');

      final done = await auth.completeOAuthSignup(
        ticket: first.signup!.ticket,
        handle: 'asha',
        displayName: 'Asha',
        birthDate: DateTime(2000, 1, 2),
      );
      expect(done.tokens?.accessToken, 'a2');
      expect(paths, [
        '/api/v1/auth/oauth/google/nonce',
        '/api/v1/auth/oauth/google/token',
        '/api/v1/auth/oauth/signup',
      ]);
    });

    test('an email that already has an account is refused with OAUTH_LINK_REQUIRED', () async {
      final api = _client((request) async => _json({
            'error': {'code': 'OAUTH_LINK_REQUIRED', 'message': 'Sign in with your password first.'},
          }, 409));
      expect(
        () => AuthService(api).oauthSignIn(provider: 'apple', idToken: 't', nonce: 'n'),
        throwsA(isA<ApiException>().having((e) => e.code, 'code', 'OAUTH_LINK_REQUIRED')),
      );
    });

    test('connected accounts parse, and linking sends the account-bound nonce back', () async {
      final seen = <String>[];
      final api = _client((request) async {
        seen.add('${request.method} ${request.url.path} ${request.body}');
        if (request.method == 'GET') {
          return _json({
            'providers': ['GOOGLE', 'APPLE'],
            'connected': [
              {'provider': 'GOOGLE', 'email': 'asha@example.com', 'linkedAt': '2026-09-01T00:00:00Z'},
            ],
            'confirmWith': 'password',
            'hasPassword': true,
          });
        }
        if (request.url.path.endsWith('/link/nonce')) return _json({'nonce': 'link-n'});
        return _json({'provider': 'APPLE'});
      });
      final account = AccountService(api);
      final status = await account.connectedAccounts();
      expect(status.linked('GOOGLE')?.email, 'asha@example.com');
      expect(status.linked('APPLE'), isNull);
      expect(status.needsPassword, isTrue);

      final nonce = await account.linkNonce('apple', currentPassword: 'pw');
      await account.link('apple', idToken: 'apple.id.token', nonce: nonce);
      expect(seen[1], 'POST /api/v1/auth/oauth/apple/link/nonce {"currentPassword":"pw"}');
      expect(seen[2], 'POST /api/v1/auth/oauth/apple/link {"idToken":"apple.id.token","nonce":"link-n"}');
    });
  });

  group('phone number settings', () {
    test('status, request and confirm speak the server shapes', () async {
      final bodies = <String, Map<String, dynamic>>{};
      final api = _client((request) async {
        if (request.method == 'GET') {
          return _json({
            'available': true,
            'number': '+91 ••••• •••01',
            'lastDigits': '01',
            'confirmWith': 'step-up',
            'allowedPrefixes': ['+91'],
          });
        }
        bodies[request.url.path] = jsonDecode(request.body) as Map<String, dynamic>;
        if (request.url.path.endsWith('/contact/phone')) {
          return _json({'changeId': 'c-1', 'validFor': 'PT10M', 'notice': 'Code sent.'});
        }
        return _json({'otherSessionsEnded': 1});
      });
      final account = AccountService(api);
      final status = await account.phoneStatus();
      expect(status.hasNumber, isTrue);
      expect(status.needsPassword, isFalse);
      expect(status.allowedPrefixes, ['+91']);

      final requested = await account.requestPhone(phone: '+919876500002');
      expect(requested.changeId, 'c-1');
      await account.confirmPhone(changeId: 'c-1', phone: '+919876500002', code: '654321');
      // No password with a step-up account: the server would ignore it, and it should not travel.
      expect(bodies['/api/v1/auth/contact/phone'], {'phone': '+919876500002'});
      expect(bodies['/api/v1/auth/contact/phone/confirm'],
          {'changeId': 'c-1', 'phone': '+919876500002', 'code': '654321'});
    });

    test('recovery codes are read from `codes`, which is what the server sends', () async {
      final api = _client((request) async => _json({
            'codes': ['aaaa-bbbb', 'cccc-dddd'],
            'shownOnce': true,
          }));
      expect(await AccountService(api).confirmTotp('123456'), ['aaaa-bbbb', 'cccc-dddd']);
      expect(await AccountService(api).regenerateRecoveryCodes(), hasLength(2));
    });

    test('a step-up is re-asserted with the code alone', () async {
      late http.Request seen;
      final api = _client((request) async {
        seen = request;
        return _json({'steppedUpAt': '2026-09-26T10:00:00Z', 'validForSeconds': 900});
      });
      await AuthService(api).stepUp('123 456');
      expect(seen.url.path, '/api/v1/auth/step-up');
      expect(jsonDecode(seen.body), {'code': '123456'});
      expect(seen.headers['Authorization'], 'Bearer access');
    });
  });

  group('video upload', () {
    test('streams a file with its exact length and reports byte progress', () async {
      final dir = await Directory.systemTemp.createTemp('nx-video');
      addTearDown(() => dir.delete(recursive: true));
      final file = File('${dir.path}/clip.mp4');
      final bytes = List<int>.generate(300 * 1024, (i) => i % 251);
      await file.writeAsBytes(bytes);

      http.Request? stored;
      final api = _client((request) async {
        final path = request.url.path;
        if (path == '/api/v1/media/tickets') {
          expect(jsonDecode(request.body), {'byteSize': bytes.length, 'contentType': 'video/mp4'});
          return _json({
            'ticketId': 't1',
            'assetId': 'v1',
            'url': 'https://storage.example/upload/v1?sig=abc',
            'method': 'PUT',
            'headers': {'Content-Type': 'video/mp4'},
          });
        }
        if (request.url.host == 'storage.example') {
          stored = request;
          return http.Response('', 200);
        }
        if (path == '/api/v1/media/v1/complete' || path == '/api/v1/media/v1') {
          return _json({'id': 'v1', 'kind': 'VIDEO', 'status': 'PROCESSING', 'renditions': <Object>[]});
        }
        return _json({}, 404);
      });

      final phases = <UploadPhase>[];
      double best = 0;
      await for (final progress
          in MediaService(api).uploadFile(file: file, contentType: 'video/mp4')) {
        phases.add(progress.phase);
        if (progress.phase == UploadPhase.uploading && progress.fraction > best) best = progress.fraction;
      }

      expect(stored, isNotNull);
      expect(stored!.method, 'PUT');
      expect(stored!.bodyBytes, bytes);
      expect(stored!.headers['Content-Type'], 'video/mp4');
      expect(stored!.headers.containsKey('Authorization'), isFalse,
          reason: 'storage gets the signature, never the bearer token');
      expect(best, 1.0);
      // A video still transcoding is attachable: the stream ends in processing, not failed.
      expect(phases.last, UploadPhase.processing);
      expect(phases, isNot(contains(UploadPhase.failed)));
    });

    test('storage refusing the bytes is a failed upload with a message', () async {
      final dir = await Directory.systemTemp.createTemp('nx-video');
      addTearDown(() => dir.delete(recursive: true));
      final file = File('${dir.path}/clip.mp4')..writeAsBytesSync(List<int>.filled(1024, 1));
      final api = _client((request) async {
        if (request.url.path == '/api/v1/media/tickets') {
          return _json({'assetId': 'v2', 'url': 'https://storage.example/v2', 'method': 'PUT', 'headers': {}});
        }
        return http.Response('SignatureDoesNotMatch', 403);
      });
      final last = await MediaService(api).uploadFile(file: file, contentType: 'video/mp4').last;
      expect(last.phase, UploadPhase.failed);
      expect(last.error, contains('Storage rejected'));
    });
  });

  test('LoginResult without a signup block is not a signup', () {
    final result = LoginResult.fromJson({'status': 'SIGNUP_REQUIRED'});
    expect(result.needsSignup, isFalse);
  });
}
