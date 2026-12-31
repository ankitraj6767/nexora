import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/appearance_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';

import 'support/harness.dart';

Future<void> openAppearance(WidgetTester tester, TestHarness h) async {
  await bootApp(tester, h);
  await tester.pumpAndSettle();
  GoRouter.of(
    tester.element(find.byType(HomeShell)),
  ).push('/settings/appearance');
  await tester.pumpAndSettle();
  expect(find.byType(AppearanceScreen), findsOneWidget);
  expect(tester.takeException(), isNull);
}

String? selectedLanguage(WidgetTester tester) => tester
    .widget<RadioGroup<String>>(find.byType(RadioGroup<String>))
    .groupValue;

void main() {
  testWidgets(
    'device language Arabic is selectable, RTL, persisted, and resettable without an API call',
    (tester) async {
      tester.binding.platformDispatcher.localeTestValue = const Locale('en');
      addTearDown(tester.binding.platformDispatcher.clearLocaleTestValue);
      final h = TestHarness();
      await openAppearance(tester, h);
      final en = await english();
      final ar = await L10n.delegate.load(const Locale('ar'));
      final screen = find.byType(AppearanceScreen);
      final requests = h.backend.requests.length;
      expect(find.text(en.settingsAppearance), findsWidgets);
      expect(selectedLanguage(tester), '__system__');

      final arabic = find.widgetWithText(RadioListTile<String>, 'العربية');
      await tester.ensureVisible(arabic);
      await tester.tap(arabic);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(selectedLanguage(tester), 'ar');
      expect(h.services.settings.locale, const Locale('ar'));
      expect(await h.services.store.readLocale(), 'ar');
      final restored = SettingsController(h.services.store);
      addTearDown(restored.dispose);
      await restored.load();
      expect(restored.locale, const Locale('ar'));
      expect(find.text(ar.settingsAppearance), findsWidgets);
      expect(Directionality.of(tester.element(screen)), TextDirection.rtl);

      final system = find.widgetWithText(
        RadioListTile<String>,
        ar.settingsLanguageSystem,
      );
      await tester.ensureVisible(system);
      await tester.tap(system);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(selectedLanguage(tester), '__system__');
      expect(h.services.settings.locale, isNull);
      expect(await h.services.store.readLocale(), isNull);
      await restored.load();
      expect(restored.locale, isNull);
      expect(find.text(en.settingsAppearance), findsWidgets);
      expect(Directionality.of(tester.element(screen)), TextDirection.ltr);
      expect(h.backend.requests, hasLength(requests));
    },
  );

  testWidgets(
    'restored Arabic has its own visible selected radio at a small viewport',
    (tester) async {
      tester.binding.platformDispatcher.localeTestValue = const Locale('en');
      addTearDown(tester.binding.platformDispatcher.clearLocaleTestValue);
      tester.view.physicalSize = const Size(320, 480);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final h = TestHarness();
      await h.services.store.writeLocale('ar');
      await openAppearance(tester, h);
      final requests = h.backend.requests.length;
      final arabic = find.widgetWithText(RadioListTile<String>, 'العربية');
      await tester.ensureVisible(arabic);
      await tester.pumpAndSettle();
      expect(arabic.hitTestable(), findsOneWidget);
      expect(tester.widget<RadioListTile<String>>(arabic).value, 'ar');
      expect(selectedLanguage(tester), 'ar');
      expect(Directionality.of(tester.element(arabic)), TextDirection.rtl);
      expect(tester.takeException(), isNull);
      expect(h.backend.requests, hasLength(requests));
    },
  );
  testWidgets(
    'existing theme and English/Hindi choices still work on the device',
    (tester) async {
      tester.binding.platformDispatcher.localeTestValue = const Locale('en');
      addTearDown(tester.binding.platformDispatcher.clearLocaleTestValue);
      final h = TestHarness();
      await openAppearance(tester, h);
      final en = await english();
      final requests = h.backend.requests.length;
      final dark = find.widgetWithText(
        RadioListTile<ThemeMode>,
        en.settingsAppearanceDark,
      );
      await tester.ensureVisible(dark);
      await tester.tap(dark);
      await tester.pumpAndSettle();
      expect(h.services.settings.themeMode, ThemeMode.dark);
      expect(
        tester
            .widget<RadioGroup<ThemeMode>>(find.byType(RadioGroup<ThemeMode>))
            .groupValue,
        ThemeMode.dark,
      );
      expect(await h.services.store.readThemeMode(), 'dark');
      final originalLocale = find.widgetWithText(
        RadioListTile<String>,
        'हिन्दी',
      );
      await tester.ensureVisible(originalLocale);
      await tester.tap(originalLocale);
      await tester.pumpAndSettle();
      expect(selectedLanguage(tester), 'hi');
      expect(await h.services.store.readLocale(), 'hi');
      final englishLocale = find.widgetWithText(
        RadioListTile<String>,
        'English',
      );
      await tester.ensureVisible(englishLocale);
      await tester.tap(englishLocale);
      await tester.pumpAndSettle();
      expect(selectedLanguage(tester), 'en');
      expect(await h.services.store.readLocale(), 'en');
      final system = find.widgetWithText(
        RadioListTile<ThemeMode>,
        en.settingsAppearanceSystem,
      );
      await tester.ensureVisible(system);
      await tester.tap(system);
      await tester.pumpAndSettle();
      expect(h.services.settings.themeMode, ThemeMode.system);
      expect(await h.services.store.readThemeMode(), 'system');
      expect(tester.takeException(), isNull);
      expect(h.backend.requests, hasLength(requests));
    },
  );
}
