import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';

import 'support/harness.dart';

Map<String, Object?> profile(String id, String handle, String name) => {
  'userId': id,
  'handle': handle,
  'displayName': name,
  'isSelf': false,
  'canMessage': true,
  'followerCount': 1,
};
Map<String, Object?> post(String id, String author, String body) => {
  'id': id,
  'authorId': author,
  'authorDisplayName': 'Synthetic',
  'body': body,
  'createdAt': '2026-12-01T00:00:00Z',
};
void main() {
  testWidgets(
    'normal credential renewal retires older private profile and posts while fresh scoped read is pending',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      const target = '/api/v1/users/priya',
          posts = '/api/v1/posts/by/u-priya',
          unrelated = '/api/v1/notifications/unread-count';
      h.backend
        ..on('GET', target, (_) => profile('u-priya', 'priya', 'Old profile'))
        ..on(
          'GET',
          posts,
          (_) => [post('p-old', 'u-priya', 'Old post content')],
        );
      await h.boot();
      await pumpScreen(t, h, const ProfileScreen(handle: 'priya'));
      await t.pumpAndSettle();
      expect(find.text('Old profile'), findsWidgets);
      expect(
        find.textContaining('Old post content', findRichText: true),
        findsOneWidget,
      );
      final generation = h.services.api.sessionGeneration;
      var reads = 0;
      h.backend
        ..on('GET', target, (_) => held.future)
        ..on(
          'GET',
          posts,
          (_) => [post('p-new', 'u-priya', 'Current post content')],
        )
        ..on(
          'GET',
          unrelated,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 1},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {'accessToken': 'renewed', 'refreshToken': 'renewed-refresh'},
        );
      await h.services.api.get(unrelated);
      await t.pump(const Duration(milliseconds: 200));
      expect(h.services.api.sessionGeneration, generation);
      expect(find.text('Old profile'), findsNothing);
      expect(
        find.textContaining('Old post content', findRichText: true),
        findsNothing,
      );
      held.complete(profile('u-priya', 'priya', 'Current profile'));
      await t.pumpAndSettle();
      expect(find.text('Current profile'), findsWidgets);
      expect(
        find.textContaining('Current post content', findRichText: true),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'same widget route reuse ignores delayed old posts and renders only current target',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => profile('u-priya', 'priya', 'Old profile'),
        )
        ..on('GET', '/api/v1/posts/by/u-priya', (_) => held.future)
        ..on(
          'GET',
          '/api/v1/users/asha',
          (_) => profile('u-asha', 'asha', 'New profile'),
        )
        ..on(
          'GET',
          '/api/v1/posts/by/u-asha',
          (_) => [post('p-new', 'u-asha', 'New post content')],
        );
      await h.boot();
      late StateSetter change;
      var handle = 'priya';
      await pumpScreen(
        t,
        h,
        StatefulBuilder(
          builder: (ctx, setState) {
            change = setState;
            return ProfileScreen(handle: handle);
          },
        ),
      );
      await t.pump(const Duration(milliseconds: 200));
      expect(h.backend.calls('GET', '/api/v1/posts/by/u-priya'), hasLength(1));
      change(() => handle = 'asha');
      held.complete([post('p-old', 'u-priya', 'Old post content')]);
      await t.pumpAndSettle();
      expect(find.text('Old profile'), findsNothing);
      expect(
        find.textContaining('Old post content', findRichText: true),
        findsNothing,
      );
      expect(find.text('New profile'), findsWidgets);
      expect(
        find.textContaining('New post content', findRichText: true),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'ordinary failed or malformed posts read is unavailable, not a successful empty list',
    (t) async {
      final h = TestHarness();
      const postPath = '/api/v1/posts/by/u-priya';
      var calls = 0;
      h.backend
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => profile('u-priya', 'priya', 'Priya'),
        )
        ..on(
          'GET',
          postPath,
          (_) => switch (++calls) {
            1 => FakeBackend.json({
              'error': {
                'code': 'DEPENDENCY_UNAVAILABLE',
                'message': 'Synthetic posts unavailable',
              },
            }, 503),
            2 => {'items': <Object>[]},
            _ => <Object>[],
          },
        );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const ProfileScreen(handle: 'priya'));
      await t.pumpAndSettle();
      expect(find.text('Priya'), findsWidgets);
      expect(find.text('Synthetic posts unavailable'), findsOneWidget);
      expect(find.text(l.profileNothingToShow), findsNothing);
      final retry = find.descendant(
        of: find.byKey(const Key('profile-posts-error')),
        matching: find.text(l.actionRetry),
      );
      await t.ensureVisible(retry);
      await t.pumpAndSettle();
      await t.tap(retry);
      await t.pumpAndSettle();
      expect(
        find.descendant(
          of: find.byKey(const Key('profile-posts-error')),
          matching: find.text(l.stateErrorGeneric),
        ),
        findsOneWidget,
      );
      expect(find.text(l.profileNothingToShow), findsNothing);
      await t.ensureVisible(retry);
      await t.pumpAndSettle();
      await t.tap(retry);
      await t.pumpAndSettle();
      expect(find.text(l.profileNothingToShow), findsOneWidget);
      expect(h.backend.calls('GET', postPath), hasLength(3));
    },
  );

  testWidgets(
    'route change retires old profile action sheet before any action',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => profile('u-priya', 'priya', 'Old profile'),
        )
        ..on('GET', '/api/v1/posts/by/u-priya', (_) => <Object>[])
        ..on(
          'GET',
          '/api/v1/users/asha',
          (_) => profile('u-asha', 'asha', 'New profile'),
        )
        ..on('GET', '/api/v1/posts/by/u-asha', (_) => <Object>[]);
      await h.boot();
      final l = await english();
      late StateSetter change;
      var handle = 'priya';
      await pumpScreen(
        t,
        h,
        StatefulBuilder(
          builder: (ctx, setState) {
            change = setState;
            return ProfileScreen(handle: handle);
          },
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byTooltip(l.postMoreOptions));
      await t.pumpAndSettle();
      expect(find.text(l.actionBlock), findsOneWidget);
      change(() => handle = 'asha');
      await t.pumpAndSettle();
      expect(find.text(l.actionBlock), findsNothing);
      expect(find.text('New profile'), findsWidgets);
      expect(h.backend.calls('POST', '/api/v1/graph/blocks/u-priya'), isEmpty);
    },
  );
}
