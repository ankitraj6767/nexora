import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/communities/community_members_screen.dart';

import 'support/harness.dart';

const communityId = '00000000-0000-4000-8000-000000000301';
const inviteeId = '00000000-0000-4000-8000-000000000302';
const inviteId = '00000000-0000-4000-8000-000000000303';
const endpoint = '/api/v1/communities/$communityId/invites';
const communityName = 'Synthetic community';
const personName = 'Synthetic selected person';

TestHarness fixture({
  String? role = 'MEMBER',
  bool enabled = true,
  bool banned = false,
}) {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      '/api/v1/communities/$communityId',
      (_) => role == null || banned
          ? FakeBackend.json({
              'error': {'code': 'NOT_FOUND', 'message': 'Unavailable'},
            }, 404)
          : {
              'id': communityId,
              'slug': 'synthetic',
              'name': communityName,
              'visibility': 'PRIVATE',
              'ownerId': role == 'OWNER' ? 'u-me' : 'u-owner',
              'viewerRole': role,
              'memberInviteEnabled': enabled,
              'viewerBanned': false,
              'canRead': true,
              'viewerRequestPending': false,
              'quarantined': false,
              'approvalRequired': true,
              'postApprovalRequired': false,
              'memberCount': 3,
              'postCount': 0,
              'createdAt': '2026-12-01T00:00:00Z',
            },
    )
    ..on(
      'GET',
      '/api/v1/communities/$communityId/members',
      (_) => {'items': <Object>[], 'nextCursor': null, 'totalCount': 3},
    )
    ..on(
      'GET',
      '/api/v1/search/users/suggest',
      (_) => [
        {
          'type': 'USER',
          'id': 'u-me',
          'handle': 'viewer',
          'title': 'Current viewer',
        },
        {
          'type': 'USER',
          'id': inviteeId,
          'handle': 'synthetic-selected',
          'title': personName,
        },
      ],
    );
  return h;
}

Future<void> choose(WidgetTester tester) async {
  await tester.tap(find.byKey(const Key('community-invite-person')));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField), 'synthetic');
  await tester.pump(const Duration(milliseconds: 350));
  await tester.pumpAndSettle();
  expect(find.text('Current viewer'), findsNothing);
  await tester.tap(find.text(personName));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets(
    'invites only one explicitly selected person after confirmation and exact 201',
    (tester) async {
      final h = fixture();
      h.backend.on(
        'POST',
        endpoint,
        (_) => FakeBackend.json({'inviteId': inviteId}, 201),
      );
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const CommunityMembersScreen(communityId: communityId),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await choose(tester);
      expect(
        find.text(
          words.communityMembersInviteConfirm(personName, communityName),
        ),
        findsOneWidget,
      );
      expect(h.backend.calls('POST', endpoint), isEmpty);
      await tester.tap(find.widgetWithText(TextButton, words.actionCancel));
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', endpoint), isEmpty);
      await choose(tester);
      await tester.tap(find.widgetWithText(FilledButton, words.actionSend));
      await tester.pumpAndSettle();
      final request = h.backend.calls('POST', endpoint).single;
      expect(jsonDecode(request.body), {'userId': inviteeId});
      expect(request.followRedirects, isFalse);
      expect(request.headers['Authorization'], 'Bearer access');
      expect(find.text(words.communityMembersInvitationSent), findsOneWidget);
    },
  );

  for (final (role, enabled, banned, visible) in [
    ('MEMBER', false, false, false),
    (null, true, false, false),
    ('OWNER', false, true, false),
    ('MODERATOR', false, false, true),
  ]) {
    testWidgets(
      'invite action matches confirmed role/settings: $role/$enabled/$banned',
      (tester) async {
        final h = fixture(role: role, enabled: enabled, banned: banned);
        await h.boot();
        await pumpScreen(
          tester,
          h,
          const CommunityMembersScreen(communityId: communityId),
        );
        await tester.pumpAndSettle();
        expect(
          find.byKey(const Key('community-invite-person')),
          visible ? findsOneWidget : findsNothing,
        );
        expect(h.backend.calls('POST', endpoint), isEmpty);
      },
    );
  }

  test(
    'an ordinary 200, missing receipt or malformed id is not an invitation confirmation',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final response in [
        FakeBackend.json({'inviteId': inviteId}, 200),
        FakeBackend.json({}, 201),
        FakeBackend.json({'inviteId': 'not-a-native-id'}, 201),
      ]) {
        h.backend.on('POST', endpoint, (_) => response);
        await expectLater(
          h.services.communities.invite(communityId, inviteeId),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on(
        'POST',
        endpoint,
        (_) => FakeBackend.json({'inviteId': inviteId}, 201),
      );
      expect(
        await h.services.communities.invite(communityId, inviteeId),
        inviteId,
      );
      expect(h.backend.calls('POST', endpoint), hasLength(4));
    },
  );

  testWidgets(
    'a retired invitation confirmation never sends with replacement credentials',
    (tester) async {
      final h = fixture();
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const CommunityMembersScreen(communityId: communityId),
      );
      await tester.pumpAndSettle();
      await choose(tester);
      final words = await english();
      await h.services.api.setTokens(
        const TokenPair(
          accessToken: 'new-owner-invite-access',
          refreshToken: 'new-owner-invite-refresh',
        ),
      );
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'replacement-owner'},
      );
      await h.services.session.refreshProfile();
      await tester.pumpAndSettle();
      expect(find.widgetWithText(FilledButton, words.actionSend), findsNothing);
      expect(find.text(words.communitySettingsUnavailableTitle), findsWidgets);
      expect(h.backend.calls('POST', endpoint), isEmpty);
      expect(find.text(words.communityMembersInvitationSent), findsNothing);
    },
  );

  testWidgets('late picker suggestion from retired account never appears', (
    tester,
  ) async {
    final h = fixture();
    final held = Completer<Object?>();
    h.backend.on('GET', '/api/v1/search/users/suggest', (_) => held.future);
    await h.boot();
    await pumpScreen(
      tester,
      h,
      const CommunityMembersScreen(communityId: communityId),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-invite-person')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'synthetic');
    await tester.pump(const Duration(milliseconds: 350));
    expect(
      h.backend.calls('GET', '/api/v1/search/users/suggest'),
      hasLength(1),
    );
    await h.services.api.setTokens(
      const TokenPair(
        accessToken: 'new-owner-invite-access',
        refreshToken: 'new-owner-invite-refresh',
      ),
    );
    h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement-owner'},
    );
    await h.services.session.refreshProfile();
    held.complete([
      {
        'type': 'USER',
        'id': inviteeId,
        'handle': 'synthetic-selected',
        'title': personName,
      },
    ]);
    await tester.pumpAndSettle();
    expect(find.text(personName), findsNothing);
    expect(tester.widget<TextField>(find.byType(TextField)).enabled, isFalse);
    expect(h.backend.calls('POST', endpoint), isEmpty);
  });
}
