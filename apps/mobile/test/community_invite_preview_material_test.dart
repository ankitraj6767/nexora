import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/features/communities/community_invites_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';

import 'community_invite_native_contract_test.dart' as invite_fixture;
import 'community_shell_report_receipt_test.dart' as detail_fixture;
import 'support/harness.dart';

const tray = '/api/v1/communities/invites';
const target = '/api/v1/communities/${invite_fixture.communityId}';

Future<void> _open(WidgetTester tester, TestHarness h) async {
  await bootApp(tester, h);
  await tester.pumpAndSettle();
  GoRouter.of(
    tester.element(find.byType(HomeShell)),
  ).push('/communities/invites');
  await tester.pumpAndSettle();
  expect(find.byType(CommunityInvitesScreen), findsOneWidget);
  expect(tester.takeException(), isNull);
}

void main() {
  for (final visibility in ['PUBLIC', 'RESTRICTED']) {
    testWidgets(
      'current $visibility invitation preview paints and opens its existing community route only on explicit tap',
      (tester) async {
        final h = TestHarness();
        const title = 'Synthetic invitation preview';
        h.backend
          ..on(
            'GET',
            tray,
            (_) => [
              {
                ...invite_fixture.invite(name: title),
                'communityVisibility': visibility,
              },
            ],
          )
          ..on(
            'GET',
            '/api/v1/communities/join-requests/mine',
            (_) => <Object>[],
          )
          ..on(
            'GET',
            target,
            (_) => detail_fixture.shell(
              target: invite_fixture.communityId,
              visibility: visibility,
              canRead: visibility == 'PUBLIC',
              name: title,
            ),
          )
          ..on('GET', '$target/rules', (_) => <Object>[])
          ..on('GET', '$target/pins', (_) => <Object>[])
          ..on('GET', '$target/announcements', (_) => <Object>[])
          ..on('GET', '$target/events', (_) => <Object>[])
          ..on(
            'GET',
            '/api/v1/posts/community/${invite_fixture.communityId}/page',
            (_) => detail_fixture.timelinePage([]),
          );
        await _open(tester, h);
        expect(h.backend.calls('GET', target), isEmpty);
        final tile = find.widgetWithText(ListTile, title);
        expect(tile, findsOneWidget);
        expect(tester.widget<ListTile>(tile).onTap, isNotNull);
        expect(
          tester.element(tile).findAncestorWidgetOfExactType<Material>()?.type,
          MaterialType.transparency,
        );
        await tester.tap(find.text(title));
        await tester.pumpAndSettle();
        expect(find.byType(CommunityDetailScreen), findsOneWidget);
        expect(
          tester
              .widget<CommunityDetailScreen>(find.byType(CommunityDetailScreen))
              .communityId,
          invite_fixture.communityId,
        );
        expect(h.backend.calls('GET', target), hasLength(1));
        expect(h.backend.calls('POST', '$tray/*/*'), isEmpty);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets(
    'private invite row has no preview and does not read the target',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', tray, (_) => [invite_fixture.invite()])
        ..on(
          'GET',
          '/api/v1/communities/join-requests/mine',
          (_) => <Object>[],
        );
      await _open(tester, h);
      final tile = find.widgetWithText(ListTile, 'Private fixture community');
      expect(tile, findsOneWidget);
      expect(tester.widget<ListTile>(tile).onTap, isNull);
      await tester.tap(find.text('Private fixture community'));
      await tester.pumpAndSettle();
      expect(find.byType(CommunityInvitesScreen), findsOneWidget);
      expect(h.backend.calls('GET', target), isEmpty);
      expect(h.backend.calls('POST', '$tray/*/*'), isEmpty);
      expect(tester.takeException(), isNull);
    },
  );
}
