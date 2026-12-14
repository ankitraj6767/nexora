import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';

import 'support/harness.dart';

const _c = '23456789-1234-1234-1234-000000000001';
const _different = '23456789-1234-1234-1234-000000000002';
const _id = '12345678-1234-1234-1234-000000000001';
const _time = '2026-12-12T09:07:06.123456Z';
const _body = 'Fictional message for timing check';
const _timeKey = Key('message-recorded-utc-time');

Map<String, Object?> _row({
  String conversation = _c,
  Object? sentAt = _time,
  bool blocked = false,
  bool retracted = false,
}) => {
  'id': _id,
  'conversationId': conversation,
  'senderId': 'fixture-sender',
  'senderDisplayName': 'Fictional sender',
  'kind': 'TEXT',
  'body': _body,
  'sentAt': ?sentAt,
  'fromBlockedAccount': blocked,
  'deletedForEveryone': retracted,
  'pendingReview': false,
  'forwarded': false,
};

TestHarness _fixture(
  Map<String, Object?> row, {
  bool directReadOnly = false,
  bool omitReadOnly = false,
}) {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      '/api/v1/conversations/$_c',
      (_) => {
        'id': _c,
        'type': directReadOnly ? 'DIRECT' : 'GROUP',
        if (!omitReadOnly) 'readOnly': directReadOnly,
        'title': 'Fictional timing conversation',
        'participants': [
          {'userId': 'u-me', 'handle': 'fixture_viewer'},
          {'userId': 'fixture-sender', 'handle': 'fixture_sender'},
        ],
      },
    )
    ..on('GET', '/api/v1/conversations/$_c/messages', (_) => [row])
    ..on('POST', '/api/v1/conversations/$_c/read', (_) => <String, Object?>{});
  return h;
}

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool route = false,
}) async {
  if (route) {
    await bootApp(tester, h);
    final shell = tester.element(find.byType(HomeShell));
    GoRouter.of(shell).push('/messages/$_c');
  } else {
    await h.boot();
    await pumpScreen(tester, h, const ConversationScreen(conversationId: _c));
  }
  await tester.pumpAndSettle();
  expect(find.byType(ConversationScreen), findsOneWidget);
}

Future<void> _openMessage(WidgetTester tester) async {
  await tester.longPress(find.text(_body));
  await tester.pumpAndSettle();
  expect(find.byType(BottomSheet), findsOneWidget);
}

void main() {
  testWidgets(
    'already-authorized same message exposes its exact UTC time with no extra activity',
    (tester) async {
      final h = _fixture(_row());
      await _open(tester, h, route: true);
      final before = h.backend.requests.length;
      await _openMessage(tester);
      final time = find.byKey(_timeKey);
      expect(time, findsOneWidget);
      final rendered = tester.widget<Text>(time).data;
      expect(rendered, contains('09:07:06 UTC'));
      expect(rendered, contains('2026'));
      expect(rendered, isNot(contains(_id)));
      final words = await english();
      expect(find.text(words.actionReply), findsOneWidget);
      expect(find.text(words.actionReport), findsOneWidget);
      await tester.tapAt(const Offset(12, 12));
      await tester.pumpAndSettle();
      expect(time, findsNothing);
      expect(h.backend.requests.length, before);
    },
  );

  for (final raw in [
    null,
    'unreadable',
    '2026-02-30T09:07:06Z',
    '2026-12-12T09:07:06.123456789Z',
  ]) {
    testWidgets('unconfirmed server timestamp is never invented: $raw', (
      tester,
    ) async {
      final h = _fixture(_row(sentAt: raw));
      await _open(tester, h);
      final words = await english();
      expect(find.text(words.timeNow), findsNothing);
      await _openMessage(tester);
      expect(find.byKey(_timeKey), findsNothing);
      expect(find.text(words.actionReply), findsOneWidget);
    });
  }

  testWidgets('mismatched conversation never qualifies for the time sheet', (
    tester,
  ) async {
    final h = _fixture(_row(conversation: _different));
    await _open(tester, h);
    await _openMessage(tester);
    expect(find.byKey(_timeKey), findsNothing);
  });

  testWidgets('read-only direct conversation does not add absolute timing', (
    tester,
  ) async {
    final h = _fixture(_row(), directReadOnly: true);
    await _open(tester, h);
    await _openMessage(tester);
    expect(find.byKey(_timeKey), findsNothing);
  });

  testWidgets(
    'missing native conversation visibility flag does not add timing',
    (tester) async {
      final h = _fixture(_row(), omitReadOnly: true);
      await _open(tester, h);
      await _openMessage(tester);
      expect(find.byKey(_timeKey), findsNothing);
    },
  );

  testWidgets('missing native message masking flag does not add timing', (
    tester,
  ) async {
    final h = _fixture(_row()..remove('fromBlockedAccount'));
    await _open(tester, h);
    await _openMessage(tester);
    expect(find.byKey(_timeKey), findsNothing);
  });

  testWidgets('revealing a blocked message still does not disclose its time', (
    tester,
  ) async {
    final h = _fixture(_row(blocked: true));
    await _open(tester, h);
    final words = await english();
    expect(find.text(words.messagesFromBlockedAccount), findsOneWidget);
    expect(find.byKey(_timeKey), findsNothing);
    await tester.tap(find.byKey(const Key('blocked-message-show')));
    await tester.pumpAndSettle();
    await _openMessage(tester);
    expect(find.byKey(_timeKey), findsNothing);
  });

  for (final hiddenProjection in <Map<String, Object?>>[
    {'pendingReview': true},
    {'forwarded': true},
    {'storyId': '23456789-1234-1234-1234-000000000003'},
  ]) {
    testWidgets(
      'read history does not promote excluded scope: ${hiddenProjection.keys.single}',
      (tester) async {
        final h = _fixture(_row()..addAll(hiddenProjection));
        await _open(tester, h);
        await _openMessage(tester);
        expect(find.byKey(_timeKey), findsNothing);
      },
    );
  }

  testWidgets(
    'a retracted message never gains timed metadata or an action sheet',
    (tester) async {
      final h = _fixture(_row(retracted: true));
      await _open(tester, h);
      final words = await english();
      expect(find.text(_body), findsNothing);
      await tester.longPress(find.text(words.messagesRemoved));
      await tester.pumpAndSettle();
      expect(find.byType(BottomSheet), findsNothing);
      expect(find.byKey(_timeKey), findsNothing);
    },
  );

  testWidgets(
    'normal background refresh retires the open sheet without profile refresh',
    (tester) async {
      final h = _fixture(_row());
      await _open(tester, h, route: true);
      final beforeOpen = h.backend.requests.length;
      await _openMessage(tester);
      expect(find.byKey(_timeKey), findsOneWidget);
      expect(h.backend.requests.length, beforeOpen);
      const count = '/api/v1/notifications/unread-count';
      final readsBefore = h.backend.calls('GET', count).length;
      var reads = 0;
      h.backend
        ..on(
          'GET',
          count,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 2},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'rotated-fixture-token',
            'refreshToken': 'rotated-fixture-refresh',
          },
        );
      final oldEpoch = h.services.api.credentialEpoch;
      final result = await h.services.api.get(count);
      await tester.pumpAndSettle();
      expect(result, {'count': 2});
      expect(h.services.api.credentialEpoch, oldEpoch + 1);
      expect(h.services.session.isValidated, isTrue);
      expect(h.services.session.me?.userId, 'u-me');
      expect(find.byKey(_timeKey), findsNothing);
      expect(find.byType(BottomSheet), findsOneWidget);
      expect(h.backend.calls('GET', count).length, readsBefore + 2);
      expect(h.backend.calls('POST', '/api/v1/auth/refresh').length, 1);
      expect(h.backend.requests.length, beforeOpen + 3);
    },
  );

  testWidgets(
    'ordinary sign-out removes timing and does not read the old conversation again',
    (tester) async {
      final h = _fixture(_row());
      await _open(tester, h, route: true);
      await _openMessage(tester);
      expect(find.byKey(_timeKey), findsOneWidget);
      final historyBefore = h.backend
          .calls('GET', '/api/v1/conversations/$_c/messages')
          .length;
      h.backend.on('POST', '/api/v1/auth/logout', (_) => <String, Object?>{});
      await h.services.session.signOut();
      await tester.pumpAndSettle();
      expect(h.services.api.hasSession, isFalse);
      expect(h.services.session.me, isNull);
      expect(find.byKey(_timeKey), findsNothing);
      expect(
        h.backend.calls('GET', '/api/v1/conversations/$_c/messages').length,
        historyBefore,
      );
      expect(h.backend.calls('POST', '/api/v1/auth/logout').length, 1);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets(
      'open timing metadata disappears after scope retirement: $sameActor',
      (tester) async {
        final h = _fixture(_row());
        await _open(tester, h);
        await _openMessage(tester);
        expect(find.byKey(_timeKey), findsOneWidget);
        if (sameActor) {
          await h.services.api.setTokens(
            const TokenPair(
              accessToken: 'new-fixture-token',
              refreshToken: 'new-fixture-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'other-synthetic-viewer',
              'handle': 'other_viewer',
            },
          );
        }
        await h.services.session.refreshProfile();
        await tester.pumpAndSettle();
        expect(find.byKey(_timeKey), findsNothing);
        if (!sameActor) {
          h.backend.on('GET', '/api/v1/users/me', (_) => viewerProfile);
          await h.services.session.refreshProfile();
          await tester.pumpAndSettle();
          expect(find.byKey(_timeKey), findsNothing);
        }
      },
    );
  }
}
