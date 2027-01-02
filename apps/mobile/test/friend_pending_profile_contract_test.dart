import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/models/user_summary.dart';

import 'support/harness.dart';

const target = '00000000-0000-4000-8000-000000000401';
const pendingId = '00000000-0000-4000-8000-000000000402';
const sendRoute = '/api/v1/graph/friend-requests/$target';
const cancelRoute = '/api/v1/graph/friend-requests/$pendingId';
const relationship = '/api/v1/graph/relationship/$target';
const targetName = 'Synthetic profile';
const friendAction = Key('profile-friend-action');

Map<String, Object?> relation({bool friend = false, bool? pending = false}) => {
  'following': false,
  'followPending': false,
  'followedBy': false,
  'friends': friend,
  'closeFriend': false,
  'muted': false,
  'friendRequestPending': ?pending,
  if (pending != null) 'outgoingFriendRequestId': pending ? pendingId : null,
};

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      '/api/v1/users/fixture-profile',
      (_) => {
        'userId': target,
        'handle': 'fixture-profile',
        'displayName': targetName,
        'isSelf': false,
      },
    )
    ..on(
      'GET',
      '/api/v1/posts/by/$target/page',
      (_) => {
        'items': <Object>[],
        'nextCursor': null,
        'totalCount': null,
        'empty': true,
      },
    )
    ..on(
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
  return h;
}

Future<void> open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await h.services.analytics.refreshConsent();
  await pumpScreen(tester, h, const ProfileScreen(handle: 'fixture-profile'));
  await tester.pumpAndSettle();
}

Iterable<Map<String, Object?>> events(TestHarness h, String name) =>
    h.services.analytics.queued.where((e) => e['name'] == name);

void main() {
  test(
    'exact 201 friend send receipt validates id, native state and message field',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final response in [
        FakeBackend.json({'requestId': pendingId, 'state': 'PENDING'}, 200),
        FakeBackend.json({
          'requestId': 'not-a-request',
          'state': 'PENDING',
        }, 201),
        FakeBackend.json({'requestId': pendingId, 'state': 'DECLINED'}, 201),
        FakeBackend.json({'state': 'ACCEPTED'}, 201),
      ]) {
        h.backend.on('POST', sendRoute, (_) => response);
        await expectLater(
          h.services.social.sendFriendRequest(target),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('POST', sendRoute, (request) {
        expect(jsonDecode(request.body), {'message': 'Synthetic note'});
        return FakeBackend.json({
          'requestId': pendingId,
          'state': 'PENDING',
        }, 201);
      });
      expect(
        await h.services.social.sendFriendRequest(
          target,
          note: 'Synthetic note',
        ),
        FriendRequestOutcome.pending,
      );
      h.backend.on(
        'POST',
        sendRoute,
        (_) => FakeBackend.json({
          'requestId': pendingId,
          'state': 'ACCEPTED',
        }, 201),
      );
      expect(
        await h.services.social.sendFriendRequest(target),
        FriendRequestOutcome.accepted,
      );
      final held = Completer<Object?>();
      h.backend.on('POST', sendRoute, (_) => held.future);
      final result = h.services.social.sendFriendRequest(target);
      await Future<void>.delayed(Duration.zero);
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'replacement-friend',
          refreshToken: 'replacement-friend-refresh',
        ),
      );
      held.complete(
        FakeBackend.json({'requestId': pendingId, 'state': 'PENDING'}, 201),
      );
      await expectLater(result, throwsA(isA<ApiException>()));
    },
  );

  test(
    'friend pending relation is own exact request, not fabricated from absent field',
    () {
      expect(
        Relationship.fromJson(relation(pending: null)).friendRequestPending,
        isNull,
      );
      expect(
        Relationship.fromJson(relation(pending: true)).outgoingFriendRequestId,
        pendingId,
      );
      expect(Relationship.fromJson(relation()).friendRequestPending, isFalse);
      expect(
        () => Relationship.fromJson({
          ...relation(pending: true),
          'outgoingFriendRequestId': null,
        }),
        throwsFormatException,
      );
      expect(
        () => Relationship.fromJson(relation(pending: true, friend: true)),
        throwsFormatException,
      );
      expect(
        () => Relationship.fromJson({
          ...relation(),
          'outgoingFriendRequestId': pendingId,
        }),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'pending friend send renders independent Requested and cancels only own ID after explicit approval',
    (tester) async {
      final h = fixture();
      var pending = false;
      h.backend
        ..on('GET', relationship, (_) => relation(pending: pending))
        ..on('POST', sendRoute, (_) {
          pending = true;
          return FakeBackend.json({
            'requestId': pendingId,
            'state': 'PENDING',
          }, 201);
        })
        ..on('DELETE', cancelRoute, (_) {
          pending = false;
          return FakeBackend.json(null, 204);
        });
      await open(tester, h);
      final words = await english();
      expect(
        find.descendant(
          of: find.byKey(friendAction),
          matching: find.text(words.actionAddFriend),
        ),
        findsOneWidget,
      );
      await tester.tap(find.byKey(friendAction));
      await tester.pumpAndSettle();
      expect(
        find.descendant(
          of: find.byKey(friendAction),
          matching: find.text(words.actionRequested),
        ),
        findsOneWidget,
      );
      expect(events(h, 'friend_request_sent'), hasLength(1));
      expect(events(h, 'friend_request_accepted'), isEmpty);
      await tester.tap(find.byKey(friendAction));
      await tester.pumpAndSettle();
      expect(
        find.text(words.profileCancelFriendRequestTitle(targetName)),
        findsOneWidget,
      );
      await tester.tap(find.widgetWithText(TextButton, words.actionCancel));
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', cancelRoute), isEmpty);
      await tester.tap(find.byKey(friendAction));
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(TextButton, words.profileCancelFollowRequest),
      );
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', cancelRoute), hasLength(1));
      expect(h.backend.calls('POST', sendRoute), hasLength(1));
      expect(
        find.descendant(
          of: find.byKey(friendAction),
          matching: find.text(words.actionAddFriend),
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'reciprocal exact accepted result never records a new pending request',
    (tester) async {
      final h = fixture();
      var accepted = false;
      h.backend
        ..on('GET', relationship, (_) => relation(friend: accepted))
        ..on('POST', sendRoute, (_) {
          accepted = true;
          return FakeBackend.json({
            'requestId': pendingId,
            'state': 'ACCEPTED',
          }, 201);
        });
      await open(tester, h);
      final words = await english();
      await tester.tap(find.byKey(friendAction));
      await tester.pumpAndSettle();
      expect(
        find.descendant(
          of: find.byKey(friendAction),
          matching: find.text(words.profileFriends),
        ),
        findsOneWidget,
      );
      expect(find.text(words.followRequestsNowFriends), findsOneWidget);
      expect(events(h, 'friend_request_sent'), isEmpty);
      expect(events(h, 'friend_request_accepted'), hasLength(1));
    },
  );

  testWidgets(
    'unknown pending relation cannot offer an accidental duplicate send',
    (tester) async {
      final h = fixture();
      h.backend.on('GET', relationship, (_) => relation(pending: null));
      await open(tester, h);
      final words = await english();
      expect(
        find.descendant(
          of: find.byKey(friendAction),
          matching: find.text(words.actionRetry),
        ),
        findsOneWidget,
      );
      await tester.tap(find.byKey(friendAction));
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', sendRoute), isEmpty);
    },
  );
}
