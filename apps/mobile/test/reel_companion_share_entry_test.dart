import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';
import 'package:nexora_mobile/src/features/home/post_detail_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/router.dart';
import 'package:nexora_mobile/src/services/services.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/widgets/reaction_bar.dart';

import 'support/harness.dart';

const feed = '/api/v1/shortvideos/feed';
const first = '11111111-1111-4111-8111-111111111111';
const firstPost = '22222222-2222-4222-8222-222222222222';
const author = '33333333-3333-4333-8333-333333333333';
const second = '44444444-4444-4444-8444-444444444444';
const secondPost = '55555555-5555-4555-8555-555555555555';

Map<String, Object?> reel(String id, String postId, String caption) => {
  'id': id,
  'postId': postId,
  'authorId': author,
  'authorDisplayName': 'Creator',
  'caption': caption,
  'durationMs': 1000,
};
Map<String, Object?> page(List<Object?> rows) => {
  'items': rows,
  'nextCursor': null,
  'totalCount': null,
};

final shareEntry = find.byKey(const Key('reel-open-companion-share'));

VoidCallback action(WidgetTester t) => t
    .widget<InkWell>(
      find.descendant(of: shareEntry, matching: find.byType(InkWell)),
    )
    .onTap!;

Future<TestHarness> open(
  WidgetTester t,
  List<Object?> rows, {
  Locale locale = const Locale('en'),
}) async {
  final h = TestHarness();
  h.backend.on('GET', feed, (_) => page(rows));
  await h.boot();
  await pumpScreen(t, h, const ReelsScreen(), locale: locale);
  await t.pumpAndSettle();
  return h;
}

void main() {
  testWidgets(
    'explicit active reel entry opens its companion post route, not a share or media action',
    (t) async {
      final h = await open(t, [reel(first, firstPost, 'first reel')]);
      final l = await english();
      final semantics = t.ensureSemantics();
      await t.pump();
      expect(shareEntry, findsOneWidget);
      expect(find.text(l.reelViewerOpenPost), findsOneWidget);
      expect(
        t.getSemantics(shareEntry).label,
        contains(l.reelViewerOpenPostToShare),
      );
      semantics.dispose();
      final held = action(t);
      held();
      held(); // the current entry allows only one navigation in flight
      await t.pumpAndSettle();
      expect(find.text('route:/p/$firstPost'), findsOneWidget);
      expect(h.backend.calls('GET', '/api/v1/shortvideos/$first'), isEmpty);
      expect(
        h.backend.calls('GET', '/api/v1/posts/$firstPost'),
        isEmpty,
        reason:
            'the stub destination records only the navigation, with no reel preflight',
      );
      expect(
        h.backend.calls('POST', '/api/v1/posts/$firstPost/share'),
        isEmpty,
      );
      expect(
        h.backend.calls('POST', '/api/v1/shortvideos/$first/watch'),
        isEmpty,
      );
      expect(
        h.services.analytics.queued.where(
          (event) => event['name'] == 'share_created',
        ),
        isEmpty,
      );
      final router = GoRouter.of(t.element(find.text('route:/p/$firstPost')));
      router.pop();
      await t.pumpAndSettle();
      expect(find.text('first reel'), findsOneWidget);
      expect(shareEntry, findsOneWidget);
      expect(
        router.canPop(),
        isFalse,
        reason: 'no duplicate route from the held callback',
      );
      // Existing controls remain on the reel, not replaced by a share sheet.
      expect(find.byIcon(Icons.favorite_border), findsOneWidget);
      expect(find.byIcon(Icons.bookmark_border), findsOneWidget);
      expect(find.byIcon(Icons.mode_comment_outlined), findsOneWidget);
    },
  );

  testWidgets(
    'real registered post detail opens its existing share dialog and honors reshare disabled',
    (t) async {
      final h = TestHarness();
      h.backend
        ..on('GET', feed, (_) => page([reel(first, firstPost, 'first reel')]))
        ..on(
          'GET',
          '/api/v1/posts/$firstPost',
          (_) => {
            'id': firstPost,
            'authorId': author,
            'body': 'Companion post',
            'kind': 'POST',
            'state': 'PUBLISHED',
            'audience': 'PUBLIC',
            'canReply': true,
            'isOwn': false,
            'allowReshare': false,
          },
        )
        ..on('GET', '/api/v1/posts/$firstPost/comments', (_) => <Object>[]);
      await h.boot();
      final router = buildRouter(h.services);
      addTearDown(router.dispose);
      router.go('/reels');
      await t.pumpWidget(
        NexoraScope(
          services: h.services,
          child: MaterialApp.router(
            theme: nexoraLightTheme,
            locale: const Locale('en'),
            localizationsDelegates: L10n.localizationsDelegates,
            supportedLocales: L10n.supportedLocales,
            routerConfig: router,
          ),
        ),
      );
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(shareEntry);
      await t.pumpAndSettle();
      expect(find.byType(PostDetailScreen), findsOneWidget);
      expect(find.text('Companion post'), findsOneWidget);
      expect(h.backend.calls('GET', '/api/v1/posts/$firstPost'), hasLength(1));
      final semantics = t.ensureSemantics();
      await t.pump();
      final existingShare = find.byWidgetPredicate(
        (w) => w is ActionButton && w.semanticLabel == l.actionShare,
      );
      expect(existingShare, findsOneWidget);
      expect(t.getSemantics(existingShare).label, contains(l.actionShare));
      await t.tap(existingShare);
      await t.pumpAndSettle();
      expect(find.text(l.postReshareOff), findsOneWidget);
      expect(find.text(l.postShareVia), findsOneWidget);
      expect(find.text(l.actionCopyLink), findsOneWidget);
      expect(find.text(l.postRepost), findsNothing);
      expect(
        h.backend.calls('POST', '/api/v1/posts/$firstPost/share'),
        isEmpty,
      );
      semantics.dispose();
    },
  );

  testWidgets(
    'stale old reel callback cannot navigate when another reel becomes active',
    (t) async {
      final h = await open(t, [
        reel(first, firstPost, 'first reel'),
        reel(second, secondPost, 'second reel'),
      ]);
      final stale = action(t);
      await t.drag(find.byType(PageView), const Offset(0, -500));
      await t.pumpAndSettle();
      expect(find.text('second reel'), findsOneWidget);
      expect(shareEntry, findsOneWidget);
      stale();
      await t.pumpAndSettle();
      expect(find.text('route:/p/$firstPost'), findsNothing);
      await t.tap(shareEntry);
      await t.pumpAndSettle();
      expect(find.text('route:/p/$secondPost'), findsOneWidget);
      expect(
        h.backend.calls('POST', '/api/v1/posts/$firstPost/share'),
        isEmpty,
      );
      expect(
        h.backend.calls('POST', '/api/v1/posts/$secondPost/share'),
        isEmpty,
      );
    },
  );

  testWidgets(
    'retired credential and viewer callbacks cannot navigate old companion',
    (t) async {
      final h = await open(t, [reel(first, firstPost, 'first reel')]);
      final stale = action(t);
      h.backend.on(
        'GET',
        feed,
        (_) => page([reel(second, secondPost, 'replacement reel')]),
      );
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-owner'},
      );
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'replacement-access',
          refreshToken: 'replacement-refresh',
        ),
      );
      await h.services.session.refreshProfile();
      await t.pumpAndSettle();
      stale();
      await t.pumpAndSettle();
      expect(find.text('route:/p/$firstPost'), findsNothing);
      expect(find.text('replacement reel'), findsOneWidget);
      await t.tap(shareEntry);
      await t.pumpAndSettle();
      expect(find.text('route:/p/$secondPost'), findsOneWidget);
    },
  );

  testWidgets('invalid companion identifier is not offered as a post route', (
    t,
  ) async {
    final h = await open(t, [
      reel(first, 'not-a-post-id', 'visible but malformed target'),
    ]);
    expect(shareEntry, findsNothing);
    expect(h.backend.calls('GET', '/api/v1/posts/not-a-post-id'), isEmpty);
    expect(find.byIcon(Icons.bookmark_border), findsOneWidget);
  });

  testWidgets(
    'small RTL viewport preserves reachable existing overlay and exact route',
    (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(320, 480);
      addTearDown(t.view.resetDevicePixelRatio);
      addTearDown(t.view.resetPhysicalSize);
      await open(t, [
        reel(first, firstPost, 'short caption'),
      ], locale: const Locale('ar'));
      expect(shareEntry, findsOneWidget);
      await t.tap(shareEntry);
      await t.pumpAndSettle();
      expect(find.text('route:/p/$firstPost'), findsOneWidget);
      expect(t.takeException(), isNull);
    },
  );
}
