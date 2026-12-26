import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';

import 'support/harness.dart';

const target = 'synthetic-post';
const path = '/api/v1/reactions/POST/$target';
const privacy = '/api/v1/privacy/settings';
Map<String, Object?> tally(String? own, {int total = 0}) => {
  'total': total,
  'breakdown': total == 0 ? <String, int>{} : {own ?? 'LIKE': total},
  'ownReaction': ?own,
};
final consent = {
  'settings': [
    {
      'key': 'privacy.data.analytics_telemetry',
      'kind': 'BOOLEAN',
      'value': 'true',
      'defaultValue': 'true',
      'explicit': true,
    },
  ],
  'minor': false,
};
TestHarness fixture({Map<String, String>? storage}) {
  final h = TestHarness(storage: storage);
  h.backend.on('GET', privacy, (_) => consent);
  return h;
}

Future<Post> open(WidgetTester t, TestHarness h) async {
  await h.boot();
  await h.services.analytics.refreshConsent();
  final post = Post.fromJson({
    'id': target,
    'authorId': 'other',
    'body': 'Synthetic post',
    'audience': 'PUBLIC',
  });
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
  await h.services.analytics.refreshConsent();
}

List<Map<String, Object?>> events(TestHarness h) => h.services.analytics.queued
    .where((e) => e['name'] == 'reaction_added')
    .toList();
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('exact current 200 adopts real count and one analytics event', (
    t,
  ) async {
    final h = fixture();
    final post = await open(t, h);
    h.backend.on('PUT', path, (_) => tally('LIKE', total: 7));
    await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
    await t.pumpAndSettle();
    expect(post.viewerReaction, 'LIKE');
    expect(post.reactionCount, 7);
    expect(h.services.outbox.reviewedReactionFor('POST', target), isNull);
    expect(events(h), hasLength(1));
  });
  testWidgets(
    'wrong owner state readback is review-only until exact current state matches',
    (t) async {
      final h = fixture();
      final post = await open(t, h);
      h.backend.on('PUT', path, (_) => tally('LOVE', total: 2));
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      final l = await english();
      expect(post.viewerReaction, isNull);
      expect(post.reactionCount, 0);
      expect(events(h), isEmpty);
      expect(h.services.outbox.reviewedReactionFor('POST', target), isNotNull);
      h.backend.on('GET', path, (_) => tally(null, total: 4));
      await t.tap(find.text(l.postReactionCheck));
      await t.pumpAndSettle();
      expect(post.reactionCount, 4);
      expect(h.services.outbox.reviewedReactionFor('POST', target), isNotNull);
      h.backend.on('GET', path, (_) => tally('LIKE', total: 8));
      await t.tap(find.text(l.postReactionCheck));
      await t.pumpAndSettle();
      expect(post.viewerReaction, 'LIKE');
      expect(post.reactionCount, 8);
      expect(h.services.outbox.reviewedReactionFor('POST', target), isNull);
      expect(h.backend.calls('PUT', path), hasLength(1));
      expect(events(h), isEmpty);
    },
  );
  testWidgets('old owner late result cannot reattribute event or queue', (
    t,
  ) async {
    final h = fixture();
    final post = await open(t, h);
    final held = Completer<Object?>();
    h.backend.on('PUT', path, (_) => held.future);
    await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
    await t.pumpAndSettle();
    expect(h.backend.calls('PUT', path), hasLength(1));
    await replace(h);
    held.complete(tally('LIKE', total: 7));
    await t.pumpAndSettle();
    expect(post.reactionCount, isNot(7));
    expect(events(h), isEmpty);
    expect(h.services.outbox.reviewedReactionFor('POST', target), isNull);
    expect(h.services.outbox.pendingReactionFor('POST', target), isNull);
  });
  test(
    'legacy unbound and previous owner reaction never dispatch for replacement',
    () async {
      final h = fixture();
      await h.boot();
      final queue = h.services.outbox;
      await h.services.store.writeQueue([
        {
          'kind': 'reaction',
          'key': 'legacy',
          'body': '',
          'targetType': 'POST',
          'targetId': target,
          'reactionType': 'LOVE',
          'attempts': 0,
        },
      ]);
      await queue.load();
      expect(queue.pendingReactionFor('POST', target), isNull);
      await queue.enqueueReaction(
        targetType: 'POST',
        targetId: target,
        reactionType: 'LIKE',
      );
      await replace(h);
      h.backend.on('PUT', path, (_) => tally('LOVE', total: 1));
      expect(queue.pendingReactionFor('POST', target), isNull);
      await queue.drain();
      expect(h.backend.calls('PUT', path), isEmpty);
      await queue.enqueueReaction(
        targetType: 'POST',
        targetId: target,
        reactionType: 'LOVE',
      );
      await queue.drain();
      expect(h.backend.calls('PUT', path), hasLength(1));
    },
  );
  test(
    'attempted offline desired-state stays review after ambiguous transport and restart; GET reconciles',
    () async {
      final h = fixture();
      await h.boot();
      final queue = h.services.outbox;
      await queue.enqueueReaction(
        targetType: 'POST',
        targetId: target,
        reactionType: 'LIKE',
      );
      h.backend.on(
        'PUT',
        path,
        (_) => throw http.ClientException('Synthetic response lost'),
      );
      await queue.drain();
      expect(h.backend.calls('PUT', path), hasLength(1));
      expect(queue.reviewedReactionFor('POST', target), isNotNull);
      await queue.drain();
      final restarted = fixture(storage: h.storage);
      await restarted.boot();
      final recovered = restarted.services.outbox;
      final entry = recovered.reviewedReactionFor('POST', target);
      expect(entry, isNotNull);
      await recovered.drain();
      expect(restarted.backend.calls('PUT', path), isEmpty);
      restarted.backend.on('GET', path, (_) => tally('LIKE', total: 3));
      expect((await recovered.reconcileReaction(entry!))?.total, 3);
      expect(recovered.reviewedReactionFor('POST', target), isNull);
    },
  );
  testWidgets(
    'late reaction type catalogue cannot dispatch after owner replacement',
    (t) async {
      final h = fixture();
      final post = await open(t, h);
      final held = Completer<Object?>();
      h.backend.on('GET', '/api/v1/meta/reaction-types', (_) => held.future);
      await t.tap(find.byIcon(Icons.thumb_up_alt_outlined));
      await t.pumpAndSettle();
      await replace(h);
      held.complete([
        {'key': 'LIKE', 'iconKey': 'LIKE', 'sortOrder': 0},
      ]);
      await t.pumpAndSettle();
      expect(post.viewerReaction, isNull);
      expect(h.backend.calls('PUT', path), isEmpty);
    },
  );
}
