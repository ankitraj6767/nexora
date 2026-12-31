import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/accessibility_screen.dart';
import 'package:nexora_mobile/src/features/settings/data_saver_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';

import 'support/harness.dart';

Future<void> _open(WidgetTester tester, TestHarness h, String path) async {
  await bootApp(tester, h);
  await tester.pumpAndSettle();
  GoRouter.of(tester.element(find.byType(HomeShell))).push(path);
  await tester.pumpAndSettle();
  expect(tester.takeException(), isNull);
}

void main() {
  testWidgets(
    'data saver controls are visible and selectable without API calls',
    (tester) async {
      final h = TestHarness();
      await _open(tester, h, '/settings/data-saver');
      expect(find.byType(DataSaverScreen), findsOneWidget);
      final words = L10n.of(tester.element(find.byType(DataSaverScreen)));
      final before = h.backend.requests.length;
      Finder option(String label) =>
          find.widgetWithText(RadioListTile<DataSaverMode>, label);
      DataSaverMode? selected() => tester
          .widget<RadioGroup<DataSaverMode>>(
            find.byType(RadioGroup<DataSaverMode>),
          )
          .groupValue;
      expect(selected(), DataSaverMode.cellular);
      for (final (label, mode, active) in [
        (words.dataSaverAlways, DataSaverMode.always, true),
        (words.dataSaverOff, DataSaverMode.off, false),
        (words.dataSaverCellular, DataSaverMode.cellular, false),
      ]) {
        final tile = option(label);
        await tester.ensureVisible(tile);
        await tester.pumpAndSettle();
        expect(tile.hitTestable(), findsOneWidget);
        expect(
          tester.element(tile).findAncestorWidgetOfExactType<Material>()?.type,
          MaterialType.transparency,
        );
        await tester.tap(tile);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(selected(), mode);
        expect(h.services.settings.dataSaver, mode);
        expect(h.services.dataSaver.active, active);
        expect(await h.services.store.readDataSaver(), mode.name);
      }
      expect(h.backend.requests, hasLength(before));
    },
  );

  testWidgets(
    'reduce motion control works and persists at a small Arabic RTL viewport',
    (tester) async {
      tester.view.physicalSize = const Size(320, 480);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final h = TestHarness();
      await h.services.store.writeLocale('ar');
      await _open(tester, h, '/settings/accessibility');
      final screen = find.byType(AccessibilityScreen);
      expect(screen, findsOneWidget);
      final words = L10n.of(tester.element(screen));
      expect(Directionality.of(tester.element(screen)), TextDirection.rtl);
      final before = h.backend.requests.length;
      final toggle = find.widgetWithText(
        SwitchListTile,
        words.settingsReduceMotion,
      );
      await tester.scrollUntilVisible(toggle, 100);
      await tester.pumpAndSettle();
      expect(toggle.hitTestable(), findsOneWidget);
      expect(
        tester.element(toggle).findAncestorWidgetOfExactType<Material>()?.type,
        MaterialType.transparency,
      );
      expect(tester.widget<SwitchListTile>(toggle).value, isFalse);
      for (final value in [true, false]) {
        await tester.tap(toggle);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(tester.widget<SwitchListTile>(toggle).value, value);
        expect(h.services.settings.reduceMotion, value);
        expect(await h.services.store.readReduceMotion(), value);
      }
      expect(h.backend.requests, hasLength(before));
    },
  );
}
