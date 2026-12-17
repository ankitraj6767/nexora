import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/settings/privacy_settings_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/settings.dart';

import 'support/harness.dart';

/// The privacy screen edits every kind the server publishes — LEVEL included, which it used to show read-only —
/// sends only the key that changed, and honours the minor locks, the same way the web's `PrivacyForm` does.
void main() {
  Map<String, Object?> setting(String key, String kind, String value,
          {String? defaultValue, bool explicit = false, List<String>? allowed}) =>
      {
        'key': key,
        'kind': kind,
        'value': value,
        'defaultValue': defaultValue ?? value,
        'explicit': explicit,
        'allowedValues': ?allowed,
      };

  Map<String, Object?> catalogue({bool minor = false, String messaging = 'FRIENDS_OF_FRIENDS'}) => {
        'settings': [
          setting('privacy.profile.visibility', 'LEVEL', 'EVERYONE'),
          setting('privacy.profile.birthday_visibility', 'LEVEL', 'NO_ONE'),
          setting('privacy.content.default_post_audience', 'AUDIENCE', 'FOLLOWERS'),
          setting('privacy.messaging.who_can_message', 'LEVEL', messaging, defaultValue: 'FRIENDS_OF_FRIENDS'),
          setting('privacy.messaging.read_receipts', 'BOOLEAN', 'true'),
        ],
        'minor': minor,
      };

  group('PrivacySetting options', () {
    test('LEVEL offers the six PrivacyLevels, most open first; AUDIENCE omits CUSTOM; BOOLEAN is true/false', () {
      final level = PrivacySetting.fromJson(setting('privacy.profile.visibility', 'LEVEL', 'EVERYONE'));
      expect(level.options, ['EVERYONE', 'FOLLOWERS', 'FRIENDS_OF_FRIENDS', 'FRIENDS', 'CLOSE_FRIENDS', 'NO_ONE']);
      final audience =
          PrivacySetting.fromJson(setting('privacy.content.default_post_audience', 'AUDIENCE', 'FOLLOWERS'));
      expect(audience.options, ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE']);
      final flag = PrivacySetting.fromJson(setting('privacy.messaging.read_receipts', 'BOOLEAN', 'true'));
      expect(flag.options, ['true', 'false']);
      expect(flag.isOn, isTrue);
    });

    test('a per-setting list from the server wins over the kind\'s domain', () {
      final narrowed = PrivacySetting.fromJson(setting('privacy.profile.visibility', 'LEVEL', 'FRIENDS',
          allowed: ['FRIENDS', 'CLOSE_FRIENDS', 'NO_ONE']));
      expect(narrowed.options, ['FRIENDS', 'CLOSE_FRIENDS', 'NO_ONE']);
    });

    test('the birthday is locked for a minor only', () {
      final birthday = PrivacySetting.fromJson(setting('privacy.profile.birthday_visibility', 'LEVEL', 'NO_ONE'));
      expect(birthday.lockedFor(minor: true), isTrue);
      expect(birthday.lockedFor(minor: false), isFalse);
      final other = PrivacySetting.fromJson(setting('privacy.profile.visibility', 'LEVEL', 'EVERYONE'));
      expect(other.lockedFor(minor: true), isFalse);
    });

    test('search-engine indexing is grouped with discovery', () {
      final settings = PrivacySettings.fromJson({
        'settings': [
          setting('privacy.search_engine_indexing', 'BOOLEAN', 'false'),
          setting('privacy.discovery.by_email', 'BOOLEAN', 'false'),
        ],
      });
      expect(settings.grouped.keys, ['discovery']);
    });
  });

  group('privacy screen', () {
    Future<(TestHarness, L10n)> open(WidgetTester tester, {bool minor = false, FutureOr<Object?> Function(http.Request)? patch}) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/privacy/settings', (_) => catalogue(minor: minor))
        ..on('PATCH', '/api/v1/privacy/settings', patch ?? (_) => catalogue(minor: minor, messaging: 'FRIENDS'));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const PrivacySettingsScreen());
      await tester.pumpAndSettle();
      return (harness, l10n);
    }

    testWidgets('a LEVEL setting is an editable picker with localised levels, and no "managed on web" text',
        (tester) async {
      final (_, l10n) = await open(tester);

      expect(find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')), findsOneWidget);
      expect(find.byKey(const ValueKey('privacy-picker-privacy.profile.visibility')), findsOneWidget);
      expect(find.text(l10n.privacyScreenValueFriendsOfFriends), findsOneWidget);
      expect(find.textContaining('web'), findsNothing);

      await tester.tap(find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')));
      await tester.pumpAndSettle();
      for (final label in [
        l10n.privacyScreenValueEveryone,
        l10n.privacyScreenValueFollowers,
        l10n.privacyScreenValueFriends,
        l10n.privacyScreenValueCloseFriends,
        l10n.privacyScreenValueNoOne,
      ]) {
        expect(find.text(label), findsWidgets, reason: label);
      }
    });

    testWidgets('choosing a level sends only that key, and renders the server\'s answer', (tester) async {
      final (harness, l10n) = await open(tester);

      await tester.tap(find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.privacyScreenValueFriends).last);
      await tester.pumpAndSettle();

      final sent = harness.backend.calls('PATCH', '/api/v1/privacy/settings');
      expect(sent, hasLength(1));
      expect(jsonDecode(sent.single.body), {
        'changes': {'privacy.messaging.who_can_message': 'FRIENDS'},
      });
      final picker = tester.widget<DropdownButton<String>>(
          find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')));
      expect(picker.value, 'FRIENDS');
    });

    testWidgets('a switch sends the boolean the server reads, as the only key', (tester) async {
      final (harness, l10n) = await open(tester);

      await tester.scrollUntilVisible(find.text(l10n.privacyScreenReadReceipts), 200,
          scrollable: find.byType(Scrollable).first);
      await tester.tap(find.text(l10n.privacyScreenReadReceipts));
      await tester.pumpAndSettle();

      expect(jsonDecode(harness.backend.calls('PATCH', '/api/v1/privacy/settings').single.body), {
        'changes': {'privacy.messaging.read_receipts': 'false'},
      });
    });

    testWidgets('one pending privacy change blocks another change and a refresh', (tester) async {
      const path = '/api/v1/privacy/settings';
      const profileKey = 'privacy.profile.visibility';
      const messagingKey = 'privacy.messaging.who_can_message';
      final first = Completer<Map<String, Object?>>();
      final firstCatalogue = catalogue(messaging: 'FRIENDS');
      final (harness, _) = await open(tester, patch: (_) => first.future);
      final profileRow = find.byKey(const ValueKey('privacy-$profileKey'));
      final messageRow = find.byKey(const ValueKey('privacy-$messagingKey'));
      final profilePicker = find.byKey(const ValueKey('privacy-picker-$profileKey'));
      final staleProfile = tester.widget<PrivacySettingRow>(profileRow).onChanged!;
      final messageChange = tester.widget<PrivacySettingRow>(messageRow).onChanged!;
      final refresh = tester.widget<RefreshIndicator>(find.byType(RefreshIndicator)).onRefresh;
      final initialReads = harness.backend.calls('GET', path).length;

      messageChange('FRIENDS');
      staleProfile('NO_ONE'); // A queued callback before the disabled rebuild.
      await refresh();
      await tester.pump();

      expect(tester.widget<DropdownButton<String>>(profilePicker).onChanged, isNull);
      expect(harness.backend.calls('GET', path), hasLength(initialReads));
      expect(harness.backend.calls('PATCH', path), hasLength(1));
      expect(jsonDecode(harness.backend.calls('PATCH', path).single.body), {
        'changes': {messagingKey: 'FRIENDS'},
      });

      first.complete(firstCatalogue);
      await tester.pumpAndSettle();
      expect(tester.widget<DropdownButton<String>>(profilePicker).onChanged, isNotNull);
      expect(
        tester.widget<DropdownButton<String>>(
          find.byKey(const ValueKey('privacy-picker-$messagingKey')),
        ).value,
        'FRIENDS',
      );

      staleProfile('NO_ONE'); // The old callback remains stale after the new catalogue.
      await tester.pump();
      expect(harness.backend.calls('PATCH', path), hasLength(1));

      harness.backend.on('PATCH', path, (_) {
        final next = catalogue(messaging: 'FRIENDS');
        final rows = next['settings']! as List<Map<String, Object?>>;
        rows[0] = setting(profileKey, 'LEVEL', 'NO_ONE');
        return next;
      });
      tester.widget<PrivacySettingRow>(profileRow).onChanged!('NO_ONE');
      await tester.pumpAndSettle();
      final writes = harness.backend.calls('PATCH', path);
      expect(writes, hasLength(2));
      expect(jsonDecode(writes.last.body), {
        'changes': {profileKey: 'NO_ONE'},
      });
      expect(tester.widget<DropdownButton<String>>(profilePicker).value, 'NO_ONE');
    });

    testWidgets('an audience setting is a picker over audiences', (tester) async {
      final (_, l10n) = await open(tester);
      await tester.tap(find.byKey(const ValueKey('privacy-picker-privacy.content.default_post_audience')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.audiencePublic), findsWidgets);
      expect(find.text(l10n.audienceOnlyMe), findsWidgets);
      expect(find.text(l10n.audienceCustom), findsNothing);
    });

    testWidgets('for a minor the birthday is shown locked with the reason, and never sent', (tester) async {
      final (harness, l10n) = await open(tester, minor: true);

      expect(find.byKey(const ValueKey('privacy-picker-privacy.profile.birthday_visibility')), findsNothing);
      expect(find.text(l10n.privacyScreenMinorLocked), findsOneWidget);
      expect(find.text(l10n.privacyScreenMinorNotice), findsOneWidget);
      // Every other LEVEL setting stays editable for a minor.
      expect(find.byKey(const ValueKey('privacy-picker-privacy.profile.visibility')), findsOneWidget);
      expect(harness.backend.calls('PATCH', '/api/v1/privacy/settings'), isEmpty);
    });

    testWidgets('a MINOR_LOCKED refusal is explained, and the control keeps the server\'s value', (tester) async {
      final (_, l10n) = await open(tester, patch: (_) => FakeBackend.json({
            'error': {
              'code': 'VALIDATION_FAILED',
              'message': 'Validation failed',
              'details': [
                {'field': 'privacy.messaging.who_can_message', 'code': 'MINOR_LOCKED', 'message': 'nope'},
              ],
            },
          }, 400));

      await tester.tap(find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')));
      await tester.pumpAndSettle();
      await tester.tap(find.text(l10n.privacyScreenValueEveryone).last);
      await tester.pumpAndSettle();

      expect(find.text(l10n.privacyScreenMinorLocked), findsOneWidget);
      final picker = tester.widget<DropdownButton<String>>(
          find.byKey(const ValueKey('privacy-picker-privacy.messaging.who_can_message')));
      expect(picker.value, 'FRIENDS_OF_FRIENDS');
    });

    testWidgets('every level has Hindi and Arabic copy', (tester) async {
      for (final locale in const [Locale('hi'), Locale('ar')]) {
        final l10n = await L10n.delegate.load(locale);
        final en = await english();
        for (final level in PrivacySetting.levels) {
          final label = PrivacySettingsScreenLabels.level(l10n, level);
          expect(label, isNot(level), reason: '$locale $level has copy');
          expect(label, isNot(PrivacySettingsScreenLabels.level(en, level)), reason: '$locale $level is translated');
        }
      }
    });
  });
}
