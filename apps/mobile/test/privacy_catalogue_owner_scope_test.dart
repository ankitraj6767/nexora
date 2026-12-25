import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/settings/privacy_settings_screen.dart';
import 'package:nexora_mobile/src/models/settings.dart';
import 'package:nexora_mobile/src/services/analytics_service.dart';
import 'package:nexora_mobile/src/core/token_store.dart';

import 'support/harness.dart';

const route = '/api/v1/privacy/settings';
const visibility = 'privacy.profile.visibility';
const telemetry = 'privacy.data.analytics_telemetry';
const unknown = 'privacy.future.synthetic_setting';

Map<String, Object?> row(
  String key,
  String kind,
  String value, {
  String? defaultValue,
  bool explicit = true,
}) => {
  'key': key,
  'kind': kind,
  'value': value,
  'defaultValue': defaultValue ?? value,
  'explicit': explicit,
};
Map<String, Object?> catalogue({
  String level = 'FRIENDS',
  bool analytics = false,
  bool newUnknown = false,
}) => {
  'settings': [
    row(visibility, 'LEVEL', level),
    row(telemetry, 'BOOLEAN', analytics ? 'true' : 'false'),
    if (newUnknown) row(unknown, 'BOOLEAN', 'true'),
  ],
  'minor': false,
};
Future<void> open(WidgetTester tester, TestHarness h) async {
  tester.view.physicalSize = const Size(800, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester, h, const PrivacySettingsScreen());
  await tester.pumpAndSettle();
}

Future<void> replaceOwner(TestHarness h, {bool other = true}) async {
  if (other) {
    h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement-privacy-owner'},
    );
  }
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-privacy-access',
      refreshToken: 'replacement-privacy-refresh',
    ),
  );
}

void main() {
  test(
    'exact catalogue rejects missing minor/explicit/duplicate rows and unknown key remains read-only',
    () async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final reply in [
        {
          'settings': [row(visibility, 'LEVEL', 'FRIENDS')],
        },
        {
          'settings': [
            {
              'key': visibility,
              'kind': 'LEVEL',
              'value': 'FRIENDS',
              'defaultValue': 'EVERYONE',
            },
          ],
          'minor': false,
        },
        {
          'settings': [
            row(visibility, 'LEVEL', 'FRIENDS'),
            row(visibility, 'LEVEL', 'NO_ONE'),
          ],
          'minor': false,
        },
        FakeBackend.json(catalogue(), 206),
      ]) {
        h.backend.on('GET', route, (_) => reply);
        await expectLater(
          h.services.account.privacySettings(),
          throwsA(isA<Exception>()),
        );
      }
      h.backend.on('GET', route, (_) => catalogue(newUnknown: true));
      final exact = await h.services.account.privacySettings();
      expect(exact.byKey(unknown)?.canEdit, isFalse);
      expect(exact.byKey(unknown)?.value, 'true');
      expect(exact.byKey(visibility)?.canEdit, isTrue);
      h.backend.on('PATCH', route, (req) {
        expect(jsonDecode(req.body), {
          'changes': {telemetry: true},
        });
        return catalogue(analytics: true);
      });
      expect(
        (await h.services.account.updatePrivacy({
          telemetry: 'true',
        })).byKey(telemetry)?.value,
        'true',
      );
      h.backend.on(
        'PATCH',
        route,
        (_) => {
          'minor': false,
          'settings': [row(visibility, 'LEVEL', 'FRIENDS')],
        },
      );
      await expectLater(
        h.services.account.updatePrivacy({telemetry: 'true'}),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'unknown key is rendered without a guessed toggle; known actual control is editable',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', route, (_) => catalogue(newUnknown: true));
      await open(tester, h);
      final unknownRow = find.byKey(const ValueKey('privacy-$unknown'));
      expect(unknownRow, findsOneWidget);
      expect(
        find.descendant(of: unknownRow, matching: find.byType(SwitchListTile)),
        findsNothing,
      );
      expect(
        tester.widget<PrivacySettingRow>(unknownRow).setting.value,
        'true',
      );
      expect(
        find.byKey(const ValueKey('privacy-picker-$visibility')),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'actual server floor is shown and no requested value is fabricated',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', route, (_) => catalogue())
        ..on('PATCH', route, (_) => catalogue(level: 'FOLLOWERS'));
      await open(tester, h);
      final words = await english();
      final rowFinder = find.byKey(const ValueKey('privacy-$visibility'));
      tester.widget<PrivacySettingRow>(rowFinder).onChanged!('EVERYONE');
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<DropdownButton<String>>(
              find.byKey(const ValueKey('privacy-picker-$visibility')),
            )
            .value,
        'FOLLOWERS',
      );
      expect(
        find.text(
          words.privacyScreenFloored(words.privacyScreenValueFollowers),
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'unconfirmed write disables prior catalogue until exact refresh',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', route, (_) => catalogue())
        ..on(
          'PATCH',
          route,
          (_) => FakeBackend.json(catalogue(level: 'NO_ONE'), 202),
        );
      await open(tester, h);
      final picker = find.byKey(const ValueKey('privacy-picker-$visibility'));
      tester
          .widget<PrivacySettingRow>(
            find.byKey(const ValueKey('privacy-$visibility')),
          )
          .onChanged!('NO_ONE');
      await tester.pumpAndSettle();
      expect(tester.widget<DropdownButton<String>>(picker).value, 'FRIENDS');
      expect(tester.widget<DropdownButton<String>>(picker).onChanged, isNull);
      final words = await english();
      expect(find.text(words.privacySettingsRefreshRequired), findsOneWidget);
      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
      expect(
        tester.widget<DropdownButton<String>>(picker).onChanged,
        isNotNull,
      );
      expect(h.backend.calls('PATCH', route), hasLength(1));
    },
  );

  testWidgets(
    'old owner response cannot apply analytics consent or keep previous privacy controls',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      h.backend
        ..on('GET', route, (_) => catalogue())
        ..on('PATCH', route, (_) => held.future);
      await open(tester, h);
      final rowFinder = find.byKey(const ValueKey('privacy-$telemetry'));
      tester.widget<PrivacySettingRow>(rowFinder).onChanged!('true');
      await tester.pump();
      expect(h.backend.calls('PATCH', route), hasLength(1));
      // Identity changes even without a second token adoption, exercising the
      // screen's owner guard independently of transport generation rejection.
      h.backend.on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': 'other-privacy-owner'},
      );
      await h.services.session.refreshProfile();
      h.services.analytics.applyPrivacySettings(
        PrivacySettings.fromJson(catalogue(analytics: false)),
      );
      held.complete(catalogue(analytics: true));
      await tester.pumpAndSettle();
      expect(h.services.analytics.consent, AnalyticsConsent.denied);
      expect(
        find.byKey(const ValueKey('privacy-picker-$visibility')),
        findsNothing,
      );
      expect(find.byKey(const ValueKey('privacy-$telemetry')), findsNothing);
    },
  );

  testWidgets(
    'same actor new credentials require exact catalogue refresh before another write',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', route, (_) => catalogue());
      await open(tester, h);
      final picker = find.byKey(const ValueKey('privacy-picker-$visibility'));
      final rowFinder = find.byKey(const ValueKey('privacy-$visibility'));
      final oldCallback = tester
          .widget<PrivacySettingRow>(rowFinder)
          .onChanged!;
      await replaceOwner(h, other: false);
      await tester.pumpAndSettle();
      expect(tester.widget<DropdownButton<String>>(picker).onChanged, isNull);
      oldCallback('NO_ONE');
      await tester.pump();
      expect(h.backend.calls('PATCH', route), isEmpty);
      await tester.tap(find.text((await english()).actionRetry));
      await tester.pumpAndSettle();
      expect(
        tester.widget<DropdownButton<String>>(picker).onChanged,
        isNotNull,
      );
    },
  );
}
