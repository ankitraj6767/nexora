import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/communities/communities_screen.dart';
import 'package:nexora_mobile/src/features/communities/community_invites_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/services/push_service.dart';

import 'support/harness.dart';

const communityId = '00000000-0000-4000-8000-000000000201';
const inviteId = '00000000-0000-4000-8000-000000000202';
const actorId = '00000000-0000-4000-8000-000000000203';
const conversationId = '00000000-0000-4000-8000-000000000204';
const notificationId = '00000000-0000-4000-8000-000000000205';

Map<String,Object?> invite({String name='Private fixture community'}) => {
  'id':inviteId, 'communityId':communityId, 'communitySlug':'fixture-private',
  'communityName':name,'communityVisibility':'PRIVATE','communityMemberCount':12,
  'inviterId':actorId,'inviterHandle':'fixture-inviter','state':'PENDING',
  'createdAt':'2026-12-01T00:00:00Z',
};

void activity(TestHarness h,String category,String targetType,String targetId) {
  h.backend
    ..on('GET','/api/v1/notifications/page',(_) => {
      'items':[{'id':notificationId,'category':category,'actorId':actorId,
        'targetType':targetType,'targetId':targetId,'createdAt':'2026-12-01T00:00:00Z','read':false}],
      'nextCursor':null,'empty':false,'totalCount':null,
    })
    ..on('GET','/api/v1/users/summaries',(_) => [{'userId':actorId,'displayName':'Fixture inviter','handle':'fixture-inviter'}])
    ..on('POST','/api/v1/notifications/$notificationId/read',(_) => FakeBackend.json(null,204));
}

void main() {
  test('push paths use only the own invite tray and actual accepted conversation', () {
    expect(pushTargetRoute('/communities/invites'),'/communities/invites');
    expect(pushTargetRoute('/communities/invites?target=$communityId'),'/communities/invites');
    expect(pushTargetRoute('/c/$communityId'),'/activity');
    expect(pushTargetRoute('/messages/$conversationId'),'/messages/$conversationId');
  });

  test('native invite list uses exact pending id/handle/details and count', () async {
    final h=TestHarness();
    addTearDown(h.services.dispose);
    h.backend
      ..on('GET','/api/v1/communities/invites',(_) => [invite()])
      ..on('GET','/api/v1/communities/invites/count',(_) => {'pending':2});
    await h.boot();
    final row=(await h.services.communities.invitations()).single;
    expect(row.inviteId,inviteId);
    expect(row.communityId,communityId);
    expect(row.inviterHandle,'fixture-inviter');
    expect(row.communityMemberCount,12);
    expect(row.mayOpenPreview,isFalse);
    expect(await h.services.communities.invitationCount(),2);
    h.backend.on('GET','/api/v1/communities/invites/count',(_) => {'count':4});
    expect(await h.services.communities.invitationCount(),isNull);
    h.backend.on('GET','/api/v1/communities/invites',(_) => [{...invite(),'state':'DECLINED'}]);
    await expectLater(h.services.communities.invitations(),throwsFormatException);
    h.backend.on('POST','/api/v1/communities/invites/$inviteId/accept',(_) => {});
    await expectLater(h.services.communities.acceptInvite(inviteId),throwsA(isA<ApiException>()));
    h.backend.on('POST','/api/v1/communities/invites/$inviteId/accept',(_) => http.Response('unexpected',204));
    await expectLater(h.services.communities.acceptInvite(inviteId),throwsA(isA<ApiException>()));
    h.backend.on('POST','/api/v1/communities/invites/$inviteId/accept',(_) => http.Response('',204));
    await h.services.communities.acceptInvite(inviteId);

  });

  testWidgets('notification opens own invite tray and exact acceptance, never private target probe', (tester) async {
    final h=TestHarness();
    activity(h,'COMMUNITY_INVITE','COMMUNITY',communityId);
    var accepted=false;
    h.backend
      ..on('GET','/api/v1/communities/invites',(_) => accepted ? <Object>[] : [invite()])
      ..on('GET','/api/v1/communities/join-requests/mine',(_) => <Object>[])
      ..on('POST','/api/v1/communities/invites/$inviteId/accept',(_) {
        accepted=true;
        return http.Response('',204);
      });
    await bootApp(tester,h);
    final words=await english();
    GoRouter.of(tester.element(find.byType(HomeShell))).push('/activity');
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.notificationCommunityInvite('Fixture inviter')));
    await tester.pumpAndSettle();
    expect(find.byType(CommunityInvitesScreen),findsOneWidget);
    expect(find.text('Private fixture community'),findsOneWidget);
    expect(find.textContaining('@fixture-inviter'),findsOneWidget);
    expect(find.textContaining(" · ${words.communitySettingsVisibilityPrivate} · "),findsOneWidget);
    await tester.tap(find.text('Private fixture community'));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET','/api/v1/communities/$communityId'),isEmpty);
    await tester.tap(find.widgetWithText(FilledButton,words.actionJoin));
    await tester.pumpAndSettle();
    expect(accepted,isTrue);
    expect(h.backend.calls('POST','/api/v1/communities/invites/$inviteId/accept'),hasLength(1));
    expect(h.backend.calls('POST','/api/v1/communities/invites/$communityId/accept'),isEmpty);
    expect(find.text('Private fixture community'),findsNothing);
  });

  for (final decision in ['accept', 'decline']) {
    testWidgets('invitation $decision conflict refreshes only own tray, never replay or private target', (tester) async {
      final h=TestHarness();
      var pending=true;
      final mutation='/api/v1/communities/invites/$inviteId/$decision';
      h.backend
        ..on('GET','/api/v1/communities/invites',(_) => pending ? [invite()] : <Object>[])
        ..on('GET','/api/v1/communities/join-requests/mine',(_) => <Object>[])
        ..on('POST',mutation,(_) {
          pending=false;
          return FakeBackend.json({'error':{'code':'CONFLICT','message':'Review current invitation'}},409);
        });
      await h.boot();
      await pumpScreen(tester,h,const CommunityInvitesScreen());
      await tester.pumpAndSettle();
      final l10n=await english();
      if (decision=='accept') {
        await tester.tap(find.widgetWithText(FilledButton,l10n.actionJoin));
      } else {
        await tester.tap(find.byTooltip(l10n.requestsDecline));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(TextButton,l10n.requestsDecline));
      }
      await tester.pumpAndSettle();
      expect(find.text('Private fixture community'),findsNothing);
      expect(find.text(decision=='accept' ? l10n.communityInvitesJoined : l10n.communityInvitesDeclined),findsNothing);
      expect(h.backend.calls('POST',mutation),hasLength(1));
      expect(h.backend.calls('GET','/api/v1/communities/invites'),hasLength(2));
      expect(h.backend.calls('GET','/api/v1/communities/$communityId'),isEmpty);
    });
  }

  testWidgets('late conflict from retired invite decision never refreshes replacement owner', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    final mutation='/api/v1/communities/invites/$inviteId/accept';
    h.backend
      ..on('GET','/api/v1/communities/invites',(r) =>
        r.headers['Authorization']=='Bearer access' ? [invite()] : <Object>[])
      ..on('GET','/api/v1/communities/join-requests/mine',(_) => <Object>[])
      ..on('POST',mutation,(_) => held.future);
    await h.boot();
    await pumpScreen(tester,h,const CommunityInvitesScreen());
    await tester.pumpAndSettle();
    final l10n=await english();
    await tester.tap(find.widgetWithText(FilledButton,l10n.actionJoin));
    await tester.pump();
    expect(h.backend.calls('POST',mutation),hasLength(1));
    await h.services.api.setTokens(const TokenPair(accessToken:'replacement-invite',refreshToken:'replacement-invite-r'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'replacement-invite-owner'});
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    final before=h.backend.calls('GET','/api/v1/communities/invites').length;
    held.complete(FakeBackend.json({'error':{'code':'CONFLICT','message':'Old owner conflict'}},409));
    await tester.pumpAndSettle();
    expect(h.backend.calls('GET','/api/v1/communities/invites'),hasLength(before));
    expect(h.backend.calls('POST',mutation),hasLength(1));
    expect(find.text('Old owner conflict'),findsNothing);
    expect(find.text('Private fixture community'),findsNothing);
  });

  testWidgets('message request acceptance copy opens actual conversation route', (tester) async {
    final h=TestHarness();
    activity(h,'MESSAGE_REQUEST_ACCEPTED','CONVERSATION',conversationId);
    h.backend
      ..on('GET','/api/v1/conversations/$conversationId',(_) => {
        'id':conversationId,'type':'DIRECT','participants':[
          {'userId':'u-me','handle':'viewer'},{'userId':actorId,'handle':'fixture-inviter'}
        ],'readOnly':false,
      })
      ..on('GET','/api/v1/conversations/$conversationId/messages',(_) => <Object>[]);
    await bootApp(tester,h);
    final words=await english();
    GoRouter.of(tester.element(find.byType(HomeShell))).push('/activity');
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.notificationMessageRequestAccepted('Fixture inviter')));
    await tester.pumpAndSettle();
    expect(find.byType(ConversationScreen),findsOneWidget);
    expect(h.backend.calls('GET','/api/v1/conversations/$conversationId'),hasLength(1));
  });

  testWidgets('invite tray link remains reachable when count unavailable', (tester) async {
    final h=TestHarness();
    await h.boot();
    await pumpScreen(tester,h,const CommunitiesScreen());
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-invites-open')));
    await tester.pumpAndSettle();
    expect(find.text('route:/communities/invites'),findsOneWidget);
  });

  testWidgets('late invite view of a retired account cannot render or act in replacement session', (tester) async {
    final h=TestHarness();
    final held=Completer<Object?>();
    h.backend
      ..on('GET','/api/v1/communities/invites',(request) =>
        request.headers['Authorization']=='Bearer access' ? held.future : <Object>[])
      ..on('GET','/api/v1/communities/join-requests/mine',(_) => <Object>[]);
    await h.boot();
    await pumpScreen(tester,h,const CommunityInvitesScreen());
    await tester.pump();
    expect(h.backend.calls('GET','/api/v1/communities/invites'),hasLength(1));
    await h.services.api.setTokens(const TokenPair(accessToken:'new-invite-access',refreshToken:'new-invite-refresh'));
    h.backend.on('GET','/api/v1/users/me',(_) => {...viewerProfile,'userId':'new-invite-owner'});
    await h.services.session.refreshProfile();
    held.complete([invite(name:'Old owner private invitation')]);
    await tester.pumpAndSettle();
    expect(find.text('Old owner private invitation'),findsNothing);
    expect(h.backend.calls('GET','/api/v1/communities/invites'),hasLength(2));
  });
}
