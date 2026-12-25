import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/own_list_screen.dart';
import 'package:nexora_mobile/src/features/settings/settings_screen.dart';
import 'package:nexora_mobile/src/models/own_lists.dart';
import 'package:nexora_mobile/src/theme/theme.dart';

import 'support/harness.dart';

const _muted = '/api/v1/graph/mutes';
const _restricted = '/api/v1/graph/restrictions';
const _maskedId = '23456789-1234-1234-1234-000000000001';

Future<void> _open(WidgetTester tester, TestHarness h) async {
  await bootApp(tester, h);
  final shell = tester.element(find.byType(HomeShell));
  GoRouter.of(shell).push('/settings');
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
  expect(find.byType(SettingsScreen), findsOneWidget);
}

Future<void> _tapHubRow(WidgetTester tester, String label) async {
  final hub = find.byType(SettingsScreen);
  final list = find.descendant(
    of: find.byKey(const Key('settings-hub-list')),
    matching: find.byType(Scrollable),
  );
  final text = find.descendant(of: hub, matching: find.text(label));
  final position = tester.state<ScrollableState>(list).position;
  for (var n = 0; n < 28 && text.hitTestable().evaluate().isEmpty; n++) {
    final next = (position.pixels + 165)
        .clamp(0.0, position.maxScrollExtent)
        .toDouble();
    if (next == position.pixels) break;
    position.jumpTo(next);
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  }
  await tester.ensureVisible(text);
  await tester.pumpAndSettle();
  final target = text.hitTestable();
  expect(target, findsOneWidget);
  final tile = find.ancestor(of: target, matching: find.byType(ListTile));
  expect(tile, findsOneWidget);
  final rowContext = tester.element(tile);
  final surface = rowContext.findAncestorWidgetOfExactType<Material>();
  expect(surface?.type, MaterialType.transparency);
  final decorated = find.ancestor(
    of: find.byWidget(surface!),
    matching: find.byWidgetPredicate(
      (widget) =>
          widget is DecoratedBox &&
          widget.decoration is BoxDecoration &&
          (widget.decoration as BoxDecoration).color ==
              rowContext.colors.surface &&
          (widget.decoration as BoxDecoration).border != null,
    ),
  );
  expect(decorated, findsWidgets);
  await tester.tap(target);
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
}

void _noPrivateMutation(TestHarness h) {
  expect(
    h.backend.requests.where(
      (r) =>
          r.method != 'GET' &&
          (r.url.path.startsWith('/api/v1/graph/') ||
              r.url.path.startsWith('/api/v1/auth/')),
    ),
    isEmpty,
  );
}

void main() {
  testWidgets(
    'hub tile opens the caller’s existing muted list and retains masking',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _muted,
        (_) => [
          {
            'userId': _maskedId,
            'since': '2026-12-10T08:00:00.123456Z',
            'scope': 'FEED',
          },
        ],
      );
      await _open(tester, h);
      final words = await english();
      expect(h.backend.calls('GET', _muted), isEmpty);
      await _tapHubRow(tester, words.settingsMutedAccounts);
      expect(
        tester.widget<OwnListScreen>(find.byType(OwnListScreen)).kind,
        OwnListKind.muted,
      );
      expect(find.text(words.ownListUnavailable), findsOneWidget);
      expect(find.textContaining(_maskedId), findsNothing);
      final masked = find.byKey(const Key('own-list-$_maskedId'));
      expect(tester.widget<ListTile>(masked).onTap, isNull);
      expect(h.backend.calls('GET', _muted), hasLength(1));
      expect(h.backend.calls('GET', _restricted), isEmpty);
      _noPrivateMutation(h);
    },
  );

  testWidgets(
    'the adjacent restricted row still opens the same list without reading mutes',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', _restricted, (_) => <Object>[]);
      await _open(tester, h);
      final words = await english();
      await _tapHubRow(tester, words.settingsRestrictedAccounts);
      expect(
        tester.widget<OwnListScreen>(find.byType(OwnListScreen)).kind,
        OwnListKind.restricted,
      );
      expect(find.text(words.restrictedAccountsEmptyTitle), findsOneWidget);
      expect(h.backend.calls('GET', _restricted), hasLength(1));
      expect(h.backend.calls('GET', _muted), isEmpty);
      _noPrivateMutation(h);
    },
  );

  testWidgets(
    'the existing sign-out row opens its confirmation and Cancel changes nothing',
    (tester) async {
      final h = TestHarness();
      await _open(tester, h);
      final words = await english();
      await _tapHubRow(tester, words.actionSignOut);
      expect(find.text(words.settingsHubSignOutTitle), findsOneWidget);
      await tester.tap(find.text(words.actionCancel).hitTestable());
      await tester.pumpAndSettle();
      expect(find.byType(SettingsScreen), findsOneWidget);
      expect(find.text(words.settingsHubSignOutTitle), findsNothing);
      expect(tester.takeException(), isNull);
      expect(h.backend.calls('GET', _muted), isEmpty);
      _noPrivateMutation(h);
    },
  );
}
