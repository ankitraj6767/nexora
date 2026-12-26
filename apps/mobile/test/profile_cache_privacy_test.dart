import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/services/session_controller.dart';

import 'support/harness.dart';

const _handle = 'synthetic-profile';
const _id = '00000000-0000-4000-8000-000000000071';
const _profile = {
  'userId': _id,
  'handle': _handle,
  'displayName': 'Synthetic cached account',
  'bio': 'Previously authorized content',
  'isSelf': false,
};

Future<TestHarness> _cached() async {
  final harness = TestHarness();
  addTearDown(harness.services.dispose);
  harness.backend.on('GET', '/api/v1/users/$_handle', (_) => _profile);
  await harness.boot();
  await harness.services.profiles.byHandleCached(_handle);
  final store = harness.services.store;
  expect(await store.readCachedProfile(_handle, viewerId: 'u-me'), _profile);
  expect(await store.readCachedProfile(_id, viewerId: 'u-me'), _profile);
  return harness;
}

Future<void> _assertPurged(TestHarness harness) async {
  final store = harness.services.store;
  expect(await store.readCachedProfile(_handle, viewerId: 'u-me'), isNull);
  expect(await store.readCachedProfile(_id, viewerId: 'u-me'), isNull);
  harness.backend.offline = true;
  for (final alias in [_handle, _id]) {
    await expectLater(
      harness.services.profiles.byHandleCached(alias),
      throwsA(isA<ApiException>().having((e) => e.isNetwork, 'isNetwork', isTrue)),
    );
  }
}

void main() {
  for (final status in [403, 404]) {
    for (final alias in [_handle, _id]) {
      test('HTTP $status on $alias invalidates all cached aliases, not other users', () async {
        final harness = await _cached();
        await harness.services.store.writeCachedProfile(
          'unrelated',
          {'userId': 'unrelated'},
          viewerId: 'u-me',
        );
        harness.backend.on('GET', '/api/v1/users/$alias', (_) => FakeBackend.json({
          'error': {'code': 'UNAVAILABLE', 'message': 'Not available.'},
        }, status));
        await expectLater(
          harness.services.profiles.byHandleCached(alias),
          throwsA(isA<ApiException>().having((e) => e.status, 'status', status)),
        );
        await _assertPurged(harness);
        expect(
          await harness.services.store.readCachedProfile('unrelated', viewerId: 'u-me'),
          {'userId': 'unrelated'},
        );
      });
    }
  }

  test('refused block keeps the cache, successful explicit block purges both aliases', () async {
    final harness = await _cached();
    final block = '/api/v1/graph/blocks/$_id';
    harness.backend.on('POST', block, (_) => FakeBackend.json({
      'error': {'code': 'FORBIDDEN', 'message': 'Refused.'},
    }, 403));
    await expectLater(harness.services.social.block(_id), throwsA(isA<ApiException>()));
    expect(await harness.services.store.readCachedProfile(_handle, viewerId: 'u-me'), _profile);

    harness.backend.on('POST', block, (_) => http.Response('', 204));
    await harness.services.social.block(_id);
    expect(harness.backend.calls('POST', block), hasLength(2));
    await _assertPurged(harness);
  });

  test('a late, originally authorized read cannot recreate a profile after blocking', () async {
    final harness = await _cached();
    final started = Completer<void>();
    final old = Completer<Map<String, Object>>();
    harness.backend.on('GET', '/api/v1/users/$_handle', (_) {
      started.complete();
      return old.future;
    });
    harness.backend.on(
      'POST',
      '/api/v1/graph/blocks/$_id',
      (_) => http.Response('', 204),
    );

    final reading = expectLater(
      harness.services.profiles.byHandleCached(_handle),
      throwsA(isA<ApiException>().having((e) => e.code, 'code', 'PROFILE_SCOPE_RETIRED')),
    );
    await started.future;
    await harness.services.social.block(_id);
    old.complete(_profile);
    await reading;
    await _assertPurged(harness);
  });

  test('legacy unscoped cache is never shown to a signed-in viewer', () async {
    final harness = TestHarness();
    addTearDown(harness.services.dispose);
    await harness.boot();
    await harness.services.store.writeCachedProfile(_handle, _profile);
    expect(await harness.services.store.readCachedProfile(_handle), _profile);
    harness.backend.offline = true;
    await expectLater(
      harness.services.profiles.byHandleCached(_handle),
      throwsA(isA<ApiException>().having((e) => e.isNetwork, 'isNetwork', isTrue)),
    );
  });

  test('a different signed-in user cannot see previous viewer caches', () async {
    final harness = await _cached();
    harness.backend.on('GET', '/api/v1/users/me', (_) => {
      ...viewerProfile, 'userId': 'new-synthetic-viewer',
    });
    await harness.services.session.adoptSession(
      const TokenPair(accessToken: 'new-viewer-token', refreshToken: 'new-viewer-refresh'),
    );
    expect(harness.services.session.profileCacheOwner, 'new-synthetic-viewer');
    await _assertPurged(harness);
    expect(
      await harness.services.store.readCachedProfile(_handle, viewerId: 'new-synthetic-viewer'),
      isNull,
    );
  });

  test('fresh adoption while profile validation is unavailable cannot use old identity', () async {
    final harness = await _cached();
    harness.backend.offline = true;
    await harness.services.outbox.enqueue(body: 'Old viewer queue', audience: 'FRIENDS');
    await harness.services.session.adoptSession(
      const TokenPair(accessToken: 'new-viewer-token', refreshToken: 'new-viewer-refresh'),
    );
    expect(harness.services.session.status, AuthStatus.unreachable);
    expect(harness.services.session.me, isNull);
    expect(harness.services.session.profileCacheOwner, isNull);
    await harness.services.session.retryValidation();
    expect(harness.services.session.status, AuthStatus.unreachable);
    expect(harness.services.session.me, isNull);

    harness.backend
      ..offline = false
      ..on('GET', '/api/v1/users/me', (_) => {
        ...viewerProfile, 'userId': 'new-synthetic-viewer',
      });
    await harness.services.session.retryValidation();
    expect(harness.services.session.profileCacheOwner, 'new-synthetic-viewer');
    expect(harness.services.outbox.pendingCount, 0);
    expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
  });
}
