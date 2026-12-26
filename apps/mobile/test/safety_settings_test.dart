import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/features/settings/interaction_limits_screen.dart';
import 'package:nexora_mobile/src/features/settings/muted_words_screen.dart';
import 'package:nexora_mobile/src/models/comment.dart';

import 'support/harness.dart';

http.Response validation(String field, String code, String message) => FakeBackend.json({
      'error': {
        'code': 'VALIDATION_FAILED',
        'message': 'Some fields are invalid.',
        'details': [
          {'field': field, 'code': code, 'message': message},
        ],
      },
    }, 400);

Map<String, Object?> muted(String keyword, {String scope = 'ALL', String? expiresAt}) => {
      'keyword': keyword,
      'scope': scope,
      'expiresAt': expiresAt,
      'createdAt': '2026-01-01T00:00:00Z',
    };

Map<String, Object?> commentJson(String id, {String? body = 'hello', bool collapsed = false}) => {
      'id': id,
      'postId': 'p-1',
      'authorId': 'u-2',
      'authorHandle': 'someone',
      'authorDisplayName': 'Some One',
      'depth': 0,
      'body': body,
      'reactionCount': 0,
      'replyCount': 0,
      'state': 'PUBLISHED',
      'pendingReview': false,
      'pinned': false,
      'canReply': true,
      'isOwn': false,
      'canModerate': false,
      'createdAt': '2026-01-01T00:00:00Z',
      'replies': <Object>[],
      'collapsed': collapsed,
    };

/// Scrolls the screen's list until [finder] is built and on screen; [up] for something above the viewport.
Future<void> reveal(WidgetTester tester, Finder finder, {bool up = false}) async {
  await tester.scrollUntilVisible(finder, up ? -200 : 200,
      scrollable: find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable)).first);
  await tester.pumpAndSettle();
}

void main() {
  group('muted words', () {
    testWidgets('lists, adds with scope and duration, and removes muted words', (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/graph/muted-keywords', (_) => [muted('spoilers', scope: 'FEED')])
        ..on('POST', '/api/v1/graph/muted-keywords', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          // The server answers with its normalised form, which is what the list must show.
          return FakeBackend.json(
            muted((body['keyword'] as String).toLowerCase(), scope: body['scope'] as String,
                expiresAt: '2026-01-08T00:00:00Z'),
            201,
          );
        })
        ..on('DELETE', '/api/v1/graph/muted-keywords', (_) => http.Response('', 204));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const MutedWordsScreen());
      await tester.pumpAndSettle();

      expect(find.text('spoilers'), findsOneWidget);
      expect(find.text(l10n.mutedWordsCount(1, MutedWordsScreen.maxKeywords)), findsOneWidget);

      await tester.enterText(find.byKey(const Key('muted-words-input')), 'Café');
      await tester.tap(find.text(l10n.mutedWordsForever));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.mutedWordsWeek).last);
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('muted-words-add')));
      await tester.tap(find.byKey(const Key('muted-words-add')));
      await tester.pumpAndSettle();

      final post = harness.backend.calls('POST', '/api/v1/graph/muted-keywords').single;
      expect(jsonDecode(post.body), {'keyword': 'Café', 'scope': 'ALL', 'days': 7});
      expect(find.text('café'), findsOneWidget);
      expect(find.text(l10n.mutedWordsCount(2, MutedWordsScreen.maxKeywords)), findsOneWidget);

      // Let the "Muted …" snackbar go, so it does not sit over the row.
      await tester.pump(const Duration(seconds: 6));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('muted-spoilers')));
      await tester.tap(find.descendant(
        of: find.byKey(const Key('muted-spoilers')),
        matching: find.byType(OutlinedButton),
      ));
      await tester.pumpAndSettle();
      final delete = harness.backend.calls('DELETE', '/api/v1/graph/muted-keywords').single;
      expect(delete.url.queryParameters['keyword'], 'spoilers');
      expect(find.text('spoilers'), findsNothing);
    });

    testWidgets('shows the server’s cap refusal and keeps the text', (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/graph/muted-keywords', (_) => <Object>[])
        ..on('POST', '/api/v1/graph/muted-keywords',
            (_) => validation('keyword', 'TOO_MANY', 'You can mute up to 100 words.'));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const MutedWordsScreen());
      await tester.pumpAndSettle();
      expect(find.text(l10n.mutedWordsEmptyTitle), findsOneWidget);

      await tester.enterText(find.byKey(const Key('muted-words-input')), 'one more');
      await tester.tap(find.byKey(const Key('muted-words-add')));
      await tester.pumpAndSettle();

      expect(find.text(l10n.mutedWordsErrorTooMany(MutedWordsScreen.maxKeywords)), findsOneWidget);
      expect(find.text('one more'), findsOneWidget);
    });

    testWidgets('an empty word is refused without a request', (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/graph/muted-keywords', (_) => <Object>[]);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const MutedWordsScreen());
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('muted-words-add')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.mutedWordsErrorRequired), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/graph/muted-keywords'), isEmpty);
    });
  });

  group('interaction limits', () {
    testWidgets('turns limits on with duration, surfaces and audience, then shows the expiry',
        (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/users/me/interaction-limits', (_) => {
              'active': false,
              'enabledAt': null,
              'expiresAt': null,
              'surfaces': <String>[],
              'nonFollowers': false,
              'recentFollowers': false,
            })
        ..on('PUT', '/api/v1/users/me/interaction-limits', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          return {
            'active': true,
            'enabledAt': '2026-01-01T00:00:00Z',
            'expiresAt': '2026-01-15T00:00:00Z',
            'surfaces': body['surfaces'],
            'nonFollowers': body['nonFollowers'],
            'recentFollowers': body['recentFollowers'],
          };
        });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InteractionLimitsScreen());
      await tester.pumpAndSettle();

      expect(find.text(l10n.interactionLimitsStatusOff), findsOneWidget);

      await tester.tap(find.byKey(const Key('interaction-limits-duration')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.interactionLimitsDays(14)).last);
      await tester.pumpAndSettle();

      final messages = find.byKey(const Key('interaction-limits-MESSAGES'));
      await reveal(tester, messages);
      await tester.tap(messages);
      final recent = find.byKey(const Key('interaction-limits-recent-followers'));
      await reveal(tester, recent);
      await tester.tap(recent);
      await tester.pumpAndSettle();

      final save = find.byKey(const Key('interaction-limits-save'));
      await reveal(tester, save);
      await tester.tap(save);
      await tester.pumpAndSettle();

      final put = harness.backend.calls('PUT', '/api/v1/users/me/interaction-limits').single;
      expect(jsonDecode(put.body), {
        'durationDays': 14,
        'surfaces': ['COMMENTS', 'MENTIONS'],
        'nonFollowers': true,
        'recentFollowers': false,
      });
      await reveal(tester, find.byKey(const Key('interaction-limits-status')), up: true);
      expect(find.text(l10n.interactionLimitsStatusOff), findsNothing);
      expect(find.textContaining('On until'), findsOneWidget);
      await reveal(tester, find.text(l10n.interactionLimitsUpdate));
      expect(find.text(l10n.interactionLimitsUpdate), findsOneWidget);
    });

    testWidgets('refuses an empty surface list locally and shows the server’s audience refusal',
        (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/users/me/interaction-limits', (_) => {
              'active': false,
              'surfaces': <String>[],
              'nonFollowers': false,
              'recentFollowers': false,
            })
        ..on('PUT', '/api/v1/users/me/interaction-limits', (_) => validation('nonFollowers', 'REQUIRED',
            'Choose who to limit: accounts that don\'t follow you, recent followers, or both.'));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InteractionLimitsScreen());
      await tester.pumpAndSettle();

      for (final wire in ['COMMENTS', 'MESSAGES', 'MENTIONS']) {
        final box = find.byKey(Key('interaction-limits-$wire'));
        await reveal(tester, box);
        await tester.tap(box);
        await tester.pumpAndSettle();
      }
      final save = find.byKey(const Key('interaction-limits-save'));
      await reveal(tester, save);
      await tester.tap(save);
      await tester.pumpAndSettle();
      // An empty list means "all three" to the server, so it is never sent.
      expect(harness.backend.calls('PUT', '/api/v1/users/me/interaction-limits'), isEmpty);
      expect(find.text(l10n.interactionLimitsErrorSurface), findsOneWidget);

      final comments = find.byKey(const Key('interaction-limits-COMMENTS'));
      await reveal(tester, comments, up: true);
      await tester.tap(comments);
      for (final key in ['interaction-limits-non-followers', 'interaction-limits-recent-followers']) {
        final toggle = find.byKey(Key(key));
        await reveal(tester, toggle);
        await tester.tap(toggle);
      }
      await tester.pumpAndSettle();
      await reveal(tester, save);
      await tester.tap(save);
      await tester.pumpAndSettle();
      expect(harness.backend.calls('PUT', '/api/v1/users/me/interaction-limits'), hasLength(1));
      expect(find.text(l10n.interactionLimitsErrorAudience), findsOneWidget);
    });

    testWidgets('shows current limits and removes them after confirming', (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/users/me/interaction-limits', (_) => {
              'active': true,
              'enabledAt': '2026-01-01T00:00:00Z',
              'expiresAt': '2026-01-08T00:00:00Z',
              'surfaces': ['COMMENTS'],
              'nonFollowers': true,
              'recentFollowers': false,
            })
        ..on('DELETE', '/api/v1/users/me/interaction-limits', (_) => http.Response('', 204));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const InteractionLimitsScreen());
      await tester.pumpAndSettle();

      expect(find.textContaining('On until'), findsOneWidget);
      expect(find.text('${l10n.interactionLimitsWhatLabel}: ${l10n.interactionLimitsComments}'),
          findsOneWidget);
      expect(find.text('${l10n.interactionLimitsWhoLabel}: ${l10n.interactionLimitsNonFollowers}'),
          findsOneWidget);

      await tester.tap(find.byKey(const Key('interaction-limits-remove')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.interactionLimitsRemoveTitle), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, l10n.interactionLimitsRemove));
      await tester.pumpAndSettle();

      expect(harness.backend.calls('DELETE', '/api/v1/users/me/interaction-limits'), hasLength(1));
      expect(find.text(l10n.interactionLimitsStatusOff), findsOneWidget);
    });
  });

  group('comments', () {
    testWidgets('a comment collapsed by a muted word shows a row, and Show reveals only it',
        (tester) async {
      final harness = TestHarness();
      await harness.boot();
      final l10n = await english();
      final comment = Comment.fromJson(commentJson('c-1', body: null, collapsed: true));
      expect(comment.bodyWithheld, isTrue);
      final asked = <String>[];
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: CommentTile(
            comment: comment,
            onReply: (_) {},
            onChanged: () async {},
            onRevealMuted: (c) async {
              asked.add(c.id);
              return 'the muted words';
            },
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text(l10n.commentMutedCollapsed), findsOneWidget);
      expect(find.text('Some One'), findsNothing);
      await tester.tap(find.text(l10n.commentMutedShow));
      await tester.pumpAndSettle();

      expect(asked, ['c-1']);
      expect(find.text('the muted words'), findsOneWidget);
      expect(find.text(l10n.commentMutedShown), findsOneWidget);
      expect(find.text(l10n.commentMutedCollapsed), findsNothing);
    });

    testWidgets('the post author’s held list approves a held comment', (tester) async {
      final harness = TestHarness();
      const heldId='11111111-1111-4111-8111-111111111111';
      harness.backend.on('POST', '/api/v1/comments/$heldId/approve', (_) => {
        ...commentJson(heldId,body:'held for restrict'),'canModerate':true,
      });
      await harness.boot();
      final l10n = await english();
      var reloaded = 0;
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: HeldCommentsSection(
            comments: [Comment.fromJson({...commentJson(heldId,body:'held for restrict'),'state':'HELD','pendingReview':true,'canModerate':true})],
            onChanged: () async => reloaded++,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text(l10n.commentHeldTitle(1)), findsOneWidget);
      expect(find.text('held for restrict'), findsOneWidget);
      await tester.tap(find.text(l10n.commentApprove));
      await tester.pumpAndSettle();
      expect(harness.backend.calls('POST','/api/v1/comments/$heldId/approve'),hasLength(1));
      expect(find.text(l10n.commentHeldKeepHidden),findsNothing);
      expect(reloaded, 1);
    });
  });
}
