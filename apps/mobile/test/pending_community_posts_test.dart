import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/communities/communities_screen.dart';
import 'package:nexora_mobile/src/features/communities/pending_community_posts_screen.dart';

import 'support/harness.dart';

const _queue = '/api/v1/posts/mine/pending';
const _owner = '11111111-1111-4111-8111-111111111111';
const _other = '22222222-2222-4222-8222-222222222222';
const _community = '33333333-3333-4333-8333-333333333333';
const _first = '44444444-4444-4444-8444-444444444444';
const _second = '55555555-5555-4555-8555-555555555555';

void _profile(TestHarness harness, String owner) => harness.backend.on(
  'GET',
  '/api/v1/users/me',
  (_) => {...viewerProfile, 'userId': owner},
);

Map<String, dynamic> _pending({
  String id = _first,
  String owner = _owner,
  String? body = 'First owned pending text',
  bool unavailable = false,
}) => {
  'id': id,
  'authorId': owner,
  'isOwn': true,
  'communityId': _community,
  'state': 'PENDING_APPROVAL',
  'pendingApproval': true,
  'pendingReviewUnavailable': unavailable,
  'createdAt': '2026-01-01T12:13:14Z',
  'body': body,
  'media': [
    {'url': 'hidden-attachment-marker'},
  ],
  'authorHandle': 'hidden-author-marker',
  'moderationDetails': 'hidden-moderation-marker',
};

void _assertSingleRead(TestHarness harness, int count) {
  final reads = harness.backend.calls('GET', _queue);
  expect(reads, hasLength(count));
  for (final request in reads) {
    expect(request.url.queryParameters, {'limit': '25'});
    expect(request.followRedirects, isFalse);
  }
  expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  expect(harness.backend.calls('POST', '/api/v1/posts'), isEmpty);
  expect(harness.backend.calls('DELETE', '/api/v1/posts/*'), isEmpty);
  expect(harness.backend.calls('GET', '/api/v1/posts/$_first'), isEmpty);
}

void main() {
  testWidgets(
    'Communities offers the explicit pending queue without an eager read',
    (tester) async {
      final harness = TestHarness();
      _profile(harness, _owner);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const CommunitiesScreen());
      await tester.pumpAndSettle();
      _assertSingleRead(harness, 0);
      await tester.tap(find.text(l10n.communityOwnPendingTitle));
      await tester.pumpAndSettle();
      expect(find.text('route:/communities/pending'), findsOneWidget);
      _assertSingleRead(
        harness,
        0,
      ); // The harness shows the requested route, not the real destination.
    },
  );

  testWidgets(
    'author rows stay read-only and disappeared rows are not given a decision',
    (tester) async {
      final harness = TestHarness();
      _profile(harness, _owner);
      var count = 0;
      harness.backend.on(
        'GET',
        _queue,
        (_) => count++ == 0
            ? [_pending(), _pending(id: _second, body: null, unavailable: true)]
            : <Object?>[],
      );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const PendingCommunityPostsScreen());
      await tester.pumpAndSettle();
      _assertSingleRead(harness, 1);
      expect(find.text('First owned pending text'), findsOneWidget);
      expect(find.text(l10n.communityOwnPendingAwaiting), findsOneWidget);
      expect(find.text(l10n.communityOwnPendingNoReviewer), findsOneWidget);
      expect(find.text(l10n.communityOwnPendingNoText), findsOneWidget);
      expect(find.text(_first), findsNothing);
      expect(find.text(_community), findsNothing);
      expect(find.text('hidden-author-marker'), findsNothing);
      expect(find.text('hidden-attachment-marker'), findsNothing);
      expect(find.text('hidden-moderation-marker'), findsNothing);
      await tester.tap(find.text(l10n.communityOwnPendingRefresh));
      await tester.pumpAndSettle();
      _assertSingleRead(harness, 2);
      expect(find.text(l10n.communityOwnPendingEmpty), findsOneWidget);
      expect(find.text('First owned pending text'), findsNothing);
      expect(find.text(l10n.communityOwnPendingAwaiting), findsNothing);
    },
  );

  for (final (name, response) in [
    (
      'owner mismatch',
      [
        _pending(),
        _pending(id: _second, owner: _other, body: 'wrong-owner-text'),
      ],
    ),
    ('unknown scope', [_pending()..remove('isOwn')]),
    ('published state', [_pending()..['state'] = 'PUBLISHED']),
    ('partial wire row', [_pending()..remove('createdAt')]),
    ('duplicates', [_pending(), _pending()]),
    (
      'oversized first slice',
      List.generate(
        26,
        (i) => _pending(
          id: '77777777-7777-4777-8777-${i.toString().padLeft(12, '0')}',
        ),
      ),
    ),
    (
      'wrapped or truncated',
      {
        'items': [_pending()],
        'nextCursor': 'untrusted',
      },
    ),
    ('other 2xx', FakeBackend.json([], 206)),
    ('malformed JSON', http.Response('wrong-wire-format', 200)),
    ('401', FakeBackend.json(null, 401)),
    ('503', FakeBackend.json(null, 503)),
    (
      'redirect',
      http.Response('', 307, headers: {'location': '/api/v1/posts/mine'}),
    ),
  ]) {
    testWidgets('withholds incomplete or wrong-scope results: $name', (
      tester,
    ) async {
      final harness = TestHarness();
      _profile(harness, _owner);
      harness.backend.on('GET', _queue, (_) => response);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const PendingCommunityPostsScreen());
      await tester.pumpAndSettle();
      _assertSingleRead(harness, 1);
      expect(find.text(l10n.communityOwnPendingUnavailable), findsOneWidget);
      expect(find.text(l10n.communityOwnPendingEmpty), findsNothing);
      expect(find.text('First owned pending text'), findsNothing);
      expect(find.text('wrong-owner-text'), findsNothing);
    });
  }

  for (final nextOwner in [_owner, _other]) {
    testWidgets(
      'does not adopt an old response after credentials change: $nextOwner',
      (tester) async {
        final harness = TestHarness();
        final held = Completer<Object?>();
        _profile(harness, _owner);
        var count = 0;
        harness.backend.on(
          'GET',
          _queue,
          (_) => count++ == 0
              ? held.future
              : [_pending(owner: nextOwner, body: 'New verified scope text')],
        );
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const PendingCommunityPostsScreen());
        await tester.pump();
        _assertSingleRead(harness, 1);
        _profile(harness, nextOwner);
        await harness.services.session.adoptSession(
          const TokenPair(
            accessToken: 'new-fixture-access',
            refreshToken: 'new-fixture-refresh',
          ),
        );
        held.complete([_pending()]);
        await tester.pumpAndSettle();
        _assertSingleRead(harness, 1);
        expect(find.text('First owned pending text'), findsNothing);
        expect(find.text(l10n.communityOwnPendingUnavailable), findsOneWidget);
        await tester.tap(find.text(l10n.communityOwnPendingRefresh));
        await tester.pumpAndSettle();
        _assertSingleRead(harness, 2);
        expect(find.text('New verified scope text'), findsOneWidget);
        expect(find.text('First owned pending text'), findsNothing);
      },
    );
  }

  testWidgets('sign-out withholds already visible owner content', (
    tester,
  ) async {
    final harness = TestHarness();
    _profile(harness, _owner);
    harness.backend.on('GET', _queue, (_) => [_pending()]);
    await harness.boot();
    await pumpScreen(tester, harness, const PendingCommunityPostsScreen());
    await tester.pumpAndSettle();
    expect(find.text('First owned pending text'), findsOneWidget);
    await harness.services.session.signOut();
    await tester.pumpAndSettle();
    expect(find.text('First owned pending text'), findsNothing);
    _assertSingleRead(harness, 1);
  });

  testWidgets('an unsigned session does not request the author queue', (
    tester,
  ) async {
    final harness = TestHarness(signedIn: false);
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const PendingCommunityPostsScreen());
    await tester.pumpAndSettle();
    _assertSingleRead(harness, 0);
    expect(find.text(l10n.communityOwnPendingUnavailable), findsOneWidget);
    final refresh = find.ancestor(
      of: find.text(l10n.communityOwnPendingRefresh),
      matching: find.byWidgetPredicate((widget) => widget is TextButton),
    );
    expect(tester.widget<TextButton>(refresh).onPressed, isNull);
  });
}
