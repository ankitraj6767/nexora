import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

const id = '11111111-1111-4111-8111-111111111111';
const postRoute = '/api/v1/posts/$id';
const route = '$postRoute/bookmark';
const collections = '/api/v1/bookmarks/collections';
Map<String, Object?> receipt({
  String post = id,
  String? collection,
  bool created = false,
}) => {
  'postId': post,
  'collection': ?collection,
  'savedAt': '2026-12-27T00:00:00Z',
  'created': created,
};
Map<String, Object?> row({bool saved = false}) => {
  'id': id,
  'authorId': 'other',
  'body': 'Synthetic visible post',
  'audience': 'PUBLIC',
  'viewerBookmarked': saved,
};
Future<Post> open(WidgetTester t, TestHarness h, {bool saved = false}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = const Size(414, 896);
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  await h.boot();
  final post = Post.fromJson(row(saved: saved));
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: SingleChildScrollView(child: PostCard(post: post)),
    ),
  );
  await t.pumpAndSettle();
  return post;
}

Future<void> picker(WidgetTester t) async {
  final l = await english();
  await t.tap(find.byTooltip(l.postMoreOptions));
  await t.pumpAndSettle();
  await t.tap(find.text(l.savedSaveToCollection));
  await t.pumpAndSettle();
}

Future<void> replace(TestHarness h) async {
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-owner'},
  );
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  testWidgets(
    'ordinary save always requests preserveExisting, adopts exact current named receipt only',
    (t) async {
      final h = TestHarness();
      final p = await open(t, h);
      final held = Completer<Object?>();
      h.backend.on('PUT', route, (r) {
        expect(jsonDecode(r.body), {'preserveExisting': true});
        return held.future;
      });
      await t.tap(find.byIcon(Icons.bookmark_border));
      await t.pumpAndSettle();
      expect(h.backend.calls('PUT', route), hasLength(1));
      expect(p.viewerBookmarked, isFalse);
      held.complete(receipt(collection: 'Existing private folder'));
      await t.pumpAndSettle();
      expect(p.viewerBookmarked, isTrue);
      expect(find.text((await english()).postSaved), findsOneWidget);
    },
  );
  testWidgets(
    'actual explicit collection choice and default move carry no preserve flag',
    (t) async {
      final h = TestHarness();
      final p = await open(t, h);
      h.backend.on(
        'GET',
        collections,
        (_) => [
          {'name': 'Research', 'isDefault': false, 'count': 2},
        ],
      );
      h.backend.on('PUT', route, (r) {
        final b = jsonDecode(r.body) as Map;
        expect(b.containsKey('preserveExisting'), isFalse);
        return receipt(collection: b['collection'] as String?);
      });
      await picker(t);
      await t.tap(find.text('Research'));
      await t.pumpAndSettle();
      expect(p.viewerBookmarked, isTrue);
      expect(jsonDecode(h.backend.calls('PUT', route).single.body), {
        'collection': 'Research',
      });
      await t.pump(const Duration(seconds: 5));
      await t.pumpAndSettle();
      await picker(t);
      await t.tap(find.text((await english()).savedDefaultCollection));
      await t.pumpAndSettle();
      expect(h.backend.calls('PUT', route), hasLength(2));
      expect(jsonDecode(h.backend.calls('PUT', route).last.body), {
        'collection': null,
      });
    },
  );
  testWidgets(
    'wrong collection receipt does not claim move, and no fallback save',
    (t) async {
      final h = TestHarness();
      final p = await open(t, h);
      h.backend.on(
        'GET',
        collections,
        (_) => [
          {'name': 'Research', 'count': 1, 'isDefault': false},
        ],
      );
      h.backend.on('PUT', route, (_) => receipt(collection: 'Wrong'));
      await picker(t);
      await t.tap(find.text('Research'));
      await t.pumpAndSettle();
      final l = await english();
      expect(p.viewerBookmarked, isFalse);
      expect(find.text(l.postBookmarkUnconfirmed), findsOneWidget);
      expect(find.text(l.savedMovedTo('Research')), findsNothing);
      expect(h.backend.calls('PUT', route), hasLength(1));
      expect(
        h.backend.calls('GET', postRoute),
        isEmpty,
        reason: 'boolean cannot confirm collection',
      );
    },
  );
  testWidgets('ambiguous ordinary 200 uses exact current read without retry', (
    t,
  ) async {
    final h = TestHarness();
    final p = await open(t, h);
    h.backend
      ..on('PUT', route, (_) => receipt(post: 'wrong-target'))
      ..on('GET', postRoute, (_) => row(saved: true));
    await t.tap(find.byIcon(Icons.bookmark_border));
    await t.pumpAndSettle();
    expect(p.viewerBookmarked, isTrue);
    expect(h.backend.calls('PUT', route), hasLength(1));
    expect(h.backend.calls('GET', postRoute), hasLength(1));
  });
  testWidgets('unsave exact empty 204 only, malformed 204 not false success', (
    t,
  ) async {
    final h = TestHarness();
    final p = await open(t, h, saved: true);
    h.backend
      ..on('DELETE', route, (_) => http.Response('null', 204))
      ..on('GET', postRoute, (_) => row(saved: true));
    await t.tap(find.byIcon(Icons.bookmark));
    await t.pumpAndSettle();
    expect(p.viewerBookmarked, isTrue);
    expect(
      find.text((await english()).postBookmarkUnconfirmed),
      findsOneWidget,
    );
    expect(h.backend.calls('DELETE', route), hasLength(1));
  });
  testWidgets(
    'late old collection list cannot expose or send old selected name',
    (t) async {
      final h = TestHarness();
      await open(t, h);
      final held = Completer<Object?>();
      h.backend.on('GET', collections, (_) => held.future);
      final l = await english();
      await t.tap(find.byTooltip(l.postMoreOptions));
      await t.pumpAndSettle();
      await t.tap(find.text(l.savedSaveToCollection));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      expect(h.backend.calls('GET', collections), hasLength(1));
      await replace(h);
      held.complete([
        {'name': 'Private prior owner', 'count': 5, 'isDefault': false},
      ]);
      await t.pumpAndSettle();
      expect(find.text('Private prior owner'), findsNothing);
      expect(find.text(l.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(h.backend.calls('PUT', route), isEmpty);
    },
  );
  testWidgets(
    'old visible collection submission control retires before new owner action',
    (t) async {
      final h = TestHarness();
      await open(t, h);
      h.backend.on(
        'GET',
        collections,
        (_) => [
          {'name': 'Prior owner collection', 'count': 1, 'isDefault': false},
        ],
      );
      await picker(t);
      expect(find.text('Prior owner collection'), findsOneWidget);
      await replace(h);
      await t.pumpAndSettle();
      expect(find.text('Prior owner collection'), findsNothing);
      expect(h.backend.calls('PUT', route), isEmpty);
    },
  );
  testWidgets(
    'late old owner exact save result never mutates replacement view',
    (t) async {
      final h = TestHarness();
      final p = await open(t, h);
      final held = Completer<Object?>();
      h.backend.on('PUT', route, (_) => held.future);
      await t.tap(find.byIcon(Icons.bookmark_border));
      await t.pumpAndSettle();
      await replace(h);
      held.complete(receipt());
      await t.pumpAndSettle();
      expect(p.viewerBookmarked, isFalse);
      expect(find.text((await english()).postSaved), findsNothing);
      expect(h.backend.calls('PUT', route), hasLength(1));
    },
  );
}
