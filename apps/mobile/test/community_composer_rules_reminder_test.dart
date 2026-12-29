import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/communities/community_detail_screen.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/models/community.dart';

import 'community_shell_report_receipt_test.dart' show id, fixture, path, shell;
import 'support/harness.dart';

const rulePath = '$path/rules';

Future<void> openCommunity(WidgetTester t, TestHarness h) async {
  await bootApp(t, h);
  final router = GoRouter.of(t.element(find.byType(HomeShell)));
  router.push('/c/$id');
  await t.pumpAndSettle();
  expect(find.byType(CommunityDetailScreen), findsOneWidget);
}

Future<void> openComposer(WidgetTester t) async {
  final l = await english();
  await t.tap(find.byTooltip(l.navCreate));
  await t.pumpAndSettle();
  expect(find.byType(ComposerScreen), findsOneWidget);
}

void main() {
  test('snapshot copies the exact selected community rules', () {
    final source = [
      const CommunityRule(id: 'rule', position: 3, title: 'Synthetic rule'),
    ];
    final snapshot = CommunityComposerRulesSnapshot(id, source);
    source.clear();
    expect(snapshot.communityId, id);
    expect(snapshot.rules.single.title, 'Synthetic rule');
    expect(() => snapshot.rules.clear(), throwsUnsupportedError);
  });

  testWidgets(
    'actual entry route renders existing snapshot without extra read',
    (t) async {
      final h = await fixture(current: shell(role: 'MEMBER'));
      await openCommunity(t, h);
      expect(h.backend.calls('GET', rulePath), hasLength(1));
      final l = await english();
      await openComposer(t);
      expect(find.text(l.composerCommunityRulesLoaded), findsOneWidget);
      await t.tap(find.byKey(const Key('composer-community-rules')));
      await t.pumpAndSettle();
      final composer = find.byType(ComposerScreen);
      expect(
        find.descendant(of: composer, matching: find.text('Actual rule')),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: composer,
          matching: find.text('Actual rule details'),
        ),
        findsOneWidget,
      );
      expect(h.backend.calls('GET', rulePath), hasLength(1));
      expect(h.backend.calls('POST', '/api/v1/posts'), isEmpty);
    },
  );

  for (final unavailable in [false, true]) {
    testWidgets(
      'known empty and unavailable remain distinct: unavailable=$unavailable',
      (t) async {
        final h = await fixture(current: shell(role: 'MEMBER'));
        h.backend.on(
          'GET',
          rulePath,
          (_) => unavailable ? http.Response('{}', 503) : <Object>[],
        );
        await openCommunity(t, h);
        await openComposer(t);
        final l = await english();
        expect(
          find.text(
            unavailable
                ? l.composerCommunityRulesUnavailable
                : l.composerCommunityRulesEmpty,
          ),
          findsOneWidget,
        );
        expect(
          find.text(
            unavailable
                ? l.composerCommunityRulesEmpty
                : l.composerCommunityRulesUnavailable,
          ),
          findsNothing,
        );
        expect(h.backend.calls('GET', rulePath), hasLength(1));
      },
    );
  }

  testWidgets('direct community composer has no invented rules or new read', (
    t,
  ) async {
    final h = await fixture(current: shell(role: 'MEMBER'));
    await bootApp(t, h);
    final router = GoRouter.of(t.element(find.byType(HomeShell)));
    router.push(
      '/compose',
      extra: {'communityId': id, 'communityName': 'Synthetic community'},
    );
    await t.pumpAndSettle();
    final l = await english();
    expect(find.text(l.composerCommunityRulesUnavailable), findsOneWidget);
    expect(h.backend.calls('GET', rulePath), isEmpty);
  });
}
