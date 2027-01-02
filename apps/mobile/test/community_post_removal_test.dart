import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';
import 'community_shell_report_receipt_test.dart' show timelinePage;

const p1 = '00000000-0000-4000-8000-000000000101';
const pOwn = '00000000-0000-4000-8000-000000000102';

/// A community moderator removes a published post (V1078): the Remove action in the post's overflow menu, the
/// reason sheet, the request it sends, and what the author sees afterwards.
void main() {
  Map<String, Object?> post(
    String id, {
    bool isOwn = false,
    String state = 'PUBLISHED',
  }) => {
    'id': id,
    'authorId': isOwn ? 'u-me' : 'u-priya',
    'authorHandle': isOwn ? 'ankit' : 'priya',
    'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
    'body': 'Post $id',
    'audience': 'PUBLIC',
    'createdAt': isOwn ? '2026-12-01T00:00:00Z' : '2026-12-02T00:00:00Z',
    'isOwn': isOwn,
    'canReply': true,
    'allowReshare': true,
    'viewerBookmarked': false,
    'media': <Object>[],
    'reactionCount': 0,
    'commentCount': 0,
    'shareCount': 0,
    'kind': 'POST',
    'communityId': 'c1',
    'pendingApproval': state == 'PENDING_APPROVAL',
    'state': state,
  };

  Future<TestHarness> openCommunity(
    WidgetTester tester, {
    String role = 'MODERATOR',
    Object? removal,
  }) async {
    final harness = TestHarness();
    harness.backend
      ..on(
        'GET',
        '/api/v1/communities/c1',
        (_) => {
          'id': 'c1',
          'slug': 'riders',
          'name': 'Riders',
          'visibility': 'PUBLIC',
          'viewerRole': role,
          'canRead': true,
          'ownerId': 'u-owner',
          'memberCount': 2,
          'postCount': 2,
          'viewerBanned': false,
          'viewerRequestPending': false,
          'approvalRequired': false,
          'postApprovalRequired': false,
          'memberInviteEnabled': true,
          'quarantined': false,
          'createdAt': '2026-01-01T00:00:00Z',
        },
      )
      ..on('GET', '/api/v1/communities/c1/rules', (_) => const [])
      ..on('GET', '/api/v1/communities/c1/announcements', (_) => const [])
      ..on('GET', '/api/v1/communities/c1/events', (_) => const <Object>[])
      ..on('GET', '/api/v1/communities/c1/pins', (_) => const [])
      ..on(
        'GET',
        '/api/v1/posts/community/c1/page',
        (_) => timelinePage([post(p1), post(pOwn, isOwn: true)]),
      )
      ..on('DELETE', '/api/v1/communities/c1/posts/*', (_) => removal);
    await harness.boot();
    await pumpScreen(
      tester,
      harness,
      const CommunityDetailScreen(communityId: 'c1'),
    );
    await tester.pumpAndSettle();
    return harness;
  }

  Future<void> openMenu(WidgetTester tester, String postId) async {
    final l10n = await english();
    final card = find.byKey(ValueKey('community-post-$postId'));
    await tester.scrollUntilVisible(
      card,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    final menu = find.descendant(
      of: card,
      matching: find.byTooltip(l10n.postMoreOptions),
    );
    await tester.ensureVisible(menu);
    await tester.pumpAndSettle();
    if (menu.hitTestable().evaluate().isEmpty) {
      await tester.drag(find.byType(ListView).first, const Offset(0, -150));
      await tester.pumpAndSettle();
    }
    expect(menu.hitTestable(), findsOneWidget);
    await tester.tap(menu);
    await tester.pumpAndSettle();
  }

  testWidgets(
    'a moderator removes a post with a reason and a note, and it leaves the list',
    (tester) async {
      final harness = await openCommunity(tester);
      final l10n = await english();

      await openMenu(tester, p1);
      expect(
        find.bySemanticsLabel(l10n.communityRemovePostLabel('Priya')),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const ValueKey('community-remove-$p1')));
      await tester.pumpAndSettle();

      // Nothing is preselected, so the submit stays disabled until a reason is chosen.
      expect(find.text(l10n.communityRemoveTitle), findsOneWidget);
      final submit = find.byKey(const Key('community-remove-submit'));
      expect(tester.widget<FilledButton>(submit).onPressed, isNull);

      await tester.tap(
        find.byKey(const Key('community-remove-reason-OFF_TOPIC')),
      );
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('community-remove-note')),
        '  belongs in #sales ',
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(submit);
      await tester.pumpAndSettle();
      await tester.tap(submit);
      await tester.pumpAndSettle();

      final sent = harness.backend
          .calls('DELETE', '/api/v1/communities/c1/posts/$p1')
          .single;
      expect(jsonDecode(sent.body), {
        'reason': 'OFF_TOPIC',
        'note': 'belongs in #sales',
      });
      expect(find.byKey(const ValueKey('community-post-$p1')), findsNothing);
      expect(find.text(l10n.communityRemoved), findsOneWidget);
    },
  );

  testWidgets('dismissing the sheet sends nothing', (tester) async {
    final harness = await openCommunity(tester);
    final l10n = await english();

    await openMenu(tester, p1);
    await tester.tap(find.byKey(const ValueKey('community-remove-$p1')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text(l10n.actionCancel));
    await tester.pumpAndSettle();
    await tester.tap(find.text(l10n.actionCancel));
    await tester.pumpAndSettle();

    expect(
      harness.backend.calls('DELETE', '/api/v1/communities/c1/posts/$p1'),
      isEmpty,
    );
    expect(find.byKey(const ValueKey('community-post-$p1')), findsOneWidget);
  });

  testWidgets('a refusal keeps the post and shows the server\'s reason', (
    tester,
  ) async {
    await openCommunity(
      tester,
      removal: FakeBackend.json({
        'error': {
          'code': 'FORBIDDEN',
          'message': 'A moderator can\'t remove a post by another moderator.',
        },
      }, 403),
    );

    await openMenu(tester, p1);
    await tester.tap(find.byKey(const ValueKey('community-remove-$p1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-remove-reason-SPAM')));
    await tester.pumpAndSettle();
    await tester.ensureVisible(
      find.byKey(const Key('community-remove-submit')),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-remove-submit')));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('community-post-$p1')), findsOneWidget);
    expect(find.textContaining('another moderator'), findsOneWidget);
  });

  testWidgets(
    'not offered on the moderator\'s own post, nor to a plain member',
    (tester) async {
      await openCommunity(tester);
      await openMenu(tester, pOwn);
      expect(
        find.byKey(const ValueKey('community-remove-$pOwn')),
        findsNothing,
      );
      await tester.tapAt(const Offset(5, 5));
      await tester.pumpAndSettle();
    },
  );

  testWidgets('a plain member sees no Remove', (tester) async {
    await openCommunity(tester, role: 'MEMBER');
    await openMenu(tester, p1);
    expect(find.byKey(const ValueKey('community-remove-$p1')), findsNothing);
  });

  group('the author', () {
    Post removed() => Post.fromJson({
      ...post('p9', isOwn: true),
      'archivedAt': '2026-10-02T18:00:00Z',
      'communityRemoval': {
        'reason': 'OFF_TOPIC',
        'removedAt': '2026-10-02T18:00:00Z',
      },
    });

    test('reads the removal from the post view', () {
      final view = removed();
      expect(view.isRemovedByCommunity, isTrue);
      expect(view.communityRemovalReason, 'OFF_TOPIC');
      expect(view.communityRemovedAt, DateTime.utc(2026, 10, 2, 18));
      expect(Post.fromJson(post('p2')).isRemovedByCommunity, isFalse);
    });

    testWidgets(
      'sees "removed by community moderators" with the reason, and no Unarchive',
      (tester) async {
        final harness = TestHarness();
        await harness.boot();
        final l10n = await english();
        await pumpScreen(
          tester,
          harness,
          Scaffold(
            body: SingleChildScrollView(child: PostCard(post: removed())),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text(l10n.communityRemoveReasonOffTopic), findsOneWidget);
        final sentence = l10n.postRemovedByCommunity(
          l10n.communityRemoveReasonOffTopic,
        );
        expect(
          find.byWidgetPredicate(
            (widget) =>
                widget is Semantics && widget.properties.label == sentence,
          ),
          findsOneWidget,
          reason: 'assistive technology reads the whole sentence',
        );
        expect(
          find.textContaining(l10n.postRemovedByCommunityBadge),
          findsOneWidget,
        );

        await tester.tap(find.byTooltip(l10n.postMoreOptions));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('post-menu-archive')), findsNothing);
        expect(
          find.text(l10n.actionDelete),
          findsOneWidget,
          reason: 'the author can still delete it',
        );
      },
    );
  });
}
