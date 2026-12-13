import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/scheduled_posts_screen.dart';

import 'support/harness.dart';

const _id = '11111111-1111-4111-8111-111111111111';
const _path = '/api/v1/posts/$_id';
const _queue = '/api/v1/posts/scheduled';
const _message = 'Synthetic already visible scheduled row';
const _withheldBody = 'Synthetic status body this UI must not display';
const _known = {
  'id': _id,
  'authorId': 'u-me',
  'body': _withheldBody,
  'audience': 'PUBLIC',
  'createdAt': '2026-10-01T01:00:00Z',
  'scheduledFor': '2026-10-01T02:00:00Z',
  'state': 'SCHEDULED',
  'isOwn': true,
  'pendingApproval': false,
};

TestHarness _fixture({int cancelStatus = 404}) {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      _queue,
      (_) => {
        'items': [
          {..._known, 'body': _message},
        ],
        'nextCursor': null,
      },
    )
    ..on(
      'DELETE',
      '$_path/schedule',
      (_) => FakeBackend.json(null, cancelStatus),
    );
  return h;
}

Future<void> _attempt(WidgetTester tester, String delete) async {
  await tester.tap(find.text(delete));
  await tester.pumpAndSettle();
  await tester.tap(
    find.descendant(of: find.byType(AlertDialog), matching: find.text(delete)),
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('a 404 makes only the manual same-post check available', (
    tester,
  ) async {
    final h = _fixture();
    h.backend.on('GET', _path, (request) {
      expect(request.followRedirects, isFalse);
      return {..._known, 'state': 'PUBLISHED', 'scheduledFor': null};
    });
    await h.boot();
    final words = await english();
    await pumpScreen(tester, h, const ScheduledPostsScreen());
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', _path), isEmpty);
    expect(find.text(words.scheduledCheckStatus), findsNothing);
    await _attempt(tester, words.actionDelete);
    expect(h.backend.calls('GET', _path), isEmpty);
    expect(h.backend.calls('GET', _queue), hasLength(1));
    await tester.tap(find.text(words.scheduledCheckStatus));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET', _path), hasLength(1));
    expect(h.backend.calls('GET', _queue), hasLength(1));
    expect(h.backend.calls('DELETE', '$_path/schedule'), hasLength(1));
    expect(h.backend.calls('DELETE', _path), isEmpty);
    expect(find.text(words.scheduledReadPublished), findsOneWidget);
    expect(find.text(_withheldBody), findsNothing);
    expect(find.text(words.postDeleted), findsNothing);
  });

  testWidgets(
    'a late read cannot cross a credential replacement for the same user',
    (tester) async {
      final h = _fixture(cancelStatus: 503);
      final response = Completer<Object?>();
      h.backend.on('GET', _path, (_) => response.future);
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const ScheduledPostsScreen());
      await tester.pumpAndSettle();
      await _attempt(tester, words.actionDelete);
      expect(find.text(words.scheduledCancelUnconfirmed), findsOneWidget);
      expect(h.backend.calls('GET', _path), isEmpty);
      await tester.tap(find.text(words.scheduledCheckStatus));
      await tester.pump();
      expect(h.backend.calls('GET', _path), hasLength(1));
      await h.services.session.adoptSession(
        const TokenPair(
          accessToken: 'synthetic-replacement-access',
          refreshToken: 'synthetic-replacement-refresh',
        ),
      );
      response.complete(_known);
      await tester.pumpAndSettle();
      expect(find.text(words.scheduledReadStillScheduled), findsNothing);
      expect(find.text(words.scheduledCheckStatus), findsNothing);
      expect(h.backend.calls('GET', _path), hasLength(1));
      expect(h.backend.calls('DELETE', '$_path/schedule'), hasLength(1));
      expect(h.backend.calls('GET', _queue), hasLength(1));
    },
  );

  for (final (tag, body, status) in [
    (
      'wrong identity',
      {..._known, 'id': '22222222-2222-4222-8222-222222222222'},
      200,
    ),
    ('nonowner', {..._known, 'isOwn': false}, 200),
    ('refused session', null, 401),
    ('missing', null, 404),
  ]) {
    testWidgets('$tag is neutral with exactly one read and no refresh', (
      tester,
    ) async {
      final h = _fixture();
      h.backend.on('GET', _path, (_) => FakeBackend.json(body, status));
      await h.boot();
      final words = await english();
      await pumpScreen(tester, h, const ScheduledPostsScreen());
      await tester.pumpAndSettle();
      await _attempt(tester, words.actionDelete);
      await tester.tap(find.text(words.scheduledCheckStatus));
      await tester.pumpAndSettle();
      expect(find.text(words.scheduledReadUnavailable), findsOneWidget);
      expect(find.text(_withheldBody), findsNothing);
      expect(h.backend.calls('GET', _path), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
      expect(h.backend.calls('DELETE', '$_path/schedule'), hasLength(1));
      expect(h.backend.calls('DELETE', _path), isEmpty);
    });
  }
}
