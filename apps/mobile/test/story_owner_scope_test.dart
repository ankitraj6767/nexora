import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/stories/stories_screen.dart';
import 'package:nexora_mobile/src/features/stories/story_viewer_screen.dart';

import 'support/harness.dart';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const endpoint = '/api/v1/stories/$first';
const secondEndpoint = '/api/v1/stories/$second';

Map<String, Object?> story({
  String id = first,
  String author = 'u-me',
  String text = 'Private old story',
}) => {
  'id': id,
  'authorId': author,
  'authorDisplayName': 'Synthetic author',
  'kind': 'TEXT',
  'textBody': text,
  'createdAt': '2026-12-01T00:00:00Z',
  'expiresAt': '2026-12-02T00:00:00Z',
};

Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-story',
      refreshToken: 'replacement-story-r',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-story-owner'},
  );
  await h.services.session.refreshProfile();
}

Future<void> openStory(WidgetTester tester, TestHarness h, Widget child) async {
  await h.boot();
  await pumpScreen(tester, h, child);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 80));
}

void main() {
  testWidgets(
    'visible old story and playback retire immediately; old next frame is never marked viewed by replacement',
    (tester) async {
      final h = TestHarness();
      const liveAuthor = '33333333-3333-4333-8333-333333333333';
      h.backend
        ..on(
          'GET',
          '/api/v1/stories/users/$liveAuthor',
          (_) => [
            {...story(author: liveAuthor), 'expiresAt': '2099-01-01T00:00:00Z'},
            {
              ...story(
                id: second,
                author: liveAuthor,
                text: 'Second old story',
              ),
              'expiresAt': '2099-01-01T00:00:00Z',
            },
          ],
        )
        ..on('POST', '$endpoint/views', (_) => http.Response('', 204))
        ..on('POST', '$secondEndpoint/views', (_) => http.Response('', 204));
      await openStory(tester, h, const StoryViewerScreen(userId: liveAuthor));
      expect(find.text('Private old story'), findsOneWidget);
      await replace(h);
      await tester.pumpAndSettle();
      final l10n = await english();
      expect(find.text('Private old story'), findsNothing);
      expect(find.text(l10n.storyUnavailableTitle), findsOneWidget);
      await tester.pump(const Duration(seconds: 25));
      expect(h.backend.calls('POST', '$endpoint/views'), hasLength(1));
      expect(h.backend.calls('POST', '$secondEndpoint/views'), isEmpty);
    },
  );

  testWidgets(
    'retired owner viewer list disappears even when its modal is open',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', endpoint, (_) => story())
        ..on('POST', '$endpoint/views', (_) => FakeBackend.json(null, 204))
        ..on(
          'GET',
          '$endpoint/viewers',
          (_) => {
            'items': [
              {
                'userId': '33333333-3333-4333-8333-333333333333',
                'displayName': 'Private old viewer',
                'viewedAt': '2026-12-01T00:00:00Z',
                'completed': false,
              },
            ],
            'nextCursor': null,
            'totalCount': null,
          },
        );
      await openStory(
        tester,
        h,
        const StoryViewerScreen.single(storyId: first),
      );
      final l10n = await english();
      await tester.tap(find.byTooltip(l10n.storiesViewers));
      await tester.pumpAndSettle();
      expect(find.text('Private old viewer'), findsOneWidget);
      await replace(h);
      await tester.pumpAndSettle();
      expect(find.text('Private old viewer'), findsNothing);
      expect(find.text('Private old story'), findsNothing);
      expect(h.backend.calls('GET', '$endpoint/viewers'), hasLength(1));
    },
  );

  testWidgets(
    'own viewer sheet shows loaded count, completion and exact continuation',
    (t) async {
      final h = TestHarness();
      const next = 'opaque+viewer/cursor';
      final viewerPath = '$endpoint/viewers';
      Map<String, Object?> row(String id, String name, bool completed) => {
        'userId': id,
        'displayName': name,
        'completed': completed,
        'viewedAt': '2026-12-01T00:00:00Z',
      };
      h.backend
        ..on('GET', endpoint, (_) => story())
        ..on('GET', viewerPath, (r) {
          final cursor = r.url.queryParameters['cursor'];
          if (cursor == null) {
            return {
              'items': [row(first, 'Synthetic completed', true)],
              'nextCursor': next,
              'totalCount': null,
            };
          }
          expect(cursor, next);
          return {
            'items': [row(second, 'Synthetic not completed', false)],
            'nextCursor': null,
            'totalCount': null,
          };
        });
      await openStory(t, h, const StoryViewerScreen.single(storyId: first));
      final l = await english();
      await t.tap(find.byTooltip(l.storiesViewers));
      await t.pumpAndSettle();
      expect(find.text(l.storyViewerLoadedCount(1)), findsOneWidget);
      expect(
        find.textContaining(' · ${l.storyViewerCompleted}'),
        findsOneWidget,
      );
      await t.tap(find.text(l.storyViewerLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.storyViewerLoadedCount(2)), findsOneWidget);
      expect(
        find.textContaining(' · ${l.storyViewerIncomplete}'),
        findsOneWidget,
      );
      expect(find.text(l.storyViewerLoadMore), findsNothing);
      expect(h.backend.calls('GET', viewerPath), hasLength(2));
    },
  );

  testWidgets(
    'failed viewer continuation explicitly reloads first page; no false empty',
    (t) async {
      final h = TestHarness();
      final viewerPath = '$endpoint/viewers';
      var firstReads = 0;
      h.backend
        ..on('GET', endpoint, (_) => story())
        ..on('GET', viewerPath, (r) {
          if (r.url.queryParameters['cursor'] != null) {
            return http.Response('{}', 400);
          }
          return {
            'items': [
              if (++firstReads == 1)
                {
                  'userId': first,
                  'displayName': 'Synthetic viewer',
                  'completed': false,
                  'viewedAt': '2026-12-01T00:00:00Z',
                },
            ],
            'nextCursor': firstReads == 1 ? 'expired-cursor' : null,
            'totalCount': null,
          };
        });
      await openStory(t, h, const StoryViewerScreen.single(storyId: first));
      final l = await english();
      await t.tap(find.byTooltip(l.storiesViewers));
      await t.pumpAndSettle();
      await t.tap(find.text(l.storyViewerLoadMore));
      await t.pumpAndSettle();
      expect(find.text(l.storyViewerReloadViewers), findsOneWidget);
      expect(find.text('Synthetic viewer'), findsNothing);
      expect(find.text(l.storyViewerLoadedCount(0)), findsNothing);
      expect(find.text(l.storiesNoViewers), findsNothing);
      await t.tap(find.text(l.storyViewerReloadViewers));
      await t.pumpAndSettle();
      expect(find.text(l.storiesNoViewers), findsOneWidget);
      expect(
        h.backend.calls('GET', viewerPath).last.url.queryParameters['cursor'],
        isNull,
      );
      expect(h.backend.calls('GET', viewerPath), hasLength(3));
    },
  );

  testWidgets(
    'route replacement retires own viewer modal and late continuation',
    (t) async {
      final h = TestHarness();
      final viewerPath = '$endpoint/viewers';
      final pending = Completer<Object?>();
      h.backend
        ..on('GET', endpoint, (_) => story())
        ..on(
          'GET',
          secondEndpoint,
          (_) => story(id: second, text: 'Replacement story'),
        )
        ..on(
          'GET',
          viewerPath,
          (r) => r.url.queryParameters['cursor'] == null
              ? {
                  'items': [
                    {
                      'userId': first,
                      'displayName': 'Initial viewer',
                      'completed': true,
                      'viewedAt': '2026-12-01T00:00:00Z',
                    },
                  ],
                  'nextCursor': 'opaque-late',
                  'totalCount': null,
                }
              : pending.future,
        );
      await h.boot();
      late StateSetter update;
      var selected = first;
      await pumpScreen(
        t,
        h,
        StatefulBuilder(
          builder: (_, setState) {
            update = setState;
            return StoryViewerScreen.single(storyId: selected);
          },
        ),
      );
      await t.pump(const Duration(milliseconds: 100));
      final l = await english();
      await t.tap(find.byTooltip(l.storiesViewers));
      await t.pumpAndSettle();
      expect(find.text('Initial viewer'), findsOneWidget);
      await t.tap(find.text(l.storyViewerLoadMore));
      await t.pump();
      expect(h.backend.calls('GET', viewerPath), hasLength(2));
      update(() => selected = second);
      await t.pump(const Duration(milliseconds: 100));
      pending.complete({
        'items': [
          {
            'userId': second,
            'displayName': 'Late viewer',
            'completed': false,
            'viewedAt': '2026-12-01T00:00:00Z',
          },
        ],
        'nextCursor': null,
        'totalCount': null,
      });
      await t.pumpAndSettle();
      expect(find.text('Initial viewer'), findsNothing);
      expect(find.text('Late viewer'), findsNothing);
      expect(h.backend.calls('GET', '$secondEndpoint/viewers'), isEmpty);
    },
  );

  test('viewer parser rejects old bare array and missing completion', () async {
    final h = TestHarness();
    final viewerPath = '$endpoint/viewers';
    await h.boot();
    h.backend.on('GET', viewerPath, (_) => <Object>[]);
    await expectLater(
      h.services.stories.viewersPage(first),
      throwsFormatException,
    );
    h.backend.on(
      'GET',
      viewerPath,
      (_) => {
        'items': [
          {'userId': first, 'viewedAt': '2026-12-01T00:00:00Z'},
        ],
        'nextCursor': null,
        'totalCount': null,
      },
    );
    await expectLater(
      h.services.stories.viewersPage(first),
      throwsFormatException,
    );
  });

  testWidgets(
    'old delete confirmation cannot delete with replacement credentials',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', endpoint, (_) => story())
        ..on('POST', '$endpoint/views', (_) => FakeBackend.json(null, 204))
        ..on('DELETE', endpoint, (_) => FakeBackend.json(null, 204));
      await openStory(
        tester,
        h,
        const StoryViewerScreen.single(storyId: first),
      );
      final l10n = await english();
      await tester.tap(find.byTooltip(l10n.actionDelete));
      await tester.pumpAndSettle();
      expect(find.text(l10n.storyViewerDeleteTitle), findsOneWidget);
      await replace(h);
      await tester.pumpAndSettle();
      expect(find.widgetWithText(TextButton, l10n.actionDelete), findsNothing);
      await tester.tap(find.widgetWithText(TextButton, l10n.actionCancel));
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', endpoint), isEmpty);
      expect(find.text('Private old story'), findsNothing);
    },
  );

  testWidgets(
    'empty author story response is a neutral empty screen, not invalid index error',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', '/api/v1/stories/users/author', (_) => <Object>[]);
      await openStory(tester, h, const StoryViewerScreen(userId: 'author'));
      await tester.pumpAndSettle();
      final l10n = await english();
      expect(find.text(l10n.storyViewerEmptyTitle), findsOneWidget);
      expect(find.text(l10n.actionRetry), findsNothing);
    },
  );

  testWidgets(
    'held old story tray cannot dispatch next private archive read or populate replacement index',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      h.backend
        ..on(
          'GET',
          '/api/v1/stories/tray',
          (r) => r.headers['Authorization'] == 'Bearer access'
              ? held.future
              : [
                  {
                    'authorId': 'new-author',
                    'authorDisplayName': 'Replacement visible tray',
                    'storyCount': 1,
                  },
                ],
        )
        ..on('GET', '/api/v1/stories/archive', (_) => <Object>[]);
      await h.boot();
      await pumpScreen(tester, h, const StoriesScreen());
      await tester.pump();
      expect(h.backend.calls('GET', '/api/v1/stories/tray'), hasLength(1));
      await replace(h);
      await tester.pumpAndSettle();
      held.complete([
        {
          'authorId': 'old-author',
          'authorDisplayName': 'Old private tray',
          'storyCount': 1,
        },
      ]);
      await tester.pumpAndSettle();
      expect(find.text('Old private tray'), findsNothing);
      expect(find.text('Replacement visible tray'), findsOneWidget);
      final archive = h.backend.calls('GET', '/api/v1/stories/archive');
      expect(archive, hasLength(1));
      expect(
        archive.single.headers['Authorization'],
        'Bearer replacement-story',
      );
    },
  );
  testWidgets(
    'old reaction picker selection disappears when viewer scope retires',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on(
          'GET',
          endpoint,
          (_) => {
            ...story(author: 'other'),
            'viewerReaction': 'LIKE',
            'reactionCount': 1,
          },
        )
        ..on('POST', '$endpoint/views', (_) => FakeBackend.json(null, 204));
      await openStory(
        tester,
        h,
        const StoryViewerScreen.single(storyId: first),
      );
      final l10n = await english();
      await tester.tap(find.byTooltip(l10n.reactionsLike));
      await tester.pumpAndSettle();
      expect(find.text(l10n.reactionsRemove), findsOneWidget);
      await replace(h);
      await tester.pumpAndSettle();
      expect(find.text(l10n.reactionsRemove), findsNothing);
      expect(find.text('Private old story'), findsNothing);
      expect(h.backend.calls('PUT', '/api/v1/reactions/STORY/$first'), isEmpty);
      expect(
        h.backend.calls('DELETE', '/api/v1/reactions/STORY/$first'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'held story reply from old owner cannot navigate or show success to replacement',
    (tester) async {
      final h = TestHarness();
      final reply = Completer<Object?>();
      h.backend
        ..on('GET', endpoint, (_) => story(author: 'other'))
        ..on('POST', '$endpoint/views', (_) => FakeBackend.json(null, 204))
        ..on('POST', '$endpoint/replies', (_) => reply.future);
      await openStory(
        tester,
        h,
        const StoryViewerScreen.single(storyId: first),
      );
      final l10n = await english();
      await tester.enterText(find.byType(TextField), 'Synthetic reply');
      await tester.pump();
      await tester.tap(find.byTooltip(l10n.actionSend));
      await tester.pump();
      expect(h.backend.calls('POST', '$endpoint/replies'), hasLength(1));
      await replace(h);
      await tester.pumpAndSettle();
      reply.complete(
        FakeBackend.json({
          'conversationId': 'old-conversation',
          'message': {
            'id': 'old-message',
            'conversationId': 'old-conversation',
            'senderId': 'u-me',
            'body': 'Synthetic reply',
          },
        }, 201),
      );
      await tester.pumpAndSettle();
      expect(find.text(l10n.storyReplySent), findsNothing);
      expect(find.text(l10n.storyReplyViewChat), findsNothing);
      expect(find.text('Synthetic reply'), findsNothing);
      expect(h.backend.calls('POST', '$endpoint/replies'), hasLength(1));
    },
  );
}
