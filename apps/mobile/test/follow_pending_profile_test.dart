import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';
import 'package:nexora_mobile/src/models/user_summary.dart';

import 'support/harness.dart';

const target = '00000000-0000-4000-8000-000000000401';
const route = '/api/v1/graph/follows/$target';
const relationship = '/api/v1/graph/relationship/$target';
const targetName = 'Synthetic profile';

Map<String, Object?> relation({
  bool following = false,
  bool? pending = false,
}) => {
  'following': following,
  'followPending': ?pending,
  'followedBy': false,
  'friends': false,
  'friendRequestPending': false,
  'outgoingFriendRequestId': null,
  'closeFriend': false,
  'muted': false,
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

void main() {
  test(
    'following receipt is exact and pending distinct; malformed or retired receipts cannot confirm',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final receipt in [
        FakeBackend.json({'following': true, 'pending': false}, 201),
        FakeBackend.json({'following': true, 'pending': true}),
        FakeBackend.json({'following': false, 'pending': false}),
        FakeBackend.json({'pending': true}),
      ]) {
        h.backend.on('POST', route, (_) => receipt);
        await expectLater(
          h.services.social.follow(target),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('POST', route, (_) => {'following': false, 'pending': true});
      expect(await h.services.social.follow(target), FollowOutcome.pending);
      h.backend.on('POST', route, (_) => {'following': true, 'pending': false});
      expect(await h.services.social.follow(target), FollowOutcome.following);
      final held = Completer<Object?>();
      h.backend.on('POST', route, (_) => held.future);
      final pending = h.services.social.follow(target);
      await Future<void>.delayed(Duration.zero);
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'replacement',
          refreshToken: 'replacement-refresh',
        ),
      );
      held.complete({'following': true, 'pending': false});
      await expectLater(pending, throwsA(isA<ApiException>()));
    },
  );

  test(
    'relationship true pending means own request only; unavailable/malformed is not false',
    () {
      expect(
        Relationship.fromJson(relation(pending: true)).followPending,
        isTrue,
      );
      expect(
        Relationship.fromJson(relation(pending: null)).followPending,
        isNull,
      );
      expect(
        () => Relationship.fromJson(relation(following: true, pending: true)),
        throwsFormatException,
      );
      expect(
        () => Relationship.fromJson({...relation(), 'followPending': 'true'}),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'pending state reloads as Requested, only explicit confirmed cancel uses plural DELETE',
    (tester) async {
      final h = fixture();
      var requested = false;
      h.backend
        ..on('GET', relationship, (_) => relation(pending: requested))
        ..on('POST', route, (_) {
          requested = true;
          return {'following': false, 'pending': true};
        })
        ..on('DELETE', route, (_) {
          requested = false;
          return FakeBackend.json(null, 204);
        });
      await h.boot();
      await h.services.analytics.refreshConsent();
      await pumpScreen(
        tester,
        h,
        const ProfileScreen(handle: 'fixture-profile'),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.widgetWithText(FilledButton, words.actionFollow));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('profile-follow-requested')), findsOneWidget);
      expect(find.text(words.actionRequested), findsOneWidget);
      expect(find.text(words.actionFollowing), findsNothing);
      expect(
        h.services.analytics.queued.where((e) => e['name'] == 'follow_created'),
        isEmpty,
      );
      expect(h.backend.calls('POST', route), hasLength(1));
      await tester.tap(find.byKey(const Key('profile-follow-requested')));
      await tester.pumpAndSettle();
      expect(
        find.text(words.profileCancelFollowRequestTitle(targetName)),
        findsOneWidget,
      );
      await tester.tap(find.widgetWithText(TextButton, words.actionCancel));
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', route), isEmpty);
      await tester.tap(find.byKey(const Key('profile-follow-requested')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(TextButton, words.profileCancelFollowRequest),
      );
      await tester.pumpAndSettle();
      expect(h.backend.calls('DELETE', route), hasLength(1));
      expect(
        find.widgetWithText(FilledButton, words.actionFollow),
        findsOneWidget,
      );
      expect(find.text(words.actionRequested), findsNothing);
    },
  );

  testWidgets(
    'confirmed active follow alone renders Following and records active analytics',
    (tester) async {
      final h = fixture();
      var following = false;
      h.backend
        ..on('GET', relationship, (_) => relation(following: following))
        ..on('POST', route, (_) {
          following = true;
          return {'following': true, 'pending': false};
        });
      await h.boot();
      await h.services.analytics.refreshConsent();
      await pumpScreen(
        tester,
        h,
        const ProfileScreen(handle: 'fixture-profile'),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.widgetWithText(FilledButton, words.actionFollow));
      await tester.pumpAndSettle();
      expect(
        find.widgetWithText(OutlinedButton, words.actionFollowing),
        findsOneWidget,
      );
      expect(
        h.services.analytics.queued.where((e) => e['name'] == 'follow_created'),
        hasLength(1),
      );
    },
  );

  testWidgets(
    'old relationship without pending field does not offer duplicate follow',
    (tester) async {
      final h = fixture();
      h.backend.on('GET', relationship, (_) => relation(pending: null));
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const ProfileScreen(handle: 'fixture-profile'),
      );
      await tester.pumpAndSettle();
      final words = await english();
      expect(
        find.widgetWithText(FilledButton, words.actionFollow),
        findsNothing,
      );
      expect(
        find.widgetWithText(OutlinedButton, words.actionRetry),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', route), isEmpty);
    },
  );
}
