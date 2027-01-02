import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/requests_screen.dart';

import 'support/harness.dart';

const incoming = '/api/v1/graph/friend-requests/incoming/page';
const outgoing = '/api/v1/graph/friend-requests/outgoing/page';
const follows = '/api/v1/graph/follow-requests/page';
const summaries = '/api/v1/users/summaries';
const request = '00000000-0000-4000-8000-000000001001';
const user = '00000000-0000-4000-8000-000000001002';
const sent = '00000000-0000-4000-8000-000000001003';
const masked = '00000000-0000-4000-8000-000000001004';
const follow = '00000000-0000-4000-8000-000000001005';
const follower = '00000000-0000-4000-8000-000000001006';

Map<String, Object?> row({
  String id = request,
  String actor = user,
  String? message = 'Native own-request note',
}) => {
  'requestId': id,
  'userId': actor,
  'message': message,
  'createdAt': '2026-12-01T00:00:00Z',
  'displayName': 'Forged inline name',
  'handle': 'forged_inline',
};
Map<String, Object?> incomingPage(List<Object?> rows) => {
  'items': rows,
  'nextCursor': null,
  'totalCount': null,
  'empty': rows.isEmpty,
};
TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on('GET', incoming, (_) => incomingPage([]))
    ..on('GET', outgoing, (_) => incomingPage([]))
    ..on('GET', follows, (_) => incomingPage([]));
  return h;
}

Future<void> open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await pumpScreen(tester, h, const RequestsScreen());
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'native friend rows hydrate known identities and exact 204 accept/cancel; masked note withheld',
    (tester) async {
      final h = fixture();
      var accepted = false;
      var canceled = false;
      h.backend
        ..on('GET', incoming, (_) => incomingPage(accepted ? [] : [row()]))
        ..on(
          'GET',
          outgoing,
          (_) => incomingPage(
            canceled
                ? <Object>[]
                : [
                    row(
                      id: sent,
                      actor: masked,
                      message: 'Masked private note',
                    ),
                  ],
          ),
        )
        ..on(
          'GET',
          summaries,
          (request) => [
            if (request.url.queryParametersAll['ids']!.contains(user))
              {
                'userId': user,
                'handle': 'fixture_known',
                'displayName': 'Known requester',
              },
          ],
        )
        ..on('POST', '/api/v1/graph/friend-requests/$request/accept', (_) {
          accepted = true;
          return FakeBackend.json(null, 204);
        })
        ..on('DELETE', '/api/v1/graph/friend-requests/$sent', (_) {
          canceled = true;
          return FakeBackend.json(null, 204);
        });
      await open(tester, h);
      final words = await english();
      expect(find.text('Known requester'), findsOneWidget);
      expect(find.text('Native own-request note'), findsOneWidget);
      expect(find.text(words.ownListUnavailable), findsOneWidget);
      expect(find.text('Masked private note'), findsNothing);
      expect(find.text('Forged inline name'), findsNothing);
      final batches = h.backend.calls('GET', summaries);
      expect(batches, hasLength(2));
      expect(
        batches
            .map((call) => call.url.queryParametersAll['ids']!.single)
            .toSet(),
        {user, masked},
      );
      expect(batches.every((call) => !call.followRedirects), isTrue);
      await tester.tap(find.widgetWithText(FilledButton, words.requestsAccept));
      await tester.pumpAndSettle();
      expect(
        h.backend.calls(
          'POST',
          '/api/v1/graph/friend-requests/$request/accept',
        ),
        hasLength(1),
      );
      expect(find.text('Known requester'), findsNothing);
      await tester.tap(find.widgetWithText(OutlinedButton, words.actionCancel));
      await tester.pumpAndSettle();
      expect(
        h.backend.calls('DELETE', '/api/v1/graph/friend-requests/$sent'),
        hasLength(1),
      );
      expect(find.text(words.requestsNone), findsOneWidget);
    },
  );

  testWidgets(
    'malformed friend window leaves valid follow decisions available; Retry is friend-only',
    (tester) async {
      final h = fixture();
      var reads = 0;
      h.backend
        ..on(
          'GET',
          incoming,
          (_) => incomingPage(
            reads++ == 0
                ? [
                    {'userId': user},
                  ]
                : [],
          ),
        )
        ..on(
          'GET',
          follows,
          (_) => incomingPage([
            {
              'followId': follow,
              'userId': follower,
              'requestedAt': '2026-12-01T00:00:00Z',
            },
          ]),
        )
        ..on(
          'GET',
          summaries,
          (_) => [
            {
              'userId': follower,
              'handle': 'follow_fixture',
              'displayName': 'Follow requester',
            },
          ],
        );
      await open(tester, h);
      final words = await english();
      expect(find.text('Follow requester'), findsOneWidget);
      expect(find.text(words.requestsAccept), findsNothing);
      expect(find.text(words.communityModerationApprove), findsOneWidget);
      await tester.tap(find.byKey(const Key('friend-requests-retry')));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', incoming), hasLength(2));
      expect(h.backend.calls('GET', follows), hasLength(1));
      expect(find.byKey(const Key('friend-requests-retry')), findsNothing);
    },
  );

  testWidgets(
    'late friend summary on a retired account never reveals note or actionable row',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', incoming, (_) => incomingPage([row()]))
        ..on('GET', summaries, (_) => held.future);
      await h.boot();
      await pumpScreen(tester, h, const RequestsScreen());
      for (var i = 0; i < 5; i++) {
        await tester.pump();
      }
      expect(h.backend.calls('GET', summaries), hasLength(1));
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'replacement-inbox-access',
          refreshToken: 'replacement-inbox-refresh',
        ),
      );
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-inbox-owner'},
      );
      await h.services.session.refreshProfile();
      held.complete([
        {
          'userId': user,
          'handle': 'fixture_known',
          'displayName': 'Old owner requester',
        },
      ]);
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text('Old owner requester'), findsNothing);
      expect(find.text('Native own-request note'), findsNothing);
      expect(find.text(words.requestsAccept), findsNothing);
      expect(
        h.backend.calls(
          'POST',
          '/api/v1/graph/friend-requests/$request/accept',
        ),
        isEmpty,
      );
    },
  );

  test('only exact 204 confirms a friend or follow decision', () async {
    final h = fixture();
    addTearDown(h.services.dispose);
    await h.boot();
    const friendAccept = '/api/v1/graph/friend-requests/$request/accept';
    const approve = '/api/v1/graph/follow-requests/$follow/approve';
    h.backend
      ..on('POST', friendAccept, (_) => {})
      ..on('POST', approve, (_) => {});
    await expectLater(
      h.services.social.acceptFriendRequest(request),
      throwsA(isA<ApiException>()),
    );
    await expectLater(
      h.services.social.approveFollowRequest(follow),
      throwsA(isA<ApiException>()),
    );
    h.backend
      ..on('POST', friendAccept, (_) => FakeBackend.json(null, 204))
      ..on('POST', approve, (_) => FakeBackend.json(null, 204));
    await h.services.social.acceptFriendRequest(request);
    await h.services.social.approveFollowRequest(follow);
    expect(h.backend.calls('POST', friendAccept), hasLength(2));
    expect(h.backend.calls('POST', approve), hasLength(2));
    expect(
      h.backend.calls('POST', friendAccept).every((r) => !r.followRedirects),
      isTrue,
    );
  });
}
