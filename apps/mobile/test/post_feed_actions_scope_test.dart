import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

const postId = '11111111-1111-4111-8111-111111111111';
const peer = '22222222-2222-4222-8222-222222222222';
const block = '/api/v1/graph/blocks/$peer';
const mute = '/api/v1/graph/mutes/$peer';
const hide = '/api/v1/feed/signals/HIDE_POST';
const notInterested = '/api/v1/feed/signals/NOT_INTERESTED';

Future<TestHarness> open(
  WidgetTester t,
  VoidCallback removed, {
  bool page = false,
}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(414, 896);
  addTearDown(t.view.resetDevicePixelRatio);
  addTearDown(t.view.resetPhysicalSize);
  final h = TestHarness();
  await h.boot();
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: SingleChildScrollView(
        child: PostCard(
          post: Post.fromJson({
            'id': postId,
            'body': 'Synthetic post',
            'authorDisplayName': 'Peer',
            'audience': 'PUBLIC',
            if (!page) 'authorId': peer,
            if (page)
              'authorPage': {'pageId': peer, 'name': 'Page', 'slug': 'page'},
          }),
          onRemoved: removed,
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return h;
}

Future<void> overflow(WidgetTester t) async {
  final l = await english();
  await t.tap(find.byTooltip(l.postMoreOptions));
  await t.pumpAndSettle();
}

Future<void> choose(WidgetTester t, String label) async {
  await overflow(t);
  final row = find.text(label);
  await t.ensureVisible(row);
  await t.tap(row);
  await t.pumpAndSettle();
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'new-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  for (final which in ['hide', 'notInterested', 'mute', 'block']) {
    testWidgets('exact 204 $which removes only confirmed selected card', (
      t,
    ) async {
      var removal = 0;
      final h = await open(t, () => removal++);
      final l = await english();
      final (route, label) = switch (which) {
        'hide' => (hide, l.postMenuHide),
        'notInterested' => (notInterested, l.postMenuNotInterested),
        'mute' => (mute, l.postMenuMute('Peer')),
        _ => (block, l.postMenuBlock('Peer')),
      };
      h.backend.on('POST', route, (_) => http.Response('', 204));
      await choose(t, label);
      if (which == 'block') {
        expect(h.backend.calls('POST', route), isEmpty);
        await t.tap(find.text(l.actionBlock));
        await t.pumpAndSettle();
      }
      expect(removal, 1);
      final sent = h.backend.calls('POST', route).single;
      if (which == 'hide' || which == 'notInterested') {
        expect(jsonDecode(sent.body), {'postId': postId});
      }
    });
  }
  for (final malformed in [200, 204]) {
    testWidgets(
      'malformed $malformed leaves card and disallows blind feedback retry',
      (t) async {
        var removal = 0;
        final h = await open(t, () => removal++);
        final l = await english();
        h.backend.on(
          'POST',
          notInterested,
          (_) => http.Response('{}', malformed),
        );
        await choose(t, l.postMenuNotInterested);
        expect(removal, 0);
        expect(find.text(l.postFeedActionUnconfirmed), findsOneWidget);
        await overflow(t);
        expect(
          t
              .widget<ListTile>(
                find.widgetWithText(ListTile, l.postMenuNotInterested),
              )
              .enabled,
          isFalse,
        );
        expect(h.backend.calls('POST', notInterested), hasLength(1));
      },
    );
  }
  testWidgets('old block confirmation cannot dispatch for new owner', (
    t,
  ) async {
    var removal = 0;
    final h = await open(t, () => removal++);
    final l = await english();
    h.backend.on('POST', block, (_) => http.Response('', 204));
    await choose(t, l.postMenuBlock('Peer'));
    await replace(h);
    await t.tap(find.text(l.actionBlock));
    await t.pumpAndSettle();
    expect(h.backend.calls('POST', block), isEmpty);
    expect(removal, 0);
  });
  testWidgets('late old owner hide receipt never removes replacement card', (
    t,
  ) async {
    var removal = 0;
    final h = await open(t, () => removal++);
    final l = await english();
    final held = Completer<Object?>();
    h.backend.on('POST', hide, (_) => held.future);
    await choose(t, l.postMenuHide);
    expect(h.backend.calls('POST', hide), hasLength(1));
    await replace(h);
    held.complete(http.Response('', 204));
    await t.pumpAndSettle();
    expect(removal, 0);
    expect(find.text(l.postFeedActionUnconfirmed), findsNothing);
  });
  testWidgets('page post never exposes blank user block/mute target', (
    t,
  ) async {
    final h = await open(t, () {}, page: true);
    final l = await english();
    await overflow(t);
    expect(find.byIcon(Icons.block), findsNothing);
    expect(find.byIcon(Icons.volume_off_outlined), findsNothing);
    expect(find.text(l.postMenuHide), findsOneWidget);
    expect(h.backend.calls('POST', block), isEmpty);
  });
}
