import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/requests_screen.dart';
import 'package:nexora_mobile/src/widgets/avatar.dart';

import 'support/harness.dart';

const _follow = '/api/v1/graph/follow-requests/page';
const _friends = '/api/v1/graph/friend-requests/incoming/page';
const _sent = '/api/v1/graph/friend-requests/outgoing/page';
const _summaries = '/api/v1/users/summaries';
const _retry = Key('follow-requests-retry');
const _stamp = '2026-12-12T09:00:00.123456Z';

String _user(int n) =>
    '23456789-1234-1234-1234-${n.toString().padLeft(12, '0')}';
Map<String, String> _row(int n) => {
  'followId': '12345678-1234-1234-1234-${n.toString().padLeft(12, '0')}',
  'userId': _user(n),
  'requestedAt': _stamp,
};

Map<String, Object?> _incomingPage(List<Object?> rows) => {
  'items': rows,
  'nextCursor': null,
  'totalCount': null,
  'empty': rows.isEmpty,
};
Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
  bool ordinaryRoute = false,
}) async {
  h.backend.on('GET', _sent, (_) => _incomingPage([]));
  if (ordinaryRoute) {
    await bootApp(tester, h);
    final shell = tester.element(find.byType(HomeShell));
    expect(h.backend.calls('GET', _follow), isEmpty);
    GoRouter.of(shell).push('/requests');
  } else {
    await h.boot();
    await pumpScreen(tester, h, const RequestsScreen());
  }
  if (settle) await tester.pumpAndSettle();
}

void _noWrite(TestHarness h) => expect(
  h.backend.requests.where(
    (r) =>
        r.method != 'GET' &&
        (r.url.path.startsWith('/api/v1/graph/') ||
            r.url.path == _summaries ||
            r.url.path == '/api/v1/auth/refresh'),
  ),
  isEmpty,
);

void main() {
  for (final (label, bad) in <(String, Object)>[
    ('wrong body', <String, Object>{'items': []}),
    (
      'later row invalid',
      _incomingPage([
        _row(1),
        {..._row(2), 'requestedAt': 'unreadable'},
      ]),
    ),
    ('duplicate pending edge', _incomingPage([_row(1), _row(1)])),
    (
      'partially ranged JSON',
      http.Response(
        '{"items":[],"nextCursor":null,"totalCount":null,"empty":true}',
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'items 0-10/20',
        },
      ),
    ),
    (
      'unauthorized',
      http.Response('{}', 401, headers: {'content-type': 'application/json'}),
    ),
  ]) {
    testWidgets('$label does not erase pending status; Retry is follow-only', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on('GET', _friends, (_) => _incomingPage([]));
      h.backend.on(
        'GET',
        _follow,
        (_) => reads++ == 0 ? bad : _incomingPage([]),
      );
      await _open(tester, h, ordinaryRoute: label == 'wrong body');
      final words = await english();
      expect(find.text(words.requestsNone), findsNothing);
      expect(find.text(words.stateErrorGeneric), findsOneWidget);
      expect(find.text(words.communityModerationApprove), findsNothing);
      expect(find.text(words.communityModerationDeny), findsNothing);
      expect(h.backend.calls('GET', _summaries), isEmpty);
      await tester.tap(find.byKey(_retry));
      await tester.pumpAndSettle();
      expect(find.text(words.requestsNone), findsOneWidget);
      final calls = h.backend.calls('GET', _follow);
      expect(calls, hasLength(2));
      expect(
        calls.every(
          (r) => !r.followRedirects && r.url.queryParameters['limit'] == '30',
        ),
        isTrue,
      );
      expect(h.backend.calls('GET', _friends), hasLength(1));
      expect(h.backend.calls('GET', _sent), hasLength(1));
      _noWrite(h);
    });
  }

  testWidgets(
    'verified owner queue hydrates selected IDs only, preserving a masked native row',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _friends,
        (_) => _incomingPage([
          {
            'requestId': '12345678-1234-1234-1234-000000000090',
            'userId': _user(90),
            'message': 'Synthetic separate friend note',
            'createdAt': _stamp,
          },
        ]),
      );
      h.backend.on(
        'GET',
        _follow,
        (_) => _incomingPage([
          _row(2),
          {..._row(1), 'handle': 'forged_inline'},
        ]),
      );
      h.backend.on(
        'GET',
        _summaries,
        (request) => [
          if (request.url.queryParametersAll['ids']!.contains(_user(1)))
            {
              'userId': _user(1),
              'handle': 'fixture_one',
              'displayName': 'Readable requester',
            },
          if (request.url.queryParametersAll['ids']!.contains(_user(90)))
            {
              'userId': _user(90),
              'handle': 'fixture_friend',
              'displayName': 'Separate friend',
            },
        ],
      );
      await _open(tester, h);
      final words = await english();
      expect(find.text('Separate friend'), findsOneWidget);
      expect(find.text(words.requestsAccept), findsOneWidget);
      expect(find.text('Readable requester'), findsOneWidget);
      expect(find.text(words.ownListUnavailable), findsOneWidget);
      expect(find.textContaining(_user(2)), findsNothing);
      expect(find.textContaining('forged_inline'), findsNothing);
      final masked = find.byWidgetPredicate(
        (w) => w is Avatar && w.label == words.ownListUnavailable,
      );
      expect(masked, findsOneWidget);
      // The masked row itself must not offer the profile navigation gesture.
      final avatarElement = tester.element(masked);
      final parent = avatarElement.findAncestorWidgetOfExactType<Row>();
      expect(parent?.children.any((w) => w is GestureDetector), isFalse);
      final summaries = h.backend.calls('GET', _summaries);
      expect(summaries, hasLength(2));
      final summary = summaries.singleWhere(
        (call) => call.url.queryParametersAll['ids']!.contains(_user(1)),
      );
      expect(summary.url.queryParametersAll['ids']?.toSet(), {
        _user(1),
        _user(2),
      });
      expect(summary.followRedirects, isFalse);
      final friendSummary = summaries.singleWhere(
        (call) => call.url.queryParametersAll['ids']!.contains(_user(90)),
      );
      expect(friendSummary.url.queryParametersAll['ids']?.toSet(), {_user(90)});
      expect(friendSummary.followRedirects, isFalse);
      expect(h.backend.calls('GET', _follow), hasLength(1));
      _noWrite(h);
    },
  );

  testWidgets(
    'foreign summary cannot be shown or leave unverified controls actionable',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', _friends, (_) => _incomingPage([]));
      h.backend.on('GET', _follow, (_) => _incomingPage([_row(1)]));
      h.backend.on(
        'GET',
        _summaries,
        (_) => [
          {
            'userId': _user(9),
            'handle': 'fixture_foreign',
            'displayName': 'Foreign entry',
          },
        ],
      );
      await _open(tester, h);
      final words = await english();
      expect(find.text('Foreign entry'), findsNothing);
      expect(find.text(words.requestsNone), findsNothing);
      expect(find.text(words.communityModerationApprove), findsNothing);
      expect(find.text(words.communityModerationDeny), findsNothing);
      expect(find.byKey(_retry), findsOneWidget);
      _noWrite(h);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets(
      'late summary after the credential scope retires never paints (same actor: $sameActor)',
      (tester) async {
        final h = TestHarness();
        final summary = Completer<Object?>();
        h.backend.on('GET', _friends, (_) => _incomingPage([]));
        h.backend.on('GET', _follow, (_) => _incomingPage([_row(1)]));
        h.backend.on('GET', _summaries, (_) => summary.future);
        await _open(tester, h, settle: false);
        for (var n = 0; n < 4; n++) {
          await tester.pump();
        }
        expect(h.backend.calls('GET', _summaries), hasLength(1));
        if (sameActor) {
          await h.services.api.setTokens(
            const TokenPair(
              accessToken: 'fixture-new-access',
              refreshToken: 'fixture-new-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'different-fixture-owner',
              'handle': 'different_fixture',
            },
          );
          await h.services.session.refreshProfile();
        }
        summary.complete([
          {
            'userId': _user(1),
            'handle': 'fixture_old',
            'displayName': 'Retired requester',
          },
        ]);
        await tester.pumpAndSettle();
        final words = await english();
        expect(find.text('Retired requester'), findsNothing);
        expect(find.text(words.requestsNone), findsNothing);
        expect(find.text(words.communityModerationApprove), findsNothing);
        expect(find.byKey(_retry), findsOneWidget);
        expect(h.backend.calls('GET', _follow), hasLength(1));
        _noWrite(h);
      },
    );
  }
}
