import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'support/harness.dart';

const target = 'u-priya';
const media = '/api/v1/posts/by/$target/media';
const tagged = '/api/v1/posts/tagged/$target';
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
};
Map<String, Object?> post() => {
  'id': 'p-tagged',
  'authorId': 'u-author',
  'authorDisplayName': 'Synthetic author',
  'body': 'Tagged next post',
  'createdAt': '2026-12-01T00:00:00Z',
  'media': <Object>[],
  'isOwn': false,
  'canReply': true,
  'allowReshare': true,
  'viewerBookmarked': false,
  'reactionCount': 0,
  'commentCount': 0,
  'shareCount': 0,
};
Future<TestHarness> fixture() async {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      '/api/v1/users/priya',
      (_) => {
        'userId': target,
        'handle': 'priya',
        'displayName': 'Priya',
        'isSelf': false,
      },
    )
    ..on(
      'GET',
      '/api/v1/posts/by/$target/page',
      (_) => {
        'items': <Object>[],
        'nextCursor': null,
        'totalCount': null,
        'empty': true,
      },
    )
    ..on('GET', media, (_) => page())
    ..on('GET', tagged, (_) => page());
  await h.boot();
  return h;
}

Future<void> tab(WidgetTester t, String text) async {
  await t.tap(
    find.descendant(
      of: find.byKey(const Key('profile-tabs')),
      matching: find.text(text),
    ),
  );
  await t.pumpAndSettle();
}

void main() {
  testWidgets(
    'Media empty continuation is explicit, current selected page not fabricated empty',
    (t) async {
      final h = await fixture();
      h.backend.on(
        'GET',
        media,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'media-opaque')
            : page(),
      );
      final l = await english();
      await pumpScreen(t, h, const ProfileScreen(handle: 'priya'));
      await t.pumpAndSettle();
      await tab(t, l.profileTabMedia);
      expect(find.text(l.profileMediaEmptyTitle), findsNothing);
      final more = find.text(l.ownListLoadMore);
      await t.ensureVisible(more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pumpAndSettle();
      expect(
        h.backend.calls('GET', media).last.url.queryParameters['cursor'],
        'media-opaque',
      );
      expect(find.text(l.profileMediaEmptyTitle), findsOneWidget);
    },
  );

  testWidgets(
    'Tagged ordinary unavailable page is not empty and retry follows actual continuation',
    (t) async {
      final h = await fixture();
      h.backend.on(
        'GET',
        tagged,
        (_) => FakeBackend.json({
          'error': {
            'code': 'DEPENDENCY_UNAVAILABLE',
            'message': 'Tagged unavailable',
          },
        }, 503),
      );
      final l = await english();
      await pumpScreen(t, h, const ProfileScreen(handle: 'priya'));
      await t.pumpAndSettle();
      await tab(t, l.profileTabTagged);
      expect(find.text(l.profileTaggedEmptyTitle), findsNothing);
      expect(find.text('Tagged unavailable'), findsOneWidget);
      h.backend.on(
        'GET',
        tagged,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'tagged-opaque')
            : page(items: [post()]),
      );
      final retry = find.descendant(
        of: find.byKey(const Key('profile-tagged-error')),
        matching: find.widgetWithText(OutlinedButton, l.actionRetry),
      );
      await t.ensureVisible(retry);
      await t.pumpAndSettle();
      await t.tap(retry);
      await t.pumpAndSettle();
      final more = find.text(l.ownListLoadMore);
      await t.ensureVisible(more);
      await t.pumpAndSettle();
      await t.tap(more);
      await t.pumpAndSettle();
      expect(
        h.backend.calls('GET', tagged).last.url.queryParameters['cursor'],
        'tagged-opaque',
      );
      expect(find.text('Tagged next post'), findsOneWidget);
    },
  );

  test(
    'ordinary exact media and tagged pages reject malformed array rather than empty',
    () async {
      final h = await fixture();
      h.backend.on('GET', media, (_) => <Object>[]);
      h.backend.on(
        'GET',
        tagged,
        (_) => {'items': <Object>[], 'nextCursor': null},
      );
      await expectLater(
        h.services.posts.mediaByAuthor(target),
        throwsFormatException,
      );
      await expectLater(
        h.services.posts.taggedIn(target),
        throwsFormatException,
      );
    },
  );
}
