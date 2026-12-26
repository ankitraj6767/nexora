import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/reels/reel_comments_sheet.dart';
import 'package:nexora_mobile/src/models/app_config.dart';
import 'package:nexora_mobile/src/models/comment.dart';
import 'package:nexora_mobile/src/models/gif.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/util/composer_draft.dart';

import 'support/harness.dart';

Map<String, Object?> asset(String id) => {'id': id, 'kind': 'IMAGE', 'status': 'READY', 'renditions': []};

Map<String, Object?> comment(String id, {String body = 'hi'}) => {
      'id': id,
      'postId': 'p1',
      'authorId': 'u-$id',
      'authorHandle': 'h$id',
      'authorDisplayName': 'Person $id',
      'body': body,
      'createdAt': '2025-01-01T00:00:00Z',
      'depth': 0,
      'reactionCount': 0,
      'replyCount': 0,
      'replies': [],
      'isOwn': false,
      'canReply': true,
      'canModerate': false,
      'pendingReview': false,
      'pinned': false,
      'state': 'PUBLISHED',
    };

Map<String, Object?> post(String id, {bool canReply = true, String? archivedAt}) => {
      'id': id,
      'authorId': 'me',
      'authorHandle': 'me',
      'authorDisplayName': 'Me',
      'body': 'words',
      'audience': 'PUBLIC',
      'createdAt': '2025-01-01T00:00:00Z',
      'kind': 'TEXT',
      'isOwn': true,
      'canReply': canReply,
      'archivedAt': ?archivedAt,
    };

/// Pushes [screen] over a home, as the app does, because posting pops the composer.
Future<void> pushOverHome(WidgetTester tester, TestHarness harness, Widget screen) async {
  await pumpScreen(
    tester,
    harness,
    Builder(
      builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => screen)),
          child: const Text('open'),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  group('draft attachments', () {
    test('keep saved order, skip unusable entries and repeated ids, and cap the count', () {
      final parsed = parseDraftAttachments([
        {'assetId': 'a', 'contentType': 'image/png', 'name': 'one.png', 'altText': 'first'},
        {'assetId': ''},
        'garbage',
        {'contentType': 'image/png'},
        {'assetId': 'a'},
        {'assetId': 'b'},
        {'assetId': 'c'},
      ], max: 2);
      expect(parsed.map((entry) => entry.assetId), ['a', 'b']);
      expect(parsed.first.altText, 'first');
      expect(parsed.first.contentType, 'image/png');
      expect(parsed[1].contentType, 'image/jpeg', reason: 'a missing type falls back rather than failing');
      expect(parseDraftAttachments(null), isEmpty);
      expect(parseDraftAttachments({'assetId': 'a'}), isEmpty);
    });

    test('moveItem moves to the final index and treats the ends as no-ops', () {
      final items = ['a', 'b', 'c'];
      expect(moveItem(items, 0, 2), isTrue);
      expect(items, ['b', 'c', 'a']);
      expect(moveItem(items, 2, 0), isTrue);
      expect(items, ['a', 'b', 'c']);
      expect(moveItem(items, 0, -1), isFalse, reason: 'Move earlier on the first item');
      expect(moveItem(items, 2, 3), isFalse, reason: 'Move later on the last item');
      expect(moveItem(items, 5, 0), isFalse);
      expect(items, ['a', 'b', 'c']);
    });
  });

  group('models', () {
    test('a post carries archivedAt only when the server sent it', () {
      final archived = Post.fromJson(post('p1', archivedAt: '2025-02-01T10:00:00Z'));
      expect(archived.isArchived, isTrue);
      expect(archived.archivedAt, DateTime.utc(2025, 2, 1, 10));
      expect(Post.fromJson(post('p2')).isArchived, isFalse);
    });

    test('GIF search is gated on capabilities.gifSearch, with the provider for attribution', () {
      final on = AppConfig.fromJson({
        'capabilities': {'gifSearch': true},
        'gifProvider': 'tenor',
      });
      expect(on.gifSearchAvailable, isTrue);
      expect(on.gifProvider, 'tenor');
      final off = AppConfig.fromJson({'capabilities': <String, Object?>{}});
      expect(off.gifSearchAvailable, isFalse);
      expect(off.gifProvider, isNull);
    });

    test('GIF results keep only https previews with an id', () {
      final page = GifPage.fromJson({
        'items': [
          {'id': 'g1', 'previewUrl': 'https://media.tenor.com/a.gif', 'previewWidth': 10, 'previewHeight': 20},
          {'id': 'g2', 'previewUrl': 'http://media.tenor.com/b.gif'},
          {'id': '', 'previewUrl': 'https://media.tenor.com/c.gif'},
          {'previewUrl': 'https://media.tenor.com/d.gif'},
        ],
        'nextCursor': 'next',
      });
      expect(page.items.map((gif) => gif.id), ['g1']);
      expect(page.items.single.aspectRatio, 0.5);
      expect(page.nextCursor, 'next');
      expect(GifPage.fromJson({'items': [], 'nextCursor': ''}).nextCursor, isNull);
    });

    test('CUSTOM is an audience the composer can offer', () {
      expect(Audience.fromWire('CUSTOM'), Audience.custom);
      expect(Audience.values, contains(Audience.custom));
    });
  });

  group('services', () {
    test('archive is PUT, restore is DELETE, and the archive list is a cursor page', () async {
      final harness = TestHarness();
      harness.backend
        ..on('PUT', '/api/v1/posts/p1/archive', (_) => {...post('p1', archivedAt: '2025-02-01T10:00:00Z'), 'state':'PUBLISHED','pendingApproval':false})
        ..on('DELETE', '/api/v1/posts/p1/archive', (_) => {...post('p1'),'state':'PUBLISHED','pendingApproval':false})
        ..on('GET', '/api/v1/posts/archived', (_) => {
              'items': [post('p1', archivedAt: '2025-02-01T10:00:00Z')],
              'nextCursor': 'c2',
            });
      await harness.boot();
      final posts = harness.services.posts;
      expect((await posts.archive('p1',expectedAuthor:'me')).isArchived, isTrue);
      expect((await posts.unarchive('p1',expectedAuthor:'me')).isArchived, isFalse);
      final page = await posts.archived(cursor: 'c1');
      expect(page.items.single.id, 'p1');
      expect(page.nextCursor, 'c2');
      expect(harness.backend.calls('GET', '/api/v1/posts/archived').single.url.queryParameters['cursor'], 'c1');
    });

    test('the comment thread pages by X-Next-Cursor and never sends after with sort', () async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/posts/p1/comments', (request) {
        final first = request.url.queryParameters['cursor'] == null;
        return http.Response(
          jsonEncode([comment(first ? 'c1' : 'c2')]),
          200,
          headers: {
            'content-type': 'application/json',
            if (first) 'x-next-cursor': 'cur-2',
          },
        );
      });
      await harness.boot();
      final comments = harness.services.comments;
      final first = await comments.threadPage('p1', sort: CommentSort.newest);
      expect(first.items.single.id, 'c1');
      expect(first.nextCursor, 'cur-2');
      final second = await comments.threadPage('p1', sort: CommentSort.newest, cursor: first.nextCursor);
      expect(second.items.single.id, 'c2');
      expect(second.hasMore, isFalse);
      final calls = harness.backend.calls('GET', '/api/v1/posts/p1/comments');
      expect(calls.last.url.queryParameters['cursor'], 'cur-2');
      expect(calls.every((call) => call.url.queryParameters['sort'] == 'NEWEST'), isTrue);
      expect(calls.every((call) => !call.url.queryParameters.containsKey('after')), isTrue);
    });
  });

  group('composer', () {
    testWidgets('retains an opaque unavailable attachment until local removal, then posts in the chosen order',
        (tester) async {
      final harness = TestHarness();
      Map<String, dynamic>? sent;
      harness.backend
        ..on('GET', '/api/v1/media/a1', (_) => asset('a1'))
        ..on('GET', '/api/v1/media/a2', (_) => asset('a2'))
        ..on('GET', '/api/v1/media/gone', (_) => http.Response(
              jsonEncode({'error': {'code': 'MEDIA_NOT_FOUND', 'message': 'Not found.'}}),
              404,
              headers: {'content-type': 'application/json'},
            ))
        ..on('POST', '/api/v1/posts', (request) {
          sent = jsonDecode(request.body) as Map<String, dynamic>;
          return FakeBackend.json({...post('00000000-0000-4000-8000-000000000020'), 'authorId':'u-me','state':'PUBLISHED','pendingApproval':false,'body':(jsonDecode(request.body) as Map)['body'],'audience':(jsonDecode(request.body) as Map)['audience'],'media':[]},201);
        });
      await harness.boot();
      await harness.services.store.writeDraft({
        'body': 'Two photos',
        'audience': 'PUBLIC',
        'attachments': [
          {'assetId': 'a1', 'contentType': 'image/jpeg', 'name': 'first.jpg', 'altText': 'The first'},
          {'assetId': 'gone', 'contentType': 'image/jpeg', 'name': 'reaped.jpg'},
          {'assetId': 'a2', 'contentType': 'image/jpeg', 'name': 'second.jpg'},
        ],
      }, viewerId: 'u-me', generation: harness.services.store.privatePageGeneration);
      final l10n = await english();

      await pushOverHome(tester, harness, const ComposerScreen());
      expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsOneWidget);
      expect(find.text('first.jpg'), findsOneWidget);
      expect(find.text('second.jpg'), findsOneWidget);
      expect(find.text('reaped.jpg'), findsNothing);

      final action = find.widgetWithText(FilledButton, l10n.actionPost);
      expect(tester.widget<FilledButton>(action).onPressed, isNull);
      final remove = find.byKey(const Key('composer-remove-unverified-2'));
      await tester.ensureVisible(remove);
      await tester.tap(remove);
      await tester.pumpAndSettle();
      expect(harness.backend.calls('DELETE', '/api/v1/media/*'), isEmpty);
      expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsNothing);

      // The accessible equivalent of dragging: move the first attachment later.
      await tester.tap(find.byKey(const Key('composer-move-later-1')));
      await tester.pump();
      await tester.tap(find.widgetWithText(FilledButton, l10n.actionPost));
      await tester.pumpAndSettle();

      expect(sent?['mediaAssetIds'], ['a2', 'a1']);
    });

    for (final (description, response) in [
      ('service unavailable', FakeBackend.json(null, 503)),
      ('current session refused', FakeBackend.json(null, 401)),
      ('wrong media identity', FakeBackend.json(asset('different'))),
      ('incomplete success', FakeBackend.json({'id': 'uncertain'})),
      ('invalid JSON', http.Response('invalid JSON', 200)),
    ]) {
      testWidgets('keeps the saved asset when the exact owner read is unconfirmed: $description',
          (tester) async {
        final harness = TestHarness();
        final l10n = await english();
        var count = 0;
        Map<String, dynamic>? posted;
        harness.backend
          ..on('GET', '/api/v1/media/clear', (_) => asset('clear'))
          ..on('GET', '/api/v1/media/uncertain', (request) {
            expect(request.followRedirects, isFalse);
            return count++ == 0 ? response : FakeBackend.json(asset('uncertain'));
          })
          ..on('POST', '/api/v1/posts', (request) {
            posted = jsonDecode(request.body) as Map<String, dynamic>;
            return FakeBackend.json({...post('00000000-0000-4000-8000-000000000020'), 'authorId':'u-me','state':'PUBLISHED','pendingApproval':false,'body':(jsonDecode(request.body) as Map)['body'],'audience':(jsonDecode(request.body) as Map)['audience'],'media':[]},201);
          });
        await harness.boot();
        await harness.services.store.writeDraft({
          'body': 'Original text',
          'audience': 'PUBLIC',
          'attachments': [
            {'assetId': 'clear', 'contentType': 'image/jpeg', 'name': 'clear.jpg'},
            {
              'assetId': 'uncertain',
              'contentType': 'image/jpeg',
              'name': 'saved.jpg',
              'altText': 'Kept locally',
            },
          ],
        }, viewerId: 'u-me', generation: harness.services.store.privatePageGeneration);
        await pushOverHome(tester, harness, const ComposerScreen());
        final action = find.widgetWithText(FilledButton, l10n.actionPost);
        expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsOneWidget);
        expect(find.text('saved.jpg'), findsNothing);
        expect(tester.widget<FilledButton>(action).onPressed, isNull);
        expect(count, 1);
        await tester.enterText(find.byType(TextField).first, 'New text');
        await tester.pump(const Duration(milliseconds: 700));
        final draft = await harness.services.store.readDraft(viewerId: 'u-me');
        final saved = draft!['attachments'] as List<dynamic>;
        expect(saved.map((entry) => entry['assetId']).toList(), ['clear', 'uncertain']);
        expect(saved.last['altText'], 'Kept locally');
        expect(draft['body'], 'New text');
        expect(count, 1);
        expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
        expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
        await tester.ensureVisible(find.text(l10n.actionRetry));
        await tester.tap(find.text(l10n.actionRetry));
        await tester.pumpAndSettle();
        expect(count, 2);
        expect(harness.backend.calls('GET', '/api/v1/media/clear'), hasLength(1));
        expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
        expect(harness.backend.calls('DELETE', '/api/v1/media/*'), isEmpty);
        expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsNothing);
        expect(find.text('saved.jpg'), findsOneWidget);
        await tester.tap(action);
        await tester.pumpAndSettle();
        expect(posted?['mediaAssetIds'], ['clear', 'uncertain']);
        expect(posted?['body'], 'New text');
      });
    }

    testWidgets('removing an unverified reference does not delete the server asset',
        (tester) async {
      final harness = TestHarness();
      final l10n = await english();
      harness.backend.on('GET', '/api/v1/media/unverified', (_) => FakeBackend.json(null, 503));
      await harness.boot();
      await harness.services.store.writeDraft({
        'body': 'Keep the text',
        'audience': 'PUBLIC',
        'attachments': [
          {'assetId': 'unverified', 'contentType': 'image/jpeg'},
        ],
      }, viewerId: 'u-me', generation: harness.services.store.privatePageGeneration);
      await pushOverHome(tester, harness, const ComposerScreen());
      final remove = find.byKey(const Key('composer-remove-unverified-1'));
      await tester.ensureVisible(remove);
      await tester.tap(remove);
      await tester.pump(const Duration(milliseconds: 700));
      expect(harness.backend.calls('GET', '/api/v1/media/unverified'), hasLength(1));
      expect(harness.backend.calls('DELETE', '/api/v1/media/*'), isEmpty);
      expect((await harness.services.store.readDraft(viewerId: 'u-me'))?['attachments'], isNull);
      expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsNothing);
      expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, l10n.actionPost)).onPressed,
          isNotNull);
    });

    for (final retire in [false, true]) {
      testWidgets('a delayed media verification cannot override removal or retired credentials: $retire',
          (tester) async {
        final harness = TestHarness();
        final l10n = await english();
        final held = Completer<http.Response>();
        var reads = 0;
        harness.backend.on('GET', '/api/v1/media/unverified', (_) {
          return reads++ == 0 ? FakeBackend.json(null, 503) : held.future;
        });
        await harness.boot();
        await harness.services.store.writeDraft({
          'body': 'Original text',
          'audience': 'PUBLIC',
          'attachments': [
            {'assetId': 'unverified', 'contentType': 'image/jpeg', 'name': 'must-not-appear.jpg'},
          ],
        }, viewerId: 'u-me', generation: harness.services.store.privatePageGeneration);
        await pushOverHome(tester, harness, const ComposerScreen());
        await tester.tap(find.text(l10n.actionRetry));
        await tester.pump();
        expect(reads, 2);
        await tester.enterText(find.byType(TextField).first, 'Latest text');
        if (retire) {
          await harness.services.api.clear();
        } else {
          await tester.tap(find.byKey(const Key('composer-remove-unverified-1')));
          await tester.pump();
        }
        held.complete(FakeBackend.json(asset('unverified')));
        await tester.pump(const Duration(milliseconds: 700));
        await tester.pumpAndSettle();
        expect(find.text('must-not-appear.jpg'), findsNothing);
        expect(harness.backend.calls('DELETE', '/api/v1/media/*'), isEmpty);
        expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
        final stored = await harness.services.store.readDraft(viewerId: 'u-me');
        expect(stored?['body'], retire ? 'Original text' : 'Latest text');
        expect(stored?['attachments'], retire ? isNotNull : isNull);
      });
    }

    testWidgets('same-account relock keeps an unresolved row and permits a new explicit exact read',
        (tester) async {
      final harness = TestHarness();
      final l10n = await english();
      final held = Completer<http.Response>();
      var reads = 0;
      harness.backend.on('GET', '/api/v1/media/unverified', (_) {
        return switch (++reads) {
          1 => FakeBackend.json(null, 503),
          2 => held.future,
          _ => FakeBackend.json(asset('unverified')),
        };
      });
      await harness.boot();
      await harness.services.store.writeDraft({
        'body': 'Original body',
        'audience': 'PUBLIC',
        'attachments': [
          {'assetId': 'unverified', 'contentType': 'image/jpeg', 'name': 'now-verified.jpg'},
        ],
      }, viewerId: 'u-me', generation: harness.services.store.privatePageGeneration);
      await pushOverHome(tester, harness, const ComposerScreen());
      final again = find.text(l10n.actionRetry);
      await tester.tap(again);
      await tester.pump();
      expect(reads, 2);
      await harness.services.api.setTokens(
        const TokenPair(accessToken: 'fixture-new-access', refreshToken: 'fixture-new-refresh'),
      );
      held.complete(FakeBackend.json(asset('unverified')));
      await tester.pumpAndSettle();
      expect(find.text('now-verified.jpg'), findsNothing);
      expect(find.text(l10n.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(again, findsNothing);
      // A token swap alone is not proof of identity. Hide the private draft until /users/me.
      expect(reads, 2);
      await harness.services.session.refreshProfile();
      await tester.pumpAndSettle();
      expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsOneWidget);
      expect(again, findsOneWidget);
      await tester.tap(again);
      await tester.pumpAndSettle();
      expect(reads, 3);
      expect(find.text(l10n.composerDraftAttachmentUnconfirmed), findsNothing);
      expect(find.text('now-verified.jpg'), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
    });

    testWidgets('a CUSTOM post sends the chosen people', (tester) async {
      final harness = TestHarness();
      Map<String, dynamic>? sent;
      harness.backend
        ..on('GET', '/api/v1/graph/followers/*', (_) => [
              {'userId': 'u-asha', 'handle': 'asha', 'displayName': 'Asha', 'since': '2025-01-01T00:00:00Z'},
            ])
        ..on('GET', '/api/v1/graph/friends/*', (_) => [
              {'userId': 'u-ravi', 'since': '2025-01-01T00:00:00Z'},
            ])
        ..on('GET', '/api/v1/users/summaries', (_) => [
              {'userId': 'u-ravi', 'handle': 'ravi', 'displayName': 'Ravi'},
            ])
        ..on('POST', '/api/v1/posts', (request) {
          sent = jsonDecode(request.body) as Map<String, dynamic>;
          return FakeBackend.json({...post('00000000-0000-4000-8000-000000000020'), 'authorId':'u-me','state':'PUBLISHED','pendingApproval':false,'body':(jsonDecode(request.body) as Map)['body'],'audience':(jsonDecode(request.body) as Map)['audience'],'media':[]},201);
        });
      await harness.boot();
      final l10n = await english();

      await pushOverHome(tester, harness, const ComposerScreen());
      await tester.enterText(find.byType(TextField).first, 'Just for two');
      await tester.tap(find.text(l10n.audiencePublic));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('composer-audience-CUSTOM')));
      await tester.tap(find.byKey(const Key('composer-audience-CUSTOM')));
      await tester.pumpAndSettle();

      expect(find.text('Asha'), findsOneWidget);
      expect(find.text('Ravi'), findsOneWidget, reason: 'friends are hydrated through /users/summaries');
      await tester.tap(find.byKey(const Key('custom-audience-u-ravi')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('custom-audience-done')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.composerCustomAudienceLabel(1)), findsOneWidget);

      await tester.tap(find.widgetWithText(FilledButton, l10n.actionPost));
      await tester.pumpAndSettle();
      expect(sent?['audience'], 'CUSTOM');
      expect(sent?['customAudienceUserIds'], ['u-ravi']);
    });
  });

  testWidgets('reel comments sheet reads the companion post, pages by cursor, and posts to it', (tester) async {
    final harness = TestHarness();
    var submitted=false;
    final created={...comment('22222222-2222-4222-8222-222222222222',body:'Nice reel'),
      'authorId':'u-me','isOwn':true,'collapsed':false};
    harness.backend
      ..on('GET', '/api/v1/posts/p1', (_) => {...post('p1'),'commentCount':submitted?7:4})
      ..on('GET', '/api/v1/posts/p1/comments', (request) {
        final first = request.url.queryParameters['cursor'] == null;
        return http.Response(
          jsonEncode([if (submitted&&first) created, comment(first ? 'c1' : 'c2', body: first ? 'First page' : 'Second page')]),
          200,
          headers: {'content-type': 'application/json', if (first) 'x-next-cursor': 'cur-2'},
        );
      })
      ..on('POST', '/api/v1/posts/p1/comments', (request) {
        expect(request.headers['Idempotency-Key'],isNotEmpty);
        submitted=true;
        return FakeBackend.json(created,201);
      });
    await harness.boot();

    await pumpScreen(tester, harness, const Scaffold(body: ReelCommentsSheet(postId: 'p1')));
    await tester.pumpAndSettle();
    expect(find.text('First page'), findsOneWidget);

    await tester.tap(find.byKey(const Key('reel-comments-more')));
    await tester.pumpAndSettle();
    expect(find.text('Second page'), findsOneWidget);
    expect(
      harness.backend.calls('GET', '/api/v1/posts/p1/comments').last.url.queryParameters['cursor'],
      'cur-2',
    );

    await tester.enterText(find.byKey(const Key('reel-comments-field')), 'Nice reel');
    await tester.pump();
    await tester.tap(find.byKey(const Key('reel-comments-send')));
    await tester.pumpAndSettle();
    expect(harness.backend.calls('POST', '/api/v1/posts/p1/comments'), hasLength(1));
    expect(find.text('Nice reel'), findsOneWidget);
  });
}
