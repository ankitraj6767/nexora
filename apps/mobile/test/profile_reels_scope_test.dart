import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/profile/profile_reels_tab.dart';
import 'package:nexora_mobile/src/models/profile.dart';

import 'support/harness.dart';

const target = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const path = '/api/v1/shortvideos/users/$target';
const otherPath = '/api/v1/shortvideos/users/$other';
const reelId = '20000000-0000-4000-8000-000000000001';
const postId = '30000000-0000-4000-8000-000000000001';

Profile subject(String id) => Profile.fromJson({
  'userId': id,
  'handle': 'sample',
  'displayName': 'Sample',
  'isSelf': false,
});
Map<String, Object?> reel(String actor, int views) => {
  'id': reelId,
  'postId': postId,
  'authorId': actor,
  'caption': 'Synthetic reel',
  'createdAt': '2026-12-01T00:00:00Z',
  'viewCount': views,
  'durationMs': 1000,
  'completionCount': 0,
  'reactionCount': 0,
  'commentCount': 0,
  'audience': 'PUBLIC',
  'hashtags': <Object>[],
  'viewerBookmarked': false,
  'viewerFollowsAuthor': false,
};
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};

void main() {
  testWidgets(
    'empty current signed page follows explicit continuation to companion post',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        path,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'opaque')
            : page(items: [reel(target, 42)]),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(
        t,
        h,
        Scaffold(body: ProfileReelsTab(profile: subject(target))),
      );
      await t.pumpAndSettle();
      expect(find.text(l.profileReelsEmptyTitle), findsNothing);
      await t.tap(find.text(l.ownListLoadMore));
      await t.pumpAndSettle();
      expect(find.text('42'), findsOneWidget);
      expect(
        h.backend.calls('GET', path).last.url.queryParameters['cursor'],
        'opaque',
      );
      await t.tap(find.text('42'));
      await t.pumpAndSettle();
      expect(find.text('route:/p/$postId'), findsOneWidget);
    },
  );

  testWidgets(
    'ordinary current failure not empty, explicit retry yields visible count',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {
            'code': 'DEPENDENCY_UNAVAILABLE',
            'message': 'Reels unavailable',
          },
        }, 503),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(
        t,
        h,
        Scaffold(body: ProfileReelsTab(profile: subject(target))),
      );
      await t.pumpAndSettle();
      expect(find.text('Reels unavailable'), findsOneWidget);
      expect(find.text(l.profileReelsEmptyTitle), findsNothing);
      h.backend.on('GET', path, (_) => page(items: [reel(target, 7)]));
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text('7'), findsOneWidget);
    },
  );

  testWidgets('normal reused grid route replaces prior pending profile', (
    t,
  ) async {
    final h = TestHarness(), held = Completer<Object?>();
    h.backend
      ..on('GET', path, (_) => held.future)
      ..on('GET', otherPath, (_) => page(items: [reel(other, 9)]));
    await h.boot();
    final chosen = ValueNotifier(target);
    addTearDown(chosen.dispose);
    await pumpScreen(
      t,
      h,
      Scaffold(
        body: ValueListenableBuilder(
          valueListenable: chosen,
          builder: (_, String value, _) =>
              ProfileReelsTab(profile: subject(value)),
        ),
      ),
    );
    await t.pump();
    chosen.value = other;
    await t.pumpAndSettle();
    expect(find.text('9'), findsOneWidget);
    held.complete(page(items: [reel(target, 42)]));
    await t.pumpAndSettle();
    expect(find.text('42'), findsNothing);
    expect(find.text('9'), findsOneWidget);
  });

  test('exact native page shape, view count and identity required', () async {
    final h = TestHarness();
    await h.boot();
    h.backend.on('GET', path, (_) => [reel(target, 42)]);
    await expectLater(
      h.services.stories.reelsByAuthor(target),
      throwsFormatException,
    );
    h.backend.on(
      'GET',
      path,
      (_) => page(
        items: [
          {...reel(target, 42), 'viewCount': null},
        ],
      ),
    );
    await expectLater(
      h.services.stories.reelsByAuthor(target),
      throwsFormatException,
    );
    h.backend.on('GET', path, (_) => page(items: [reel(target, 42)]));
    final result = await h.services.stories.reelsByAuthor(target);
    expect(result.items.single.viewCount, 42);
    expect(result.items.single.postId, postId);
  });
}
