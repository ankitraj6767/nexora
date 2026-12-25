import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const deviceRoute = '/api/v1/notifications/devices';
const unregisterRoute = '$deviceRoute/unregister';
const deviceId = '00000000-0000-4000-8000-000000000801';
const syntheticToken = PushToken(
  token: 'synthetic-push-fixture',
  provider: 'FCM',
  platform: 'android',
);
const rotated = PushToken(
  token: 'synthetic-rotated-fixture',
  provider: 'FCM',
  platform: 'android',
);

http.Response jsonResponse(Object body, {int status = 200}) => http.Response(
  jsonEncode(body),
  status,
  headers: {'content-type': 'application/json'},
);
http.Response receipt({int status = 200}) => jsonResponse({
  'id': deviceId,
  'provider': 'FCM',
  'platform': 'android',
}, status: status);

class PlatformFixture implements PushPlatform {
  Future<PushToken?> Function(bool) obtain = (_) async => syntheticToken;
  final refreshes = StreamController<PushToken>.broadcast();
  final taps = StreamController<String?>.broadcast();
  final prompts = <bool>[];
  @override
  Future<PushToken?> obtainToken({required bool prompt}) {
    prompts.add(prompt);
    return obtain(prompt);
  }

  @override
  Stream<PushToken> get tokenRefreshes => refreshes.stream;
  @override
  Stream<String?> get openedPaths => taps.stream;
  Future<void> close() async {
    await refreshes.close();
    await taps.close();
  }
}

NexoraApiClient client(Future<http.Response> Function(http.Request) handler) =>
    NexoraApiClient(
      tokenStore: TokenStore(inMemorySecureStorage({})),
      httpClient: MockClient(handler),
    );
Future<void> setActor(NexoraApiClient api, String label) => api.setTokens(
  TokenPair(
    accessToken: 'fixture-access-$label',
    refreshToken: 'fixture-refresh-$label',
  ),
);
Future<void> settle() => Future<void>.delayed(Duration.zero);

void main() {
  test(
    'retired OS permission result cannot dispatch a device PUT for replacement owner',
    () async {
      final calls = <http.Request>[];
      final api = client((request) async {
        calls.add(request);
        return receipt();
      });
      addTearDown(api.dispose);
      await setActor(api, 'one');
      var actor = 'actor-one';
      final platform = PlatformFixture();
      addTearDown(platform.close);
      final push = PushService(
        api: api,
        platform: platform,
        viewerId: () => actor,
      );
      addTearDown(push.dispose);
      final held = Completer<PushToken?>();
      final begun = Completer<void>();
      platform.obtain = (_) {
        begun.complete();
        return held.future;
      };
      final first = push.register(prompt: true);
      await begun.future;
      actor = 'actor-two';
      await setActor(api, 'two');
      push.retireIfScopeChanged();
      held.complete(syntheticToken);
      expect(await first, isFalse);
      expect(calls, isEmpty);
      platform.obtain = (_) async => syntheticToken;
      expect(await push.register(), isTrue);
      expect(calls, hasLength(1));
      expect(
        calls.single.headers['Authorization'],
        'Bearer fixture-access-two',
      );
      expect(platform.prompts, [true, false]);
    },
  );

  test(
    'serialized old in-flight receipt cannot overwrite replacement device binding',
    () async {
      final calls = <http.Request>[];
      final firstSent = Completer<void>();
      final held = Completer<http.Response>();
      final api = client((request) async {
        calls.add(request);
        if (calls.length == 1) {
          firstSent.complete();
          return held.future;
        }
        return receipt();
      });
      addTearDown(api.dispose);
      await setActor(api, 'one');
      var actor = 'actor-one';
      final platform = PlatformFixture();
      addTearDown(platform.close);
      final push = PushService(
        api: api,
        platform: platform,
        viewerId: () => actor,
      );
      addTearDown(push.dispose);
      final first = push.register();
      await firstSent.future;
      actor = 'actor-two';
      await setActor(api, 'two');
      push.retireIfScopeChanged();
      final second = push.register();
      await settle();
      expect(
        calls,
        hasLength(1),
        reason: 'new binding waits for dispatched old write to settle',
      );
      held.complete(receipt());
      expect(await first, isFalse);
      expect(await second, isTrue);
      expect(calls.map((r) => r.headers['Authorization']), [
        'Bearer fixture-access-one',
        'Bearer fixture-access-two',
      ]);
      expect(push.registered, syntheticToken);
      expect(calls.every((r) => r.method == 'PUT'), isTrue);
    },
  );

  test(
    'sign-out unregister serializes after a dispatched registration and cancels rotations',
    () async {
      final calls = <http.Request>[];
      final started = Completer<void>();
      final held = Completer<http.Response>();
      final api = client((request) async {
        calls.add(request);
        if (request.method == 'PUT') {
          started.complete();
          return held.future;
        }
        return http.Response('', 204);
      });
      addTearDown(api.dispose);
      await setActor(api, 'one');
      final platform = PlatformFixture();
      addTearDown(platform.close);
      final push = PushService(
        api: api,
        platform: platform,
        viewerId: () => 'actor-one',
      );
      addTearDown(push.dispose);
      final registering = push.register();
      await started.future;
      final removal = push.unregister();
      await settle();
      expect(calls.map((r) => r.url.path), [deviceRoute]);
      held.complete(receipt());
      expect(await registering, isFalse);
      await removal;
      expect(push.registered, isNull);
      expect(calls.map((r) => r.url.path), [deviceRoute, unregisterRoute]);
      expect(jsonDecode(calls.last.body), {'token': syntheticToken.token});
      platform.refreshes.add(rotated);
      await settle();
      expect(calls, hasLength(2));
    },
  );

  test(
    'owner change retires existing token refresh and tap callbacks before any replacement registration',
    () async {
      final calls = <http.Request>[];
      final api = client((request) async {
        calls.add(request);
        return receipt();
      });
      addTearDown(api.dispose);
      await setActor(api, 'one');
      var actor = 'actor-one';
      final platform = PlatformFixture();
      addTearDown(platform.close);
      final opened = <String>[];
      final push = PushService(
        api: api,
        platform: platform,
        viewerId: () => actor,
      )..onOpen = opened.add;
      addTearDown(push.dispose);
      expect(await push.register(), isTrue);
      actor = 'actor-two';
      await setActor(api, 'two');
      push.retireIfScopeChanged();
      platform.refreshes.add(rotated);
      platform.taps.add('/messages/private-fixture');
      await settle();
      expect(calls, hasLength(1));
      expect(opened, isEmpty);
      expect(push.registered, isNull);
      await push.unregister();
      expect(
        calls,
        hasLength(1),
        reason:
            'cannot unregister former owner token using replacement credential',
      );
    },
  );

  test(
    'exact registration receipt and explicit declined opt-in cannot claim a new binding',
    () async {
      final calls = <http.Request>[];
      var valid = false;
      final api = client((request) async {
        calls.add(request);
        if (request.method == 'POST') return http.Response('', 204);
        return valid ? receipt() : jsonResponse({'id': deviceId}, status: 200);
      });
      addTearDown(api.dispose);
      await setActor(api, 'one');
      final platform = PlatformFixture();
      addTearDown(platform.close);
      final push = PushService(
        api: api,
        platform: platform,
        viewerId: () => 'actor-one',
      );
      addTearDown(push.dispose);
      expect(await push.register(), isFalse);
      expect(push.registered, isNull);
      valid = true;
      expect(await push.register(), isTrue);
      expect(push.registered, syntheticToken);
      platform.obtain = (_) async => null;
      expect(await push.register(prompt: true), isFalse);
      expect(push.registered, isNull);
      expect(calls.last.url.path, unregisterRoute);
      expect(calls.where((r) => r.method == 'PUT'), hasLength(2));
    },
  );
  test(
    'app silently re-registers a newly validated session but not ordinary profile refresh',
    () async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await h.boot();
      await settle();
      expect(h.push.prompts, [false]);
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-push-owner'},
      );
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'replacement-push-access',
          refreshToken: 'replacement-push-refresh',
        ),
      );
      await settle();
      expect(h.push.prompts, [false, false]);
      await h.services.session.refreshProfile();
      await settle();
      expect(h.push.prompts, [false, false]);
      expect(
        h.backend.calls('PUT', deviceRoute),
        isEmpty,
        reason: 'test platform returns no token on silent permission check',
      );
    },
  );
}
