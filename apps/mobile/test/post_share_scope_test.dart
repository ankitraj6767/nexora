import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/system_share.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/services/analytics_service.dart';

import 'support/harness.dart';

const postId = 'synthetic-visible-post';
const privacy = '/api/v1/privacy/settings';
Map<String, Object?> get catalogue => {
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
Future<TestHarness> open(WidgetTester t) async {
  final h = TestHarness();
  h.backend.on('GET', privacy, (_) => catalogue);
  await h.boot();
  await h.services.analytics.refreshConsent();
  expect(h.services.analytics.consent, AnalyticsConsent.granted);
  await pumpScreen(
    t,
    h,
    Scaffold(
      body: SingleChildScrollView(
        child: PostCard(
          post: Post.fromJson({
            'id': postId,
            'authorId': 'other',
            'body': 'Synthetic body',
            'audience': 'PUBLIC',
            'allowReshare': true,
          }),
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return h;
}

List<Map<String, Object?>> shares(TestHarness h) => h.services.analytics.queued
    .where((event) => event['name'] == 'share_created')
    .toList();
Future<void> choose(
  WidgetTester t,
  String action, {
  bool overflow = false,
}) async {
  final l = await english();
  if (overflow) {
    await t.tap(find.byTooltip(l.postMoreOptions));
  } else {
    await t.tap(find.byIcon(Icons.repeat));
  }
  await t.pumpAndSettle();
  await t.tap(find.text(action));
  await t.pump();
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
  expect(h.services.analytics.consent, AnalyticsConsent.granted);
}

void main() {
  for (final outcome in SystemShareOutcome.values) {
    testWidgets('platform outcome $outcome only records confirmed share', (
      t,
    ) async {
      final h = await open(t);
      final before = SystemShare.shareUri;
      final calls = <Uri>[];
      SystemShare.shareUri = (uri, {subject, origin}) async {
        calls.add(uri);
        return outcome;
      };
      addTearDown(() => SystemShare.shareUri = before);
      await choose(t, (await english()).postShareVia);
      await t.pumpAndSettle();
      expect(calls, [postWebUri(postId)]);
      expect(
        shares(h),
        hasLength(outcome == SystemShareOutcome.shared ? 1 : 0),
      );
      if (outcome == SystemShareOutcome.shared) {
        expect(shares(h).single['properties'], {
          'postId': postId,
          'channel': 'external',
        });
      }
    });
  }
  testWidgets(
    'late external completion after owner switch does not record event',
    (t) async {
      final h = await open(t);
      final before = SystemShare.shareUri;
      final held = Completer<SystemShareOutcome>();
      final calls = <Uri>[];
      SystemShare.shareUri = (uri, {subject, origin}) {
        calls.add(uri);
        return held.future;
      };
      addTearDown(() => SystemShare.shareUri = before);
      await choose(t, (await english()).postShareVia, overflow: true);
      await t.pumpAndSettle();
      expect(calls, [postWebUri(postId)]);
      await replace(h);
      held.complete(SystemShareOutcome.shared);
      await t.pumpAndSettle();
      expect(shares(h), isEmpty);
    },
  );
  testWidgets('late clipboard completion has no new-owner success or event', (
    t,
  ) async {
    final h = await open(t);
    final held = Completer<Object?>();
    final data = <String>[];
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        data.add((call.arguments as Map)['text'] as String);
        return held.future;
      }
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
    final l = await english();
    await choose(t, l.actionCopyLink, overflow: true);
    await t.pumpAndSettle();
    expect(data, [postWebUri(postId).toString()]);
    await replace(h);
    held.complete(null);
    await t.pumpAndSettle();
    expect(shares(h), isEmpty);
    expect(find.text(l.postLinkCopied), findsNothing);
  });
  testWidgets(
    'old overflow selection after owner replacement never opens platform',
    (t) async {
      final h = await open(t);
      final before = SystemShare.shareUri;
      var calls = 0;
      SystemShare.shareUri = (uri, {subject, origin}) async {
        calls++;
        return SystemShareOutcome.shared;
      };
      addTearDown(() => SystemShare.shareUri = before);
      final l = await english();
      await t.tap(find.byTooltip(l.postMoreOptions));
      await t.pumpAndSettle();
      await replace(h);
      await t.tap(find.text(l.postShareVia));
      await t.pumpAndSettle();
      expect(calls, 0);
      expect(shares(h), isEmpty);
    },
  );
}
