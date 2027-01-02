import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:mocktail/mocktail.dart';
import 'package:nexora_mobile/src/core/local_store.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/settings/accessibility_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';
import 'package:nexora_mobile/src/theme/theme.dart';
import 'package:nexora_mobile/src/theme/tokens.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

const control = Key('accessibility-increased-contrast');
const storageKey = 'nx_increased_contrast';

double contrast(Color a, Color b) {
  final l1 = a.computeLuminance();
  final l2 = b.computeLuminance();
  return l1 > l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);
}

void platform(
  WidgetTester t, {
  Brightness brightness = Brightness.light,
  bool highContrast = false,
}) {
  final dispatcher = t.binding.platformDispatcher;
  dispatcher.localeTestValue = const Locale('en');
  dispatcher.platformBrightnessTestValue = brightness;
  dispatcher.accessibilityFeaturesTestValue = FakeAccessibilityFeatures(
    highContrast: highContrast,
  );
  addTearDown(dispatcher.clearLocaleTestValue);
  addTearDown(dispatcher.clearPlatformBrightnessTestValue);
  addTearDown(dispatcher.clearAccessibilityFeaturesTestValue);
}

Future<void> open(WidgetTester t, TestHarness h) async {
  addTearDown(h.services.dispose);
  await bootApp(t, h);
  await t.pumpAndSettle();
  final shell = find.byType(HomeShell);
  GoRouter.of(t.element(shell)).push('/settings/accessibility');
  await t.pumpAndSettle();
  expect(find.byType(AccessibilityScreen), findsOneWidget);
  expect(t.takeException(), isNull);
}

BuildContext screenContext(WidgetTester t) =>
    t.element(find.byType(AccessibilityScreen));
bool selected(WidgetTester t) =>
    t.widget<SwitchListTile>(find.byKey(control)).value;

Future<void> toggle(WidgetTester t) async {
  final finder = find.byKey(control);
  if (finder.evaluate().isEmpty) {
    await t.scrollUntilVisible(finder, 100);
  }
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
  expect(finder.hitTestable(), findsOneWidget);
  await t.tap(finder);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

void expectPalette(ThemeData theme, NexoraColors normal, {required bool high}) {
  final actual = theme.extension<NexoraTheme>()!.colors;
  expect(actual.background, normal.background);
  expect(actual.surface, normal.surface);
  expect(actual.accent, normal.accent);
  expect(actual.text, normal.text);
  expect(actual.textMuted, high ? normal.text : normal.textMuted);
  expect(actual.textSubtle, high ? normal.text : normal.textSubtle);
  expect(actual.border, high ? normal.textMuted : normal.border);
  expect(actual.borderStrong, high ? normal.textMuted : normal.borderStrong);
  final focus = theme.inputDecorationTheme.focusedBorder!.borderSide;
  expect(focus.width, high ? 3.0 : 1.5);
  expect(focus.color, high ? normal.textMuted : normal.borderStrong);
  if (high) {
    expect(theme.colorScheme.onSurfaceVariant, actual.text);
    expect(theme.colorScheme.outline, actual.border);
  }
}

void main() {
  test(
    'both increased-contrast palettes measurably strengthen selected text and boundary roles without changing defaults',
    () {
      for (final (normal, standard, increased) in [
        (NexoraColors.light, nexoraLightTheme, nexoraHighContrastLightTheme),
        (NexoraColors.dark, nexoraDarkTheme, nexoraHighContrastDarkTheme),
      ]) {
        expectPalette(standard, normal, high: false);
        expectPalette(increased, normal, high: true);
        final stronger = increased.extension<NexoraTheme>()!.colors;
        for (final surface in [
          normal.background,
          normal.surface,
          normal.surfaceRaised,
          normal.surfaceHover,
          normal.surfaceSunken,
        ]) {
          expect(
            contrast(stronger.textMuted, surface),
            greaterThanOrEqualTo(4.5),
          );
          expect(
            contrast(stronger.textSubtle, surface),
            greaterThanOrEqualTo(4.5),
          );
          expect(contrast(stronger.border, surface), greaterThanOrEqualTo(3));
          expect(
            contrast(stronger.focusRing, surface),
            greaterThanOrEqualTo(3),
          );
          expect(
            contrast(stronger.textMuted, surface),
            greaterThan(contrast(normal.textMuted, surface)),
          );
          expect(
            contrast(stronger.border, surface),
            greaterThan(contrast(normal.border, surface)),
          );
        }
      }
    },
  );

  test(
    'local preference defaults to system, malformed storage is not an opt-in, and the value survives session-cache clear',
    () async {
      final data = <String, String>{};
      final store = LocalStore(inMemorySecureStorage(data));
      final settings = SettingsController(store);
      addTearDown(settings.dispose);
      await settings.load();
      expect(settings.increasedContrast, isFalse);
      data[storageKey] = 'invalid';
      await settings.load();
      expect(await store.readIncreasedContrast(), isNull);
      expect(settings.increasedContrast, isFalse);
      expect(await settings.setIncreasedContrast(true), isTrue);
      expect(data[storageKey], 'true');
      await store.clearSessionScoped();
      final restored = SettingsController(store);
      addTearDown(restored.dispose);
      await restored.load();
      expect(restored.increasedContrast, isTrue);
      expect(await restored.setIncreasedContrast(false), isTrue);
      expect(await store.readIncreasedContrast(), isFalse);
    },
  );

  test(
    'failed write does not apply a fake persisted change, and pending write prevents a racing toggle',
    () async {
      final data = <String, String>{};
      final storage = inMemorySecureStorage(data);
      final settings = SettingsController(LocalStore(storage));
      addTearDown(settings.dispose);
      await settings.load();
      when(
        () => storage.write(key: storageKey, value: 'true'),
      ).thenThrow(StateError('Synthetic write failure'));
      expect(await settings.setIncreasedContrast(true), isFalse);
      expect(settings.increasedContrast, isFalse);
      expect(settings.savingContrast, isFalse);
      expect(data[storageKey], isNull);
      final held = Completer<void>();
      when(
        () => storage.write(key: storageKey, value: 'true'),
      ).thenAnswer((_) => held.future);
      final write = settings.setIncreasedContrast(true);
      expect(settings.savingContrast, isTrue);
      expect(settings.increasedContrast, isFalse);
      expect(await settings.setIncreasedContrast(false), isFalse);
      data[storageKey] = 'true';
      held.complete();
      expect(await write, isTrue);
      expect(settings.increasedContrast, isTrue);
      expect(settings.savingContrast, isFalse);
      verifyNever(() => storage.write(key: storageKey, value: 'false'));
    },
  );

  testWidgets(
    'registered Accessibility toggle changes actual app theme, persists and resets with no API request',
    (t) async {
      platform(t);
      final h = TestHarness();
      await open(t, h);
      final l = L10n.of(screenContext(t));
      final requests = h.backend.requests.length;
      expect(selected(t), isFalse);
      expectPalette(
        Theme.of(screenContext(t)),
        NexoraColors.light,
        high: false,
      );
      expect(find.text(l.accessibilityScreenOsIncreasedContrast), findsNothing);
      await toggle(t);
      expect(selected(t), isTrue);
      expectPalette(Theme.of(screenContext(t)), NexoraColors.light, high: true);
      expect(h.services.settings.increasedContrast, isTrue);
      expect(await h.services.store.readIncreasedContrast(), isTrue);
      final restored = SettingsController(h.services.store);
      addTearDown(restored.dispose);
      await restored.load();
      expect(restored.increasedContrast, isTrue);
      final material = t.widget<MaterialApp>(find.byType(MaterialApp));
      expectPalette(material.theme!, NexoraColors.light, high: true);
      expectPalette(material.darkTheme!, NexoraColors.dark, high: true);
      await toggle(t);
      expect(selected(t), isFalse);
      expectPalette(
        Theme.of(screenContext(t)),
        NexoraColors.light,
        high: false,
      );
      expect(await h.services.store.readIncreasedContrast(), isFalse);
      expect(h.backend.requests, hasLength(requests));
    },
  );

  testWidgets(
    'platform high contrast remains honored on dark theme with the app toggle off and follows live platform changes',
    (t) async {
      platform(t, brightness: Brightness.dark, highContrast: true);
      final h = TestHarness();
      await open(t, h);
      final l = L10n.of(screenContext(t));
      final requests = h.backend.requests.length;
      expect(selected(t), isFalse);
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: true);
      expect(
        find.text(l.accessibilityScreenOsIncreasedContrast),
        findsOneWidget,
      );
      await toggle(t);
      expect(selected(t), isTrue);
      t.binding.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures();
      await t.pumpAndSettle();
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: true);
      expect(find.text(l.accessibilityScreenOsIncreasedContrast), findsNothing);
      await toggle(t);
      expect(selected(t), isFalse);
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: false);
      t.binding.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(highContrast: true);
      await t.pumpAndSettle();
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: true);
      expect(selected(t), isFalse);
      expect(await h.services.store.readIncreasedContrast(), isFalse);
      expect(h.backend.requests, hasLength(requests));
    },
  );

  testWidgets(
    'restored local contrast at 320x480 Arabic RTL is usable and follows system brightness',
    (t) async {
      platform(t);
      t.view.physicalSize = const Size(320, 480);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      final h = TestHarness();
      await h.services.store.writeLocale('ar');
      await h.services.store.writeIncreasedContrast(true);
      await open(t, h);
      final requests = h.backend.requests.length;
      expect(Directionality.of(screenContext(t)), TextDirection.rtl);
      expectPalette(Theme.of(screenContext(t)), NexoraColors.light, high: true);
      t.binding.platformDispatcher.platformBrightnessTestValue =
          Brightness.dark;
      await t.pumpAndSettle();
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: true);
      final finder = find.byKey(control);
      await t.scrollUntilVisible(finder, 100);
      await t.pumpAndSettle();
      final l = L10n.of(screenContext(t));
      expect(
        find.widgetWithText(SwitchListTile, l.settingsIncreasedContrast),
        findsOneWidget,
      );
      expect(selected(t), isTrue);
      expect(
        t.element(finder).findAncestorWidgetOfExactType<Material>()?.type,
        MaterialType.transparency,
      );
      await toggle(t);
      expect(selected(t), isFalse);
      expectPalette(Theme.of(screenContext(t)), NexoraColors.dark, high: false);
      expect(h.backend.requests, hasLength(requests));
      expect(t.takeException(), isNull);
    },
  );

  test(
    'a pending local preference write can settle after controller disposal without notifying a retired app',
    () async {
      final storage = inMemorySecureStorage({});
      final settings = SettingsController(LocalStore(storage));
      await settings.load();
      final held = Completer<void>();
      when(
        () => storage.write(key: storageKey, value: 'true'),
      ).thenAnswer((_) => held.future);
      var notifications = 0;
      settings.addListener(() => notifications++);
      final write = settings.setIncreasedContrast(true);
      expect(notifications, 1);
      settings.dispose();
      held.complete();
      expect(await write, isTrue);
      expect(notifications, 1);
      expect(await settings.setIncreasedContrast(false), isFalse);
      verifyNever(() => storage.write(key: storageKey, value: 'false'));
    },
  );
}
