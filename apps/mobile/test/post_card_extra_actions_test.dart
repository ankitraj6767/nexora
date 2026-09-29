import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

Post _post({bool pendingApproval = false, bool reviewUnavailable = false, bool isOwn = false}) => Post.fromJson({
      'id': 'p1',
      'authorId': isOwn ? 'u-me' : 'u-priya',
      'authorHandle': isOwn ? 'ankit' : 'priya',
      'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
      'body': 'In the community',
      'audience': 'PUBLIC',
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'isOwn': isOwn,
      'canReply': true,
      'communityId': 'c1',
      'pendingApproval': pendingApproval,
      'pendingReviewUnavailable': reviewUnavailable,
    });

Future<TestHarness> _pump(WidgetTester tester, Post post, {List<PostCardAction> extra = const []}) async {
  final harness = TestHarness();
  await harness.boot();
  await pumpScreen(
    tester,
    harness,
    Scaffold(body: SingleChildScrollView(child: PostCard(post: post, extraActions: extra))),
  );
  return harness;
}

void main() {
  testWidgets('an extra action appears in the overflow menu and runs after the menu closes', (tester) async {
    var pinned = 0;
    await _pump(tester, _post(), extra: [
      PostCardAction(
        key: const ValueKey('community-pin-p1'),
        icon: Icons.push_pin,
        label: 'Pin',
        semanticsLabel: 'Pin Priya’s post to the top of the community',
        onSelected: () async => pinned++,
      ),
    ]);
    final l10n = await english();

    // Not drawn under the post any more: only inside the menu.
    expect(find.byKey(const ValueKey('community-pin-p1')), findsNothing);
    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('community-pin-p1')), findsOneWidget);
    expect(find.bySemanticsLabel('Pin Priya’s post to the top of the community'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('community-pin-p1')));
    await tester.pumpAndSettle();
    expect(pinned, 1);
    expect(find.byKey(const ValueKey('community-pin-p1')), findsNothing, reason: 'the menu closed');
  });

  testWidgets('without extra actions the menu is unchanged', (tester) async {
    await _pump(tester, _post());
    final l10n = await english();

    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    expect(find.text('Pin'), findsNothing);
    expect(find.text(l10n.actionReport), findsOneWidget);
  });

  testWidgets('a disabled extra action cannot be chosen while it is in flight', (tester) async {
    var pinned = 0;
    await _pump(tester, _post(), extra: [
      PostCardAction(
        key: const ValueKey('community-unpin-p1'),
        icon: Icons.push_pin_outlined,
        label: 'Unpin',
        enabled: false,
        onSelected: () async => pinned++,
      ),
    ]);
    final l10n = await english();

    await tester.tap(find.byTooltip(l10n.postMoreOptions));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('community-unpin-p1')));
    await tester.pumpAndSettle();
    expect(pinned, 0);
  });

  testWidgets('a held post nobody can review tells its author why', (tester) async {
    await _pump(tester, _post(isOwn: true, pendingApproval: true, reviewUnavailable: true));
    final l10n = await english();

    expect(find.text(l10n.postUnderReview), findsOneWidget);
    expect(find.text(l10n.postReviewUnavailable), findsOneWidget);
  });

  testWidgets('an ordinary held post shows only the review pill', (tester) async {
    await _pump(tester, _post(isOwn: true, pendingApproval: true));
    final l10n = await english();

    expect(find.text(l10n.postUnderReview), findsOneWidget);
    expect(find.byKey(const Key('post-review-unavailable')), findsNothing);
  });
}
