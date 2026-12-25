import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/messages/group_details_screen.dart';
import 'package:nexora_mobile/src/features/messages/new_conversation_screen.dart';

import 'support/harness.dart';

const group = '00000000-0000-4000-8000-000000000601';
const personA = '00000000-0000-4000-8000-000000000602';
const personB = '00000000-0000-4000-8000-000000000603';
const personC = '00000000-0000-4000-8000-000000000604';
const groupRoute = '/api/v1/conversations/$group';
const createRoute = '/api/v1/conversations/group';
const directRoute = '/api/v1/conversations/direct';
const addRoute = '$groupRoute/members';
const suggest = '/api/v1/search/users/suggest';

Map<String, Object?> member(String id, String name, {bool admin = false}) => {
  'userId': id,
  'displayName': name,
  'handle': name.toLowerCase().replaceAll(' ', '-'),
  'admin': admin,
  'left': false,
};
Map<String, Object?> hit(String id, String name) => {
  'id': id,
  'type': 'USER',
  'title': name,
  'handle': name.toLowerCase().replaceAll(' ', '-'),
};

Map<String, Object?> view({
  String type = 'GROUP',
  String role = 'ADMIN',
  String title = 'Synthetic group',
  List<Map<String, Object?>>? participants,
  DateTime? mutedUntil,
  bool incoming = false,
}) => {
  'id': group,
  'type': type,
  'ownRole': role,
  'title': title,
  'readOnly': false,
  'participants':
      participants ??
      [
        member('u-me', 'Fixture owner', admin: true),
        member(personA, 'Existing person'),
      ],
  'muted': mutedUntil != null,
  'mutedUntil': mutedUntil?.toUtc().toIso8601String(),
  if (incoming)
    'request': {'requestId': personC, 'state': 'PENDING', 'incoming': true},
};
Map<String, Object?> receipt(
  Map<String, Object?> conversation, {
  int omitted = 0,
}) => {'conversation': conversation, 'omittedMembers': omitted};

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on('GET', groupRoute, (_) => view())
    ..on('GET', '$groupRoute/messages', (_) => <Object>[])
    ..on('GET', '/api/v1/conversations', (_) => <Object>[]);
  return h;
}

Future<void> replaceOwner(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-group-access',
      refreshToken: 'replacement-group-refresh',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-group-owner'},
  );
  await h.services.session.refreshProfile();
}

Future<void> enterSearch(WidgetTester tester, String query) async {
  await tester.enterText(find.byType(TextField).first, query);
  await tester.pump(const Duration(milliseconds: 300));
  await tester.pump(const Duration(milliseconds: 50));
}

void main() {
  test(
    'group APIs use exact memberIds, wrapper and status; no false success on malformed receipt',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      h.backend.on('POST', createRoute, (request) {
        expect(jsonDecode(request.body), {
          'title': 'Synthetic group',
          'memberIds': [personA, personB],
        });
        return FakeBackend.json(receipt(view(), omitted: 1), 201);
      });
      final created = await h.services.messages.createGroup(
        title: 'Synthetic group',
        userIds: [personA, personB],
      );
      expect(created.conversation.id, group);
      expect(created.omittedMembers, 1);
      h.backend.on('POST', createRoute, (_) => FakeBackend.json(view(), 201));
      await expectLater(
        h.services.messages.createGroup(
          title: 'Synthetic group',
          userIds: [personA, personB],
        ),
        throwsA(isA<ApiException>()),
      );
      h.backend.on('POST', addRoute, (request) {
        expect(jsonDecode(request.body), {
          'memberIds': [personB],
        });
        return receipt(
          view(
            participants: [
              member('u-me', 'Fixture owner', admin: true),
              member(personB, 'New person'),
            ],
          ),
        );
      });
      expect(
        (await h.services.messages.addMembers(group, [
          personB,
        ])).conversation.id,
        group,
      );
      h.backend.on(
        'POST',
        addRoute,
        (_) => receipt({...view(), 'id': personC}),
      );
      await expectLater(
        h.services.messages.addMembers(group, [personB]),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'POST',
        directRoute,
        (_) => view(
          type: 'DIRECT',
          participants: [
            member('u-me', 'Fixture owner'),
            member(personB, 'Target'),
          ],
        ),
      );
      expect((await h.services.messages.openDirect(personB)).id, group);
      h.backend.on(
        'POST',
        directRoute,
        (_) => view(
          type: 'DIRECT',
          participants: [
            member('u-me', 'Fixture owner'),
            member(personC, 'Wrong target'),
          ],
        ),
      );
      await expectLater(
        h.services.messages.openDirect(personB),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'POST',
        '$groupRoute/leave',
        (_) => FakeBackend.json(null, 200),
      );
      await expectLater(
        h.services.messages.leave(group),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'POST',
        '$groupRoute/leave',
        (_) => FakeBackend.json(null, 204),
      );
      await h.services.messages.leave(group);
      h.backend.on(
        'POST',
        '$addRoute/$personA/promote',
        (_) => FakeBackend.json(null, 204),
      );
      await h.services.messages.promote(group, personA);
      h.backend.on(
        'DELETE',
        '$addRoute/$personA',
        (_) => FakeBackend.json(null, 204),
      );
      await h.services.messages.removeMember(group, personA);
    },
  );

  testWidgets(
    'typing a new query retires old result, owner replacement clears selection and prevents dispatch',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on(
        'GET',
        suggest,
        (request) => request.url.queryParameters['q'] == 'older'
            ? held.future
            : [hit(personB, 'Current candidate')],
      );
      await h.boot();
      await pumpScreen(tester, h, const NewConversationScreen());
      await enterSearch(tester, 'older');
      expect(h.backend.calls('GET', suggest), hasLength(1));
      await enterSearch(tester, 'newer');
      await tester.pumpAndSettle();
      expect(find.text('Current candidate'), findsOneWidget);
      held.complete([hit(personA, 'Old private candidate')]);
      await tester.pumpAndSettle();
      expect(find.text('Old private candidate'), findsNothing);
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      expect(find.byType(Chip), findsOneWidget);
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.text('Current candidate'), findsNothing);
      expect(find.byType(Chip), findsNothing);
      expect(h.backend.calls('POST', directRoute), isEmpty);
      expect(h.backend.calls('POST', createRoute), isEmpty);
    },
  );

  testWidgets(
    'new group uses actual wrapped create receipt and enters confirmed conversation',
    (tester) async {
      final h = fixture();
      h.backend
        ..on(
          'GET',
          suggest,
          (_) => [
            hit(personA, 'First candidate'),
            hit(personB, 'Second candidate'),
          ],
        )
        ..on('POST', createRoute, (request) {
          expect(jsonDecode(request.body), {
            'title': 'New synthetic group',
            'memberIds': [personA, personB],
          });
          return FakeBackend.json(
            receipt(view(title: 'New synthetic group'), omitted: 1),
            201,
          );
        });
      await h.boot();
      await pumpScreen(tester, h, const NewConversationScreen());
      await enterSearch(tester, 'candidate');
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(CheckboxListTile, 'First candidate'),
      );
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(CheckboxListTile, 'Second candidate'),
      );
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byType(TextField).last,
        'New synthetic group',
      );
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(
          FilledButton,
          (await english()).communityCreateSubmit,
        ),
      );
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', createRoute), hasLength(1));
      expect(find.text('route:/messages/$group'), findsOneWidget);
    },
  );

  testWidgets(
    'Add people route adds to exact existing group rather than creating a new thread',
    (tester) async {
      final h = fixture();
      final participants = [
        member('u-me', 'Fixture owner', admin: true),
        member(personA, 'Existing person'),
      ];
      h.backend
        ..on('GET', groupRoute, (_) => view(participants: participants))
        ..on(
          'GET',
          suggest,
          (_) => [
            hit(personA, 'Existing person'),
            hit(personB, 'New synthetic person'),
          ],
        )
        ..on('POST', addRoute, (request) {
          expect(jsonDecode(request.body), {
            'memberIds': [personB],
          });
          participants.add(member(personB, 'New synthetic person'));
          return receipt(view(participants: participants));
        });
      tester.view.physicalSize = const Size(900, 1200);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await bootApp(tester, h);
      GoRouter.of(
        tester.element(find.byType(HomeShell)),
      ).push('/messages/$group/details');
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.byType(GroupDetailsScreen), findsOneWidget);
      await tester.ensureVisible(find.text(words.messagesAddPeople));
      await tester.tap(find.text(words.messagesAddPeople));
      await tester.pumpAndSettle();
      expect(find.byType(NewConversationScreen), findsOneWidget);
      await enterSearch(tester, 'person');
      await tester.pumpAndSettle();
      expect(
        find.widgetWithText(CheckboxListTile, 'Existing person'),
        findsNothing,
      );
      await tester.tap(
        find.widgetWithText(CheckboxListTile, 'New synthetic person'),
      );
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(FilledButton, words.messagesAddPeople),
      );
      await tester.pumpAndSettle();
      expect(find.byType(GroupDetailsScreen), findsOneWidget);
      expect(find.text('New synthetic person'), findsOneWidget);
      expect(h.backend.calls('POST', addRoute), hasLength(1));
      expect(h.backend.calls('POST', createRoute), isEmpty);
    },
  );

  testWidgets(
    'incoming direct request details show own request tray, not private member controls',
    (tester) async {
      final h = fixture();
      h.backend.on(
        'GET',
        groupRoute,
        (_) => view(type: 'DIRECT', role: 'MEMBER', incoming: true),
      );
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const GroupDetailsScreen(conversationId: group),
      );
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(words.messagesRequestExplainer), findsOneWidget);
      expect(find.text('Existing person'), findsNothing);
      expect(find.byType(SwitchListTile), findsNothing);
      await tester.tap(
        find.widgetWithText(FilledButton, words.messagesRequests),
      );
      await tester.pumpAndSettle();
      expect(find.text('route:/messages/requests'), findsOneWidget);
    },
  );

  testWidgets(
    'group mute uses explicit finite until and null unmute; owner replacement hides member details',
    (tester) async {
      final h = fixture();
      DateTime? until;
      h.backend
        ..on('GET', groupRoute, (_) => view(mutedUntil: until))
        ..on('PATCH', '$groupRoute/mute', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body.keys, ['until']);
          until = body['until'] == null
              ? null
              : DateTime.parse(body['until'] as String);
          return view(mutedUntil: until);
        });
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const GroupDetailsScreen(conversationId: group),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.text(words.groupMuteDurationTitle), findsOneWidget);
      await tester.tap(find.text(words.groupMuteAnHour));
      await tester.pumpAndSettle();
      expect(until, isNotNull);
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isTrue,
      );
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(until, isNull);
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse,
      );
      expect(h.backend.calls('PATCH', '$groupRoute/mute'), hasLength(2));
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.text('Existing person'), findsNothing);
      expect(find.byType(SwitchListTile), findsNothing);
    },
  );
  testWidgets(
    'retired member removal dialog cannot dispatch an old group mutation',
    (tester) async {
      final h = fixture();
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const GroupDetailsScreen(conversationId: group),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.text('Existing person'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(words.groupDetailsRemoveFromGroup));
      await tester.pumpAndSettle();
      expect(
        find.text(words.communityMembersRemoveTitle('Existing person')),
        findsOneWidget,
      );
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(
        find.text(words.communityMembersRemoveTitle('Existing person')),
        findsNothing,
      );
      expect(find.widgetWithText(TextButton, words.actionRemove), findsNothing);
      expect(h.backend.calls('DELETE', '$addRoute/$personA'), isEmpty);
    },
  );

  testWidgets(
    'rename requires exact receipt and retains the same conversation identity',
    (tester) async {
      final h = fixture();
      var title = 'Synthetic group';
      h.backend
        ..on('GET', groupRoute, (_) => view(title: title))
        ..on('PATCH', groupRoute, (request) {
          final body = jsonDecode(request.body);
          expect(body, {'title': 'Renamed synthetic group'});
          title = body['title'] as String;
          return view(title: title);
        });
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const GroupDetailsScreen(conversationId: group),
      );
      await tester.pumpAndSettle();
      final words = await english();
      await tester.tap(find.byTooltip(words.groupDetailsRename));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byType(TextFormField),
        'Renamed synthetic group',
      );
      await tester.tap(find.widgetWithText(TextButton, words.actionSave));
      await tester.pumpAndSettle();
      expect(h.backend.calls('PATCH', groupRoute), hasLength(1));
      expect(find.text(words.groupDetailsRenamed), findsOneWidget);
    },
  );

  testWidgets('non-admin cannot access add mode through a direct route', (
    tester,
  ) async {
    final h = fixture();
    h.backend.on('GET', groupRoute, (_) => view(role: 'MEMBER'));
    await h.boot();
    await pumpScreen(
      tester,
      h,
      const NewConversationScreen(addToConversationId: group),
    );
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsNothing);
    expect(h.backend.calls('GET', suggest), isEmpty);
    expect(h.backend.calls('POST', addRoute), isEmpty);
  });

  testWidgets(
    'held direct-open receipt cannot navigate replacement owner to previous conversation',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', suggest, (_) => [hit(personB, 'Synthetic selected')])
        ..on('POST', directRoute, (_) => held.future);
      await h.boot();
      await pumpScreen(tester, h, const NewConversationScreen());
      await enterSearch(tester, 'selected');
      await tester.pumpAndSettle();
      await tester.tap(find.byType(CheckboxListTile));
      await tester.pumpAndSettle();
      await tester.tap(
        find.widgetWithText(
          FilledButton,
          (await english()).newConversationStart,
        ),
      );
      await tester.pump();
      expect(h.backend.calls('POST', directRoute), hasLength(1));
      await replaceOwner(h);
      held.complete(
        view(
          type: 'DIRECT',
          participants: [
            member('u-me', 'Fixture owner'),
            member(personB, 'Synthetic selected'),
          ],
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('route:/messages/$group'), findsNothing);
      expect(find.text('Synthetic selected'), findsNothing);
    },
  );
  testWidgets(
    'partial group details receipt cannot authorize private member controls',
    (tester) async {
      final h = fixture();
      h.backend.on('GET', groupRoute, (_) => FakeBackend.json(view(), 206));
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const GroupDetailsScreen(conversationId: group),
      );
      await tester.pumpAndSettle();
      expect(find.text('Existing person'), findsNothing);
      expect(find.byType(SwitchListTile), findsNothing);
      expect(h.backend.calls('GET', groupRoute), hasLength(1));
    },
  );
}
