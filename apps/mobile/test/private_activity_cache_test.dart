import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/notifications/notifications_screen.dart';
import 'package:nexora_mobile/src/models/user_summary.dart';

import 'support/harness.dart';

Map<String, Object?> conversation(String id) => {
  'id': id, 'type': 'GROUP', 'title': 'Synthetic $id', 'participants': <Object>[],
};
Map<String, Object?> notification(String id, String actor, {String category = 'REACTION'}) => {
  'id': id, 'category': category, 'actorId': actor, 'targetType': 'POST',
  'targetId': 'post-$id', 'read': false, 'createdAt': '2026-12-01T00:00:00Z',
};
UserSummary summary(String id) => UserSummary(userId: id, displayName: id, verified: false);

Future<void> signInReplacement(TestHarness h) async {
  h.backend.on('GET', '/api/v1/users/me', (_) => {
    ...viewerProfile, 'userId': 'replacement-viewer',
  });
  await h.services.session.adoptSession(
    const TokenPair(accessToken: 'replacement-token', refreshToken: 'replacement-refresh'),
  );
}

void main() {
  test('legacy unscoped inbox and activity snapshots are not displayed', () async {
    final h = TestHarness(storage: {
      'nx_access_token': 'access',
      'nx_refresh_token': 'refresh',
      'nx_cached_inbox': '[{"id":"old","type":"GROUP","title":"Private old group"}]',
      'nx_cached_notifications': '{"items":[{"id":"old","category":"REACTION"}],"actors":[]}',
    });
    addTearDown(h.services.dispose);
    await h.boot();
    expect(await h.services.messages.cachedInbox(), isNull);
    expect(await h.services.notifications.cached(), isNull);
  });

  test('a late inbox reply cannot overwrite the new account private cache', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final started = Completer<void>();
    final response = Completer<List<Map<String, Object?>>>();
    h.backend.on('GET', '/api/v1/conversations', (_) {
      started.complete();
      return response.future;
    });
    await h.boot();
    final old = expectLater(h.services.messages.inbox(), throwsA(isA<ApiException>()));
    await started.future;
    await signInReplacement(h);
    h.backend.on('GET', '/api/v1/conversations', (_) => [conversation('new-account')]);
    await h.services.messages.inbox();
    response.complete([conversation('old-account')]);
    await old;

    final cached = await h.services.messages.cachedInbox();
    expect(cached!.single.id, 'new-account');
    expect(h.storage['nx_cached_inbox'], contains('replacement-viewer'));
    expect(h.storage['nx_cached_inbox'], isNot(contains('old-account')));
  });

  test('activity actor hydration belongs to its exact ALL page, not a later list', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final endpoint = '/api/v1/notifications';
    await h.boot();
    h.backend.on('GET', endpoint, (_) => [notification('old-page', 'old-actor')]);
    final old = await h.services.notifications.readPage();
    h.backend.on('GET', endpoint, (_) => [notification('new-page', 'new-actor')]);
    final newer = await h.services.notifications.readPage();
    await h.services.notifications.remember(newer, {
      'new-actor': summary('new-actor'), 'unrelated': summary('unrelated'),
    });
    await h.services.notifications.remember(old, {'old-actor': summary('old-actor')});

    final cache = await h.services.notifications.cached();
    expect(cache!.items.single.id, 'new-page');
    expect(cache.actors.keys, ['new-actor']);
    expect(h.storage['nx_cached_notifications'], isNot(contains('old-page')));
  });

  test('an ALL page obtained by the previous account cannot be cached after account replacement', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final endpoint = '/api/v1/notifications';
    await h.boot();
    h.backend.on('GET', endpoint, (_) => [notification('old-account', 'old-actor')]);
    final old = await h.services.notifications.readPage();
    await signInReplacement(h);
    h.backend.on('GET', endpoint, (_) => [notification('new-account', 'new-actor')]);
    final newer = await h.services.notifications.readPage();
    await h.services.notifications.remember(newer, {'new-actor': summary('new-actor')});
    await h.services.notifications.remember(old, {'old-actor': summary('old-actor')});
    final cache = await h.services.notifications.cached();
    expect(cache!.items.single.id, 'new-account');
    expect(cache.actors.keys, ['new-actor']);
    expect(h.storage['nx_cached_notifications'], contains('replacement-viewer'));
    expect(h.storage['nx_cached_notifications'], isNot(contains('old-account')));
  });

  test('late Activity response from a retired account never reaches a new cache', () async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final started = Completer<void>();
    final response = Completer<List<Map<String, Object?>>>();
    const endpoint = '/api/v1/notifications';
    h.backend.on('GET', endpoint, (_) {
      started.complete();
      return response.future;
    });
    await h.boot();
    final old = expectLater(h.services.notifications.readPage(), throwsA(isA<ApiException>()));
    await started.future;
    await signInReplacement(h);
    h.backend.on('GET', endpoint, (_) => [notification('current', 'Current actor')]);
    final current = await h.services.notifications.readPage();
    await h.services.notifications.remember(current, {'Current actor': summary('Current actor')});
    response.complete([notification('retired', 'Private actor')]);
    await old;
    final cache = await h.services.notifications.cached();
    expect(cache!.items.single.id, 'current');
    expect(cache.actors.keys, ['Current actor']);
    expect(h.storage['nx_cached_notifications'], isNot(contains('Private actor')));
  });

  testWidgets('switching Activity tabs ignores the previous delayed page and does not cache it', (tester) async {
    final h = TestHarness();
    addTearDown(h.services.dispose);
    final old = Completer<List<Map<String, Object?>>>();
    h.backend
      ..on('GET', '/api/v1/notifications', (request) {
        if (request.url.queryParameters['tab'] == 'MENTIONS') {
          return [notification('new-mention', 'Mention actor', category: 'MENTION')];
        }
        return old.future;
      })
      ..on('GET', '/api/v1/users/summaries', (request) => [
        for (final id in request.url.queryParametersAll['ids'] ?? const [])
          {'userId': id, 'displayName': id, 'verified': false},
      ]);
    await h.boot();
    await pumpScreen(tester, h, const NotificationsScreen());
    await tester.pump();
    final words = await english();
    await tester.tap(find.widgetWithText(ChoiceChip, words.notificationsTabMentions));
    await tester.pumpAndSettle();
    expect(find.text(words.notificationMention('Mention actor')), findsOneWidget);
    old.complete([notification('old-reaction', 'Old ALL actor')]);
    await tester.pumpAndSettle();

    expect(find.text(words.notificationMention('Mention actor')), findsOneWidget);
    expect(find.text(words.notificationReaction('Old ALL actor')), findsNothing);
    expect(await h.services.notifications.cached(), isNull);
    expect(h.backend.calls('GET', '/api/v1/users/summaries'), hasLength(1));
  });
}
