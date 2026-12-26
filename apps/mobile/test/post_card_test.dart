import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/services/outbox.dart';

import 'support/harness.dart';

Post samplePost({bool isOwn = false, int reactions = 0, String? viewerReaction}) => Post.fromJson({
      'id': 'p1',
      'authorId': isOwn ? 'u-me' : 'u-priya',
      'authorHandle': isOwn ? 'ankit' : 'priya',
      'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
      'body': 'Original text',
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': isOwn,
      'reactionCount': reactions,
      'viewerReaction': ?viewerReaction,
      'canReply': true,
    });

Future<TestHarness> ready() async {
  final harness = TestHarness();
  await harness.boot();
  return harness;
}

Future<void> pumpCard(WidgetTester tester, TestHarness harness, Post post, {ValueChanged<Post>? onEdited}) =>
    pumpScreen(
      tester,
      harness,
      Scaffold(body: SingleChildScrollView(child: PostCard(post: post, onEdited: onEdited))),
    );

void main() {
  final haptics = <String>[];
  setUp(() {
    haptics.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'HapticFeedback.vibrate') haptics.add(call.arguments as String? ?? 'vibrate');
        return null;
      },
    );
  });

  testWidgets('tapping react is optimistic, with a haptic', (tester) async {
    final harness = await ready();
    harness.backend.on('PUT', '/api/v1/reactions/POST/p1', (request) { final type = (jsonDecode(request.body) as Map)['reactionType'] as String; return {'total':1,'breakdown':{type:1},'ownReaction':type}; });
    final post = samplePost();
    await pumpCard(tester, harness, post);

    await tester.tap(find.byIcon(Icons.thumb_up_alt_outlined));
    await tester.pumpAndSettle();
    expect(post.viewerReaction, 'LIKE');
    expect(post.reactionCount, 1);
    expect(haptics, contains('HapticFeedbackType.selectionClick'));
    expect(harness.backend.calls('PUT', '/api/v1/reactions/POST/p1'), hasLength(1));
  });

  testWidgets('a refused reaction rolls back and buzzes', (tester) async {
    final harness = await ready();
    harness.backend.on(
      'PUT',
      '/api/v1/reactions/POST/p1',
      (_) => FakeBackend.json({'error': {'code': 'FORBIDDEN', 'message': 'Not allowed'}}, 403),
    );
    final post = samplePost();
    await pumpCard(tester, harness, post);

    await tester.tap(find.byIcon(Icons.thumb_up_alt_outlined));
    await tester.pumpAndSettle();
    expect(post.viewerReaction, isNull);
    expect(post.reactionCount, 0);
    expect(haptics, contains('HapticFeedbackType.heavyImpact'));
    expect(find.text('Not allowed'), findsOneWidget);
  });

  testWidgets('offline, the reaction is kept and queued in the outbox', (tester) async {
    final harness = await ready();
    harness.backend.offline = true;
    harness.services.network.reportDevice(false);
    final post = samplePost();
    await pumpCard(tester, harness, post);
    final l10n = await english();

    await tester.tap(find.byIcon(Icons.thumb_up_alt_outlined));
    await tester.pumpAndSettle();
    expect(post.viewerReaction, 'LIKE', reason: 'not rolled back');
    final queued = harness.services.outbox.pendingReactionFor('POST', 'p1');
    expect(queued?.kind, OutboxKind.reaction);
    expect(queued?.reactionType, 'LIKE');
    expect(find.text(l10n.postReactionQueued), findsOneWidget);

    // Back online: the drain sends it and empties the queue.
    harness.backend
      ..offline = false
      ..on('PUT', '/api/v1/reactions/POST/p1', (request) { final type = (jsonDecode(request.body) as Map)['reactionType'] as String; return {'total':1,'breakdown':{type:1},'ownReaction':type}; });
    await harness.services.outbox.drain();
    await tester.pumpAndSettle();
    expect(harness.services.outbox.pendingCount, 0);
  });

  testWidgets('long-press opens a picker with every server reaction type', (tester) async {
    final harness = await ready();
    harness.backend.on('PUT', '/api/v1/reactions/POST/p1', (request) { final type = (jsonDecode(request.body) as Map)['reactionType'] as String; return {'total':1,'breakdown':{type:1},'ownReaction':type}; });
    final post = samplePost();
    await pumpCard(tester, harness, post);
    final l10n = await english();

    await tester.longPress(find.byIcon(Icons.thumb_up_alt_outlined));
    await tester.pumpAndSettle();
    for (final label in [
      l10n.reactionsLike,
      l10n.reactionsLove,
      l10n.reactionsLaugh,
      l10n.reactionsWow,
      l10n.reactionsSad,
      l10n.reactionsSupport,
    ]) {
      expect(find.text(label), findsOneWidget, reason: label);
    }
    await tester.tap(find.text(l10n.reactionsLove));
    await tester.pumpAndSettle();
    expect(post.viewerReaction, 'LOVE');
    final body = jsonDecode(harness.backend.calls('PUT', '/api/v1/reactions/POST/p1').single.body);
    expect(body, containsPair('reactionType', 'LOVE'));
  });

  testWidgets('reactions sheet: tabs per used type, actors hydrated, withheld ones counted', (tester) async {
    final harness = await ready();
    harness.backend
      ..on('GET', '/api/v1/reactions/POST/p1', (_) => {
            'total': 3,
            'breakdown': {'LIKE': 2, 'LOVE': 1, 'SAD': 0},
          })
      ..on('GET', '/api/v1/reactions/POST/p1/actors/page', (request) {
        final type = request.url.queryParameters['type'];
        final actors = switch (type) {
          'LOVE' => [('u-b', 'LOVE')],
          'LIKE' => [('u-a', 'LIKE'), ('u-hidden', 'LIKE')],
          _ => [('u-a', 'LIKE'), ('u-b', 'LOVE'), ('u-hidden', 'LIKE')],
        };
        return {
          'items': [
            for (final (id, reaction) in actors)
              {'userId': id, 'reactionType': reaction, 'reactedAt': '2026-01-01T00:00:00Z'},
          ],
          'nextCursor': null,
          'totalCount': actors.length,
        };
      })
      ..on('GET', '/api/v1/users/summaries', (_) => [
            {'userId': 'u-a', 'handle': 'asha', 'displayName': 'Asha'},
            {'userId': 'u-b', 'handle': 'bilal', 'displayName': 'Bilal'},
          ]);
    await pumpCard(tester, harness, samplePost(reactions: 3));
    final l10n = await english();

    await tester.tap(find.text(l10n.countReactions(3)));
    await tester.pumpAndSettle();
    expect(find.text(l10n.reactionsTab(l10n.reactionsAll, 3)), findsOneWidget);
    expect(find.text(l10n.reactionsTab(l10n.reactionsLike, 2)), findsOneWidget);
    expect(find.text(l10n.reactionsTab(l10n.reactionsLove, 1)), findsOneWidget);
    // A type with zero reactions gets no tab.
    expect(find.textContaining(l10n.reactionsSad), findsNothing);
    expect(find.text('Asha'), findsOneWidget);
    expect(find.text('Bilal'), findsOneWidget);
    expect(find.text(l10n.reactionsWithheld(1)), findsOneWidget);

    await tester.tap(find.text(l10n.reactionsTab(l10n.reactionsLove, 1)));
    await tester.pumpAndSettle();
    expect(
      harness.backend
          .calls('GET', '/api/v1/reactions/POST/p1/actors/page')
          .map((r) => r.url.queryParameters['type']),
      contains('LOVE'),
    );
  });

  testWidgets('own post: edit sends PATCH and adopts the server copy', (tester) async {
    final harness = await ready();
    harness.backend.on('PATCH', '/api/v1/posts/p1', (request) {
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      return {
        'id': 'p1',
        'authorId': 'u-me',
        'body': body['body'],
        'audience': 'PUBLIC',
        'isOwn': true,
        'createdAt': DateTime.now().toUtc().toIso8601String(),
        'editedAt': DateTime.now().toUtc().toIso8601String(),
      };
    });
    Post? edited;
    await pumpCard(tester, harness, samplePost(isOwn: true), onEdited: (p) => edited = p);
    final l10n = await english();

    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.postMenuEdit));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('edit-post-body')), 'Fixed the typo');
    await tester.tap(find.text(l10n.actionSave));
    await tester.pumpAndSettle();

    expect(jsonDecode(harness.backend.calls('PATCH', '/api/v1/posts/p1').single.body), {'body': 'Fixed the typo'});
    expect(edited?.body, 'Fixed the typo');
    expect(find.text('Fixed the typo'), findsOneWidget);
    expect(find.textContaining(l10n.postEditedSuffix), findsOneWidget);
  });

  testWidgets('own post: change audience adopts what the server set', (tester) async {
    final harness = await ready();
    harness.backend.on('PATCH', '/api/v1/posts/p1/audience', (_) => {
          'id': 'p1',
          'authorId': 'u-me',
          'body': 'Original text',
          'audience': 'FRIENDS',
          'isOwn': true,
          'createdAt': DateTime.now().toUtc().toIso8601String(),
        });
    await pumpCard(tester, harness, samplePost(isOwn: true));
    final l10n = await english();

    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.postMenuChangeAudience));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.audienceFollowers));
    await tester.pumpAndSettle();

    expect(jsonDecode(harness.backend.calls('PATCH', '/api/v1/posts/p1/audience').single.body),
        containsPair('audience', 'FOLLOWERS'));
    // Narrowed further by the server: the card shows the server's value and says why.
    expect(find.text(l10n.postAudienceNarrowed(l10n.audienceFriends)), findsOneWidget);
  });

  testWidgets('someone else\'s post has no edit; share goes to the system sheet with the web link',
      (tester) async {
    final harness = await ready();
    final shared = <Uri>[];
    final original = SystemShare.shareUri;
    SystemShare.shareUri = (uri, {subject, origin}) async {
        shared.add(uri);
        return SystemShareOutcome.shared;
      };
    addTearDown(() => SystemShare.shareUri = original);
    await pumpCard(tester, harness, samplePost());
    final l10n = await english();

    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    expect(find.text(l10n.postMenuEdit), findsNothing);
    expect(find.text(l10n.postMenuChangeAudience), findsNothing);
    await tester.tap(find.text(l10n.postShareVia));
    await tester.pumpAndSettle();
    expect(shared, [Uri.parse('https://nexora.app/p/p1')]);
  });

  testWidgets('copy link puts the web URL on the clipboard', (tester) async {
    final harness = await ready();
    String? copied;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') copied = (call.arguments as Map)['text'] as String?;
        return null;
      },
    );
    await pumpCard(tester, harness, samplePost());
    final l10n = await english();
    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.actionCopyLink));
    await tester.pumpAndSettle();
    expect(copied, 'https://nexora.app/p/p1');
  });

  test('outbox reactions replace one another per target', () async {
    final harness = await ready();
    final outbox = harness.services.outbox;
    await outbox.enqueueReaction(targetType: 'POST', targetId: 'p1', reactionType: 'LIKE');
    await outbox.enqueueReaction(targetType: 'POST', targetId: 'p1', reactionType: null);
    expect(outbox.pendingCount, 1);
    expect(outbox.pendingReactionFor('POST', 'p1')?.reactionType, isNull);
    harness.backend.on('DELETE', '/api/v1/reactions/POST/p1', (_) => {'total':0,'breakdown':<String,int>{}});
    await outbox.drain();
    expect(harness.backend.calls('DELETE', '/api/v1/reactions/POST/p1'), hasLength(1));
    expect(harness.backend.calls('PUT', '/api/v1/reactions/POST/p1'), isEmpty);
  });
}
