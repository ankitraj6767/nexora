import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/settings/followed_hashtags_screen.dart';
import 'package:nexora_mobile/src/features/settings/settings_screen.dart';

import 'support/harness.dart';

const path = '/api/v1/users/me/hashtags';
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Map<String, Object?> tag(String name) => {
  'tag': name,
  'followedAt': '2026-12-01T00:00:00Z',
};

void main() {
  testWidgets('settings searchable entry opens followed hashtag directory', (
    t,
  ) async {
    final h = TestHarness();
    await h.boot();
    final l = await english();
    await pumpScreen(t, h, const SettingsScreen());
    await t.pumpAndSettle();
    await t.enterText(
      find.byKey(const Key('settings-hub-search')),
      l.followedHashtagsTitle,
    );
    await t.pumpAndSettle();
    final row = find.widgetWithText(ListTile, l.followedHashtagsTitle);
    expect(row, findsOneWidget);
    await t.tap(row);
    await t.pumpAndSettle();
    expect(find.text('route:/settings/followed-hashtags'), findsOneWidget);
  });

  testWidgets(
    'current empty continuation can open exact followed tag without mutation',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        path,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque')
            : page(items: [tag('नमस्ते')]),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const FollowedHashtagsScreen());
      await t.pumpAndSettle();
      expect(find.text(l.followedHashtagsEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(
        h.backend.calls('GET', path).last.url.queryParameters['cursor'],
        'opaque',
      );
      expect(find.text('#नमस्ते'), findsOneWidget);
      await t.tap(find.text('#नमस्ते'));
      await t.pumpAndSettle();
      expect(
        find.text('route:/tags/${Uri.encodeComponent('नमस्ते')}'),
        findsOneWidget,
      );
      expect(h.backend.calls('PUT', '/api/v1/hashtags/*/follow'), isEmpty);
      expect(h.backend.calls('DELETE', '/api/v1/hashtags/*/follow'), isEmpty);
    },
  );

  testWidgets(
    'unavailable is not empty; explicit retry loads current exact empty',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {
            'code': 'DEPENDENCY_UNAVAILABLE',
            'message': 'Tags unavailable',
          },
        }, 503),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const FollowedHashtagsScreen());
      await t.pumpAndSettle();
      expect(find.text('Tags unavailable'), findsOneWidget);
      expect(find.text(l.followedHashtagsEmptyTitle), findsNothing);
      h.backend.on('GET', path, (_) => page());
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text(l.followedHashtagsEmptyTitle), findsOneWidget);
    },
  );

  test('actual bounded Page and canonical tag rows required', () async {
    final h = TestHarness();
    await h.boot();
    h.backend.on('GET', path, (_) => [tag('flutter')]);
    await expectLater(
      h.services.posts.followedHashtags(),
      throwsFormatException,
    );
    h.backend.on('GET', path, (_) => page(items: [tag('Flutter')]));
    await expectLater(
      h.services.posts.followedHashtags(),
      throwsFormatException,
    );
    h.backend.on('GET', path, (_) => page(items: [tag('flutter')]));
    expect((await h.services.posts.followedHashtags()).items, ['flutter']);
  });
}
