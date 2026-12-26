import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/feed_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const _names = ['home', 'following', 'friends', 'communities', 'discover'];
const _home = '/api/v1/feed';
const _discover = '/api/v1/feed/discover';
const _old = 'Historical fixture post that must stay hidden';
const _byline = 'Unverified historical author';
const _fresh = 'A fresh and genuinely authorized fixture';

String _key(String name) => 'nx_cached_feed_$name';

Map<String, Object?> _post(String body) => {
  'id': body == _old ? 'historic-fixture-post' : 'current-fixture-post',
  'authorId': 'synthetic-feed-author',
  'authorDisplayName': body == _old ? _byline : 'Current test author',
  'body': body,
  'audience': body == _old ? 'FOLLOWERS' : 'PUBLIC',
  'createdAt': '2026-12-12T09:07:06Z',
};

String _historicalSnapshot() => jsonEncode([_post(_old)]);

Map<String, String> _legacyStorage({bool signedIn = true}) => {
  if (signedIn) ...{
    'nx_access_token': 'fixture-session',
    'nx_refresh_token': 'fixture-refresh',
  },
  'nx_theme_mode': 'dark',
  for (final name in _names) _key(name): _historicalSnapshot(),
};

Map<String, Object?> _page({String kind = 'HOME', bool hasPost = false}) => {
  'kind': kind,
  'items': hasPost ? [_post(_fresh)] : <Object?>[],
  'nextCursor': null,
  'followedSharePercent': 0,
  'rankingVersion': 3,
};

Finder _feedError() => find.descendant(
  of: find.byType(FeedScreen),
  matching: find.byType(ErrorStateView),
);

void _expectNoOldPost() {
  expect(find.text(_old), findsNothing);
  expect(find.text(_byline), findsNothing);
}

Future<void> _selectDiscover(WidgetTester tester) async {
  final words = await english();
  final tab = find.widgetWithText(Tab, words.feedDiscoverTab);
  await tester.ensureVisible(tab);
  await tester.tap(tab);
  await tester.pumpAndSettle();
}

void main() {
  for (final status in [401, 403, 500]) {
    testWidgets('HTTP $status cannot restore a historical Home snapshot', (
      tester,
    ) async {
      final data = _legacyStorage();
      final h = TestHarness(storage: data);
      var allowed = false;
      h.backend
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'rotated-fixture-session',
            'refreshToken': 'rotated-fixture-refresh',
          },
        )
        ..on('GET', _home, (_) {
          if (allowed) return _page(hasPost: true);
          return FakeBackend.json({
            'error': {
              'code': 'FEED_UNAVAILABLE',
              'message': 'No current feed was returned.',
            },
          }, status);
        });
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      expect(find.byType(HomeShell), findsOneWidget);
      _expectNoOldPost();
      expect(_feedError(), findsOneWidget);
      final words = await english();
      final retry = find.descendant(
        of: _feedError(),
        matching: find.widgetWithText(OutlinedButton, words.actionRetry),
      );
      expect(retry, findsOneWidget);
      final before = h.backend.calls('GET', _home).length;
      // The exact private feed read never refreshes or replays this failed read.
      expect(before, 1);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      allowed = true;
      await tester.tap(retry);
      await tester.pumpAndSettle();
      expect(find.text(_fresh), findsOneWidget);
      _expectNoOldPost();
      expect(h.backend.calls('GET', _home).length, before + 1);
      for (final name in _names) {
        expect(data[_key(name)], isNull);
      }
    });
  }

  testWidgets('offline Home shows an intentional state and safe Retry', (
    tester,
  ) async {
    final h = TestHarness(storage: _legacyStorage());
    h.backend.on('GET', _home, (_) {
      throw http.ClientException('synthetic transport unavailable');
    });
    await bootApp(tester, h);
    await tester.pumpAndSettle();
    final words = await english();
    _expectNoOldPost();
    expect(_feedError(), findsOneWidget);
    expect(
      find.descendant(
        of: _feedError(),
        matching: find.text(words.stateOfflineTitle),
      ),
      findsOneWidget,
    );
    expect(h.backend.calls('GET', _home).length, 1);
    h.backend.on('GET', _home, (_) => _page());
    await tester.tap(
      find.descendant(
        of: _feedError(),
        matching: find.widgetWithText(OutlinedButton, words.actionRetry),
      ),
    );
    await tester.pumpAndSettle();
    expect(_feedError(), findsNothing);
    _expectNoOldPost();
    expect(h.backend.calls('GET', _home).length, 2);
  });

  testWidgets(
    'startup purges five obsolete namespaces without authentication',
    (tester) async {
      final data = _legacyStorage(signedIn: false);
      final h = TestHarness(signedIn: false, storage: data);
      await bootApp(tester, h);
      await tester.pumpAndSettle();
      for (final name in _names) {
        expect(data[_key(name)], isNull);
      }
      expect(data['nx_theme_mode'], 'dark');
      expect(h.services.api.hasSession, isFalse);
      expect(h.backend.calls('GET', '/api/v1/users/me'), isEmpty);
      expect(h.backend.calls('GET', _home), isEmpty);
      expect(h.backend.calls('GET', _discover), isEmpty);
    },
  );

  testWidgets('Discover never displays or rewrites an older account snapshot', (
    tester,
  ) async {
    final data = _legacyStorage();
    final h = TestHarness(storage: data);
    h.backend
      ..on('GET', _home, (_) => _page())
      ..on('POST', '/api/v1/auth/logout', (_) => <String, Object?>{});
    await bootApp(tester, h);
    await tester.pumpAndSettle();
    final oldEpoch = h.services.api.credentialEpoch;
    await h.services.session.signOut();
    await tester.pumpAndSettle();

    h.backend
      ..on(
        'GET',
        '/api/v1/users/me',
        (_) => {
          ...viewerProfile,
          'userId': 'separate-feed-fixture-viewer',
          'handle': 'separate_feed_fixture',
        },
      )
      ..on('GET', _discover, (_) {
        throw http.ClientException('synthetic transport unavailable');
      });
    await h.services.session.adoptSession(
      const TokenPair(
        accessToken: 'new-fixture-session',
        refreshToken: 'new-fixture-refresh',
      ),
    );
    await tester.pumpAndSettle();
    expect(h.services.api.credentialEpoch, greaterThan(oldEpoch));
    expect(h.services.session.me?.userId, 'separate-feed-fixture-viewer');

    // Model a retained legacy key after a platform deletion failure. Rendering
    // safety must not depend on whether the storage migration succeeded.
    data[_key('discover')] = _historicalSnapshot();
    await _selectDiscover(tester);
    _expectNoOldPost();
    expect(_feedError(), findsOneWidget);
    final words = await english();
    h.backend.on(
      'GET',
      _discover,
      (_) => _page(kind: 'DISCOVER', hasPost: true),
    );
    await tester.tap(
      find.descendant(
        of: _feedError(),
        matching: find.widgetWithText(OutlinedButton, words.actionRetry),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(_fresh), findsOneWidget);
    expect(data[_key('discover')], _historicalSnapshot());
    _expectNoOldPost();
  });

  test(
    'a blocked or failed legacy deletion does not delay local sign-out clearing',
    () async {
      final data = _legacyStorage()..['nx_cached_profile'] = '{}';
      final storage = inMemorySecureStorage(data);
      final held = Completer<void>();
      when(
        () => storage.delete(key: _key('discover')),
      ).thenAnswer((_) => held.future);
      when(
        () => storage.delete(key: _key('following')),
      ).thenThrow(StateError('synthetic keychain unavailable'));
      try {
        await LocalStore(
          storage,
        ).clearSessionScoped().timeout(const Duration(seconds: 1));
        verify(() => storage.delete(key: _key('discover'))).called(1);
        expect(held.isCompleted, isFalse);
        expect(data['nx_cached_profile'], isNull);
        expect(data['nx_theme_mode'], 'dark');
      } finally {
        held.complete();
      }
    },
  );
}
