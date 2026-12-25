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
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 400));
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
  testWidgets('old scheduled list and pending publish confirmation immediately retire', (tester) async {
    final h = _fixture();
    await h.boot();
    final words = await english();
    await pumpScreen(tester, h, const ScheduledPostsScreen());
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.scheduledPublishNow));
    await tester.pump();
    await tester.pump(const Duration(milliseconds:400));
    await h.services.api.setTokens(const TokenPair(accessToken:'new-scheduled-owner',refreshToken:'new-scheduled-refresh'));
    await tester.pumpAndSettle();
    expect(find.text(_message), findsNothing);
    expect(find.text(words.scheduledPublishNow), findsNothing);
    expect(find.text(words.deleteAccountScreenSessionChanged), findsWidgets);
    expect(h.backend.calls('POST','$_path/publish-now'),isEmpty);
    expect(h.backend.calls('PATCH','$_path/schedule'),isEmpty);
    expect(h.backend.calls('DELETE','$_path/schedule'),isEmpty);
  });

  testWidgets('wrong publish receipt is read only, exact 200 publishes once', (tester) async {
    final h = _fixture();
    h.backend.on('POST','$_path/publish-now', (_) => FakeBackend.json({
      ..._known,'state':'PUBLISHED','scheduledFor':null,'authorId':'other',
    },200));
    await h.boot();
    final words = await english();
    await pumpScreen(tester,h,const ScheduledPostsScreen());
    await tester.pumpAndSettle();
    Future<void> publish() async {
      await tester.tap(find.text(words.scheduledPublishNow));
      await tester.pump();
      await tester.pump(const Duration(milliseconds:400));
      await tester.tap(find.descendant(of:find.byType(AlertDialog),matching:find.text(words.scheduledPublishNow)));
      await tester.pumpAndSettle();
    }
    await publish();
    expect(find.text(words.scheduledPublished), findsNothing);
    expect(find.text(words.scheduledCheckStatus), findsOneWidget);
    expect(find.text(_message), findsOneWidget);
    expect(h.backend.calls('POST','$_path/publish-now'),hasLength(1));
    h.backend.on('GET',_path,(_) => _known);
    await tester.tap(find.text(words.scheduledCheckStatus));
    await tester.pumpAndSettle();
    expect(find.text(words.scheduledReadStillScheduled), findsOneWidget);
    h.backend.on('POST','$_path/publish-now',(_) => {..._known,'state':'PUBLISHED','scheduledFor':null});
    await publish();
    expect(h.backend.calls('POST','$_path/publish-now'),hasLength(2));
    expect(find.text(_message), findsNothing);
    // First unconfirmed snackbar may precede the later confirmed snackbar.
    await tester.pump(const Duration(seconds:5));
    await tester.pumpAndSettle();
    expect(find.text(words.scheduledPublished), findsOneWidget);
  });

  test('reschedule exact 200 must match owner, state, and requested time', () async {
    final h = TestHarness();
    await h.boot();
    addTearDown(h.services.dispose);
    final time = DateTime.utc(2027,1,1,1);
    h.backend.on('PATCH','$_path/schedule',(_) => {..._known,'scheduledFor':'2027-01-01T02:00:00Z'});
    await expectLater(h.services.posts.reschedule(_id,time,owner:'u-me'),throwsA(anything));
    h.backend.on('PATCH','$_path/schedule',(_) => {..._known,'scheduledFor':time.toIso8601String()});
    final post = await h.services.posts.reschedule(_id,time,owner:'u-me');
    expect(post.scheduledFor,time);
    expect(h.backend.calls('PATCH','$_path/schedule').every((r)=>!r.followRedirects),isTrue);
  });

}
