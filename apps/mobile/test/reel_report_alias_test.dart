import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/reels/reels_screen.dart';

import 'support/harness.dart';

const item = '11111111-1111-4111-8111-111111111111';
const companion = '22222222-2222-4222-8222-222222222222';
const author = '33333333-3333-4333-8333-333333333333';
const feed = '/api/v1/shortvideos/feed';
const detail = '/api/v1/shortvideos/$item';
const reports = '/api/v1/reports';
const reasons = '$reports/reasons';
Map<String, Object?> reel({
  String owner = author,
  String post = companion,
  String video = item,
}) => {
  'id': video,
  'postId': post,
  'authorId': owner,
  'authorDisplayName': 'Synthetic creator',
  'caption': 'Synthetic visible reel',
  'durationMs': 1000,
};
const receipt = {
  'reportId': '44444444-4444-4444-8444-444444444444',
  'caseId': '55555555-5555-4555-8555-555555555555',
  'severity': 4,
  'escalated': false,
  'contentLimited': false,
};
TestHarness fixture({Map<String, Object?>? video}) {
  final h = TestHarness();
  h.backend
    ..on('GET', feed, (_) => {'items':[video ?? reel()],'nextCursor':null,'totalCount':null})
    ..on('GET', detail, (_) => reel())
    ..on(
      'GET',
      reasons,
      (_) => [
        {'reason': 'SPAM', 'isCatchAll': false},
      ],
    );
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await h.boot();
  await pumpScreen(t, h, const ReelsScreen());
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
    'fresh visible non-own reel submits only exact SHORT_VIDEO alias and canonical event',
    (t) async {
      final h = fixture();
      h.backend.on(
        'GET',
        '/api/v1/privacy/settings',
        (_) => {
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
        },
      );
      await open(t, h);
      await h.services.analytics.refreshConsent();
      h.backend.on('POST', reports, (request) {
        expect(jsonDecode(request.body), {
          'targetType': 'SHORT_VIDEO',
          'targetId': item,
          'reason': 'SPAM',
          'sourceSurface': 'REELS',
        });
        return FakeBackend.json(receipt, 201);
      });
      await t.tap(find.byIcon(Icons.more_vert));
      await t.pumpAndSettle();
      expect(h.backend.calls('GET', detail), hasLength(1));
      await t.tap(find.text('Spam'));
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.reportSheetSubmit));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', reports), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
      expect(find.text(l.reportSubmitted), findsOneWidget);
      final events = h.services.analytics.queued
          .where((e) => e['name'] == 'report_submitted')
          .toList();
      expect(events, hasLength(1));
      expect((events.single['properties'] as Map)['targetType'], 'POST');
    },
  );
  testWidgets(
    'unknown author or invalid companion never offers report control',
    (t) async {
      final h = fixture(video: reel(owner: ''));
      await open(t, h);
      expect(find.byIcon(Icons.more_vert), findsNothing);
      expect(h.backend.calls('GET', detail), isEmpty);
      expect(h.backend.calls('POST', reports), isEmpty);
    },
  );
  testWidgets('own reel menu opens editing only, never report alias', (
    t,
  ) async {
    final h = fixture(video: reel(owner: 'u-me'));
    await open(t, h);
    await t.tap(find.byIcon(Icons.more_vert));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('reel-edit-caption')), findsOneWidget);
    expect(h.backend.calls('GET', detail), isEmpty);
    expect(h.backend.calls('GET', reasons), isEmpty);
    expect(h.backend.calls('POST', reports), isEmpty);
  });
  testWidgets(
    'mismatched fresh companion identity prevents report or fallback',
    (t) async {
      final h = fixture();
      h.backend.on('GET', detail, (_) => reel(post: 'wrong'));
      await open(t, h);
      await t.tap(find.byIcon(Icons.more_vert));
      await t.pumpAndSettle();
      expect(find.text((await english()).postUnavailableTitle), findsOneWidget);
      expect(h.backend.calls('GET', reasons), isEmpty);
      expect(h.backend.calls('POST', reports), isEmpty);
    },
  );
  testWidgets('late preflight after owner replacement never opens report', (
    t,
  ) async {
    final h = fixture();
    final held = Completer<Object?>();
    h.backend.on('GET', detail, (_) => held.future);
    await open(t, h);
    await t.tap(find.byIcon(Icons.more_vert));
    await t.pumpAndSettle();
    expect(h.backend.calls('GET', detail), hasLength(1));
    await replace(h);
    held.complete(reel());
    await t.pumpAndSettle();
    expect(h.backend.calls('GET', reasons), isEmpty);
    expect(h.backend.calls('POST', reports), isEmpty);
  });
  testWidgets(
    'ambiguous alias acknowledgement cannot offer report replay or fallback',
    (t) async {
      final h = fixture();
      h.backend.on('POST', reports, (_) => FakeBackend.json(receipt, 200));
      await open(t, h);
      await t.tap(find.byIcon(Icons.more_vert));
      await t.pumpAndSettle();
      await t.tap(find.text('Spam'));
      await t.pumpAndSettle();
      final l = await english();
      await t.tap(find.text(l.reportSheetSubmit));
      await t.pumpAndSettle();
      expect(find.text(l.reportSubmitted), findsNothing);
      expect(find.text(l.reportSheetSubmit), findsNothing);
      expect(h.backend.calls('POST', reports), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
    },
  );
}
