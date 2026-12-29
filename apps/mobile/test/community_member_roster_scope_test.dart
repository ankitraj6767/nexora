import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_members_screen.dart';
import 'package:nexora_mobile/src/core/token_store.dart';

import 'community_settings_receipt_scope_test.dart' show ownerShell;
import 'community_shell_report_receipt_test.dart'
    show id, path, fixture, switchOwner;
import 'support/harness.dart';

const members = '$path/members', ban = '$path/bans';
const userId = '00000000-0000-4000-8000-000000000951',
    otherUser = '00000000-0000-4000-8000-000000000952';
Map<String, Object?> member({
  String user = userId,
  String? handle = 'synthetic-member',
  String? name = 'Synthetic member',
  String role = 'MEMBER',
}) => {
  'userId': user,
  'handle': handle,
  'displayName': name,
  'role': role,
  'joinedAt': '2026-12-01T00:00:00Z',
};
Map<String, Object?> page({List<Object> items = const [], String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': 998,
};
Future<TestHarness> roster({String role = 'OWNER', List<Object>? rows}) async {
  final h = await fixture(current: ownerShell(role: role));
  h.backend.on('GET', members, (_) => page(items: rows ?? [member()]));
  return h;
}

Future<void> open(WidgetTester t, TestHarness h) async {
  await pumpScreen(t, h, const CommunityMembersScreen(communityId: id));
  await t.pumpAndSettle();
}

Future<void> menu(WidgetTester t, String name) async {
  await t.tap(find.text(name));
  await t.pumpAndSettle();
}

Future<void> selectAction(WidgetTester t, String label) async {
  await t.tap(find.text(label));
  await t.pumpAndSettle();
}

Future<void> confirm(WidgetTester t, String label) async {
  await t.tap(
    find.descendant(
      of: find.byType(AlertDialog),
      matching: find.widgetWithText(FilledButton, label),
    ),
  );
  await t.pumpAndSettle();
}

void main() {
  test(
    'actual Page ids and closed roles, hidden total discarded, exact native204 identifiers',
    () async {
      final h = await roster();
      final p = await h.services.communities.membersExact(id);
      expect(p.items.single.userId, userId);
      expect(p.totalCount, isNull);
      h.backend.on('GET', members, (_) => page(items: [member(role: 'ADMIN')]));
      await expectLater(
        h.services.communities.membersExact(id),
        throwsFormatException,
      );
      h.backend.on(
        'GET',
        members,
        (_) => page(items: [member(handle: null, name: null)]),
      );
      expect(
        (await h.services.communities.membersExact(id)).items.single.handle,
        isNull,
      );
      h.backend.on('PUT', '$members/$userId/role', (r) {
        expect(jsonDecode(r.body), {'role': 'MODERATOR'});
        expect(r.followRedirects, isFalse);
        return http.Response('', 204);
      });
      await h.services.communities.setMemberRoleExact(id, userId, 'MODERATOR');
      await expectLater(
        h.services.communities.setMemberRoleExact(id, userId, 'ADMIN'),
        throwsFormatException,
      );
      h.backend.on(
        'PUT',
        '$members/$userId/role',
        (_) => http.Response('{}', 204),
      );
      await expectLater(
        h.services.communities.setMemberRoleExact(id, userId, 'MEMBER'),
        throwsA(anything),
      );
      h.backend.on('DELETE', '$members/$userId', (_) => http.Response('', 204));
      await h.services.communities.removeMemberExact(id, userId);
      h.backend.on('POST', ban, (r) {
        expect(jsonDecode(r.body), {'userId': userId});
        return http.Response('', 204);
      });
      await h.services.communities.banMemberExact(id, userId);
    },
  );
  testWidgets(
    'search filters only loaded member names and handles with no API request',
    (t) async {
      final h = await roster(
        rows: [
          member(),
          member(
            user: otherUser,
            name: 'Other display',
            handle: 'other-handle',
          ),
        ],
      );
      await open(t, h);
      final l = await english();
      final input = find.byKey(const Key('community-member-search'));
      expect(find.text(l.communityMembersSearchLoaded), findsOneWidget);
      final calls = h.backend.calls('GET', members).length;
      await t.enterText(input, 'OTHER DISPLAY');
      await t.pumpAndSettle();
      expect(find.text('Other display'), findsOneWidget);
      expect(find.text('Synthetic member'), findsNothing);
      await t.enterText(input, '@synthetic-member');
      await t.pumpAndSettle();
      expect(find.text('Synthetic member'), findsOneWidget);
      expect(find.text('Other display'), findsNothing);
      await t.tap(find.byTooltip(l.messagesSearchClear));
      await t.pumpAndSettle();
      expect(find.text('Synthetic member'), findsOneWidget);
      expect(find.text('Other display'), findsOneWidget);
      expect(h.backend.calls('GET', members), hasLength(calls));
    },
  );

  testWidgets(
    'no loaded match keeps continuation; later matches retain existing row action',
    (t) async {
      final h = await roster();
      h.backend.on('GET', members, (r) {
        final params = r.url.queryParameters;
        expect(params.containsKey('q'), isFalse);
        if (params['cursor'] == null) {
          return page(items: [member()], next: 'opaque-member-cursor');
        }
        expect(params['cursor'], 'opaque-member-cursor');
        return page(
          items: [
            member(
              user: otherUser,
              name: 'Late result',
              handle: 'later-handle',
            ),
          ],
        );
      });
      await open(t, h);
      final l = await english();
      await t.enterText(
        find.byKey(const Key('community-member-search')),
        'later',
      );
      await t.pumpAndSettle();
      expect(find.text(l.communityMembersNoLoadedMatches), findsOneWidget);
      expect(find.text(l.communityMembersEmptyTitle), findsNothing);
      expect(find.text('Synthetic member'), findsNothing);
      await t.tap(find.text(l.communityMembersLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Late result'), findsOneWidget);
      expect(find.text(l.communityMembersNoLoadedMatches), findsNothing);
      await menu(t, 'Late result');
      expect(find.text(l.communityMembersViewProfile), findsOneWidget);
      expect(find.text(l.communityMembersMakeModerator), findsOneWidget);
      expect(h.backend.calls('PUT', '$members/$otherUser/role'), isEmpty);
    },
  );

  testWidgets(
    'owner role change exact current userId, supported role only, refreshed roster',
    (t) async {
      final h = await roster();
      h.backend.on('PUT', '$members/$userId/role', (r) {
        expect(jsonDecode(r.body), {'role': 'MODERATOR'});
        h.backend.on(
          'GET',
          members,
          (_) => page(items: [member(role: 'MODERATOR')]),
        );
        return http.Response('', 204);
      });
      await open(t, h);
      final l = await english();
      await menu(t, 'Synthetic member');
      expect(find.text(l.communityMembersMakeAdmin), findsNothing);
      await selectAction(t, l.communityMembersMakeModerator);
      expect(
        find.text(l.communityMembersRoleChangeConfirm('Synthetic member')),
        findsOneWidget,
      );
      expect(h.backend.calls('PUT', '$members/$userId/role'), isEmpty);
      await confirm(t, l.actionConfirm);
      expect(h.backend.calls('PUT', '$members/$userId/role'), hasLength(1));
      expect(find.text(l.communityMembersRoleModerator), findsOneWidget);
    },
  );
  testWidgets(
    'moderator cannot act on peer or owner; no unsupported promotion',
    (t) async {
      final h = await roster(
        role: 'MODERATOR',
        rows: [
          member(role: 'MODERATOR'),
          member(
            user: otherUser,
            role: 'OWNER',
            handle: 'synthetic-owner',
            name: 'Synthetic owner',
          ),
        ],
      );
      await open(t, h);
      final l = await english();
      await menu(t, 'Synthetic member');
      expect(find.text(l.communityMembersRemove), findsNothing);
      expect(find.text(l.communityMembersBan), findsNothing);
      expect(find.text(l.communityMembersMakeModerator), findsNothing);
      expect(find.text(l.communityMembersMakeAdmin), findsNothing);
    },
  );
  testWidgets(
    'empty signed continuation not terminal; selected later-page removal exact origin',
    (t) async {
      final h = await roster();
      h.backend.on(
        'GET',
        members,
        (r) => r.url.queryParameters['cursor'] == null
            ? page(next: 'signed-next')
            : page(items: [member()]),
      );
      h.backend.on('DELETE', '$members/$userId', (_) {
        h.backend.on('GET', members, (_) => page());
        return http.Response('', 204);
      });
      await open(t, h);
      final l = await english();
      expect(find.text(l.communityMembersEmptyTitle), findsNothing);
      await t.tap(find.text(l.communityMembersLoadMore));
      await t.pumpAndSettle();
      expect(find.text('Synthetic member'), findsOneWidget);
      expect(find.textContaining('998'), findsNothing);
      await menu(t, 'Synthetic member');
      await selectAction(t, l.communityMembersRemove);
      await confirm(t, l.actionRemove);
      expect(h.backend.calls('DELETE', '$members/$userId'), hasLength(1));
      expect(
        h.backend
            .calls('GET', members)
            .any((r) => r.url.queryParameters['cursor'] == 'signed-next'),
        isTrue,
      );
      expect(find.text(l.communityMembersEmptyTitle), findsOneWidget);
    },
  );
  testWidgets(
    'ambiguous ban receipt requires review and never sends again automatically',
    (t) async {
      final h = await roster();
      h.backend.on('POST', ban, (r) {
        expect(jsonDecode(r.body), {'userId': userId});
        return http.Response('{}', 200);
      });
      await open(t, h);
      final l = await english();
      await menu(t, 'Synthetic member');
      await selectAction(t, l.communityMembersBan);
      await confirm(t, l.communityMembersBan);
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(find.text(l.actionDone), findsNothing);
      await t.tap(find.text(l.actionRetry));
      await t.pumpAndSettle();
      expect(h.backend.calls('POST', ban), hasLength(1));
    },
  );
  testWidgets(
    'changed selected member role before dispatch requires read-only review',
    (t) async {
      final h = await roster();
      await open(t, h);
      final l = await english();
      await menu(t, 'Synthetic member');
      await selectAction(t, l.communityMembersMakeModerator);
      h.backend.on(
        'GET',
        members,
        (_) => page(items: [member(role: 'MODERATOR')]),
      );
      await confirm(t, l.actionConfirm);
      expect(find.text(l.communitySettingsReviewTitle), findsOneWidget);
      expect(h.backend.calls('PUT', '$members/$userId/role'), isEmpty);
    },
  );
  testWidgets(
    'owner switch retires selected member confirmation without dispatch',
    (t) async {
      final h = await roster();
      await open(t, h);
      final l = await english();
      await menu(t, 'Synthetic member');
      await selectAction(t, l.communityMembersBan);
      expect(
        find.text(l.communityMembersBanTitle('Synthetic member')),
        findsOneWidget,
      );
      await switchOwner(h);
      await t.pumpAndSettle();
      expect(
        find.text(l.communityMembersBanTitle('Synthetic member')),
        findsNothing,
      );
      expect(
        find.widgetWithText(FilledButton, l.communityMembersBan),
        findsNothing,
      );
      expect(h.backend.calls('POST', ban), isEmpty);
    },
  );
  testWidgets('late old scope roster never displayed', (t) async {
    final h = await roster(), pending = Completer<Object?>();
    h.backend.on('GET', members, (_) => pending.future);
    await pumpScreen(t, h, const CommunityMembersScreen(communityId: id));
    await t.pump();
    await switchOwner(h);
    pending.complete(page(items: [member()]));
    await t.pumpAndSettle();
    final l = await english();
    expect(find.text('Synthetic member'), findsNothing);
    expect(find.text(l.communitySettingsUnavailableTitle), findsOneWidget);
  });
  testWidgets(
    'unidentified roster row displays neutral label without raw UUID or mutation',
    (t) async {
      final h = await roster(rows: [member(handle: null, name: null)]);
      await open(t, h);
      final l = await english();
      expect(find.text(l.communityMembersNeutral), findsOneWidget);
      expect(find.textContaining(userId), findsNothing);
      final tile = t.widget<ListTile>(
        find.widgetWithText(ListTile, l.communityMembersNeutral),
      );
      expect(tile.onTap, isNull);
    },
  );

  testWidgets('same owner replacement credentials retire prior roster modal', (
    t,
  ) async {
    final h = await roster();
    await open(t, h);
    final l = await english();
    await menu(t, 'Synthetic member');
    await selectAction(t, l.communityMembersMakeModerator);
    expect(find.text('@synthetic-member'), findsWidgets);
    await h.services.api.setTokens(
      const TokenPair(
        accessToken: 'fixture-replacement',
        refreshToken: 'fixture-replacement-refresh',
      ),
    );
    await h.services.session.refreshProfile();
    await t.pumpAndSettle();
    expect(find.widgetWithText(FilledButton, l.actionConfirm), findsNothing);
    expect(
      find.text(l.communityMembersRoleChangeConfirm('Synthetic member')),
      findsNothing,
    );
    expect(h.backend.calls('PUT', '$members/$userId/role'), isEmpty);
  });
}
