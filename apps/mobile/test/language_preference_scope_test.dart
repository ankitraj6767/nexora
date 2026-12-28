import 'dart:async';
import 'dart:collection';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/settings/language_region_screen.dart';

import 'durable_onboarding_test.dart' as durable;
import 'edit_profile_owner_scope_test.dart' as owner;
import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const path = '/api/v1/users/me/preferences';
const start = '/api/v1/users/me/onboarding/start';
const step = '/api/v1/users/me/onboarding/steps/9';
const saveKey = Key('language-save');
const translateKey = Key('language-translate');
const addKey = Key('content-languages-add');
const nextKey = Key('onboarding-languages-next');
const skipKey = Key('onboarding-skip-step');
const previous = [1, 5, 6, 4, 7, 10, 8];

Map<String, Object?> preferences([Map<String, Object?> fields = const {}]) => {
  'locale': 'en-IN',
  'timezone': 'Asia/Kolkata',
  'region': 'IN',
  'countryCode': 'IN',
  'contentLanguages': ['hi'],
  'translateAutomatically': false,
  ...fields,
};

class Fixture {
  Fixture(this.h, this.current);
  final TestHarness h;
  Map<String, Object?> current;
}

Future<Fixture> fixture({
  Map<String, Object?> fields = const {},
  Map<String, String>? storage,
}) async {
  final h = TestHarness(storage: storage), f = Fixture(h, preferences(fields));
  h.backend
    ..on('GET', owner.me, (_) => ownProfile())
    ..on('GET', path, (_) => f.current)
    ..on('PATCH', path, (r) {
      f.current = {
        ...f.current,
        ...Map<String, Object?>.from(jsonDecode(r.body) as Map),
      };
      return f.current;
    })
    ..on('POST', start, (_) => durable.receipt(completed: previous))
    ..on('POST', step, (r) {
      final skipped = jsonDecode(r.body)['skipped'] as bool;
      return durable.receipt(
        completed: [...previous, if (!skipped) 9],
        skipped: [if (skipped) 9],
      );
    });
  await h.boot();
  return f;
}

Future<void> settings(WidgetTester t, Fixture f) async {
  await pumpScreen(t, f.h, const LanguageRegionScreen());
  await t.pumpAndSettle();
}

Future<void> onboarding(WidgetTester t, Fixture f) async {
  await pumpScreen(t, f.h, const OnboardingScreen());
  await t.pumpAndSettle();
}

Future<void> revealTap(WidgetTester t, Key key) async {
  await owner.reveal(t, find.byKey(key));
  await t.tap(find.byKey(key));
  await t.pump();
}

Future<void> toggle(WidgetTester t) async {
  await revealTap(t, translateKey);
  await t.pumpAndSettle();
}

Future<void> save(WidgetTester t) async {
  await revealTap(t, saveKey);
}

Future<void> replace(Fixture f) async {
  final replacement = owner.Fixture(f.h, ownProfile());
  f.h.backend.on('GET', owner.me, (_) => replacement.current);
  await owner.replace(replacement);
}

class FailingLocaleStorage extends MapBase<String, String> {
  final _data = <String, String>{
    'nx_access_token': 'access',
    'nx_refresh_token': 'refresh',
  };
  @override
  String? operator [](Object? key) => _data[key];
  @override
  void operator []=(String key, String value) {
    if (key == 'nx_locale') throw StateError('synthetic storage failure');
    _data[key] = value;
  }

  @override
  void clear() => _data.clear();
  @override
  Iterable<String> get keys => _data.keys;
  @override
  String? remove(Object? key) => _data.remove(key);
}

void main() {
  test(
    'strict native PreferencesView, no fabricated defaults and sparse desired receipt',
    () async {
      final f = await fixture(), s = f.h.services.account;
      expect((await s.preferencesExact()).contentLanguages, ['hi']);
      for (final invalid in [
        {...preferences(), 'contentLanguages': null},
        preferences({
          'contentLanguages': ['hi', 'hi'],
        }),
        preferences({
          'contentLanguages': ['hi-IN'],
        }),
        preferences({'timezone': '+05:30'}),
        preferences({'region': 'UNKNOWN'}),
        preferences({'locale': 'not a language'}),
        preferences({'translateAutomatically': 'false'}),
      ]) {
        f.h.backend.on('GET', path, (_) => invalid);
        await expectLater(s.preferencesExact(), throwsFormatException);
      }
      f.h.backend.on('PATCH', path, (_) => preferences());
      await expectLater(
        s.updatePreferencesExact({'translateAutomatically': true}),
        throwsFormatException,
      );
      await expectLater(
        s.updatePreferencesExact({'countryCode': 'US'}),
        throwsFormatException,
      );
      f.h.backend.on('PATCH', path, (_) => http.Response('', 204));
      await expectLater(
        s.updatePreferencesExact({'contentLanguages': <String>[]}),
        throwsA(anything),
      );
      f.h.backend.on(
        'PATCH',
        path,
        (_) => preferences({'contentLanguages': <String>[]}),
      );
      expect(
        (await s.updatePreferencesExact({
          'contentLanguages': <String>[],
        })).contentLanguages,
        isEmpty,
      );
    },
  );

  testWidgets(
    'settings sparse exact receipt preserves independent updated zone and does not change device locale',
    (t) async {
      final f = await fixture(), l = await english();
      await settings(t, f);
      await toggle(t);
      f.current = preferences({'timezone': 'Europe/Paris'});
      await save(t);
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PATCH', path).single.body), {
        'translateAutomatically': true,
      });
      expect(find.text(l.languageRegionSaved), findsOneWidget);
      expect(f.current['timezone'], 'Europe/Paris');
      expect(f.h.services.settings.locale, isNull);
    },
  );

  testWidgets('fresh touched preference differs; no stale sparse mutation', (
    t,
  ) async {
    final f = await fixture(), l = await english();
    await settings(t, f);
    await toggle(t);
    f.current = preferences({'translateAutomatically': true});
    await save(t);
    await t.pumpAndSettle();
    expect(find.text(l.languageRegionReviewChanged), findsOneWidget);
    expect(f.h.backend.calls('PATCH', path), isEmpty);
    expect(find.text(l.languageRegionSaved), findsNothing);
  });

  testWidgets(
    'unconfirmed preference receipt review-only, no automatic replay',
    (t) async {
      final f = await fixture(), l = await english();
      f.h.backend.on('PATCH', path, (_) => http.Response('{}', 503));
      await settings(t, f);
      await toggle(t);
      await save(t);
      await t.pumpAndSettle();
      expect(find.text(l.languageRegionReviewUnknown), findsOneWidget);
      expect(find.text(l.languageRegionSaved), findsNothing);
      await t.tap(find.text(l.languageRegionReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
    },
  );

  testWidgets(
    'old owner late preferences receipt retires private form; no saved toast',
    (t) async {
      final f = await fixture(),
          held = Completer<Object?>(),
          l = await english();
      f.h.backend.on('PATCH', path, (_) => held.future);
      await settings(t, f);
      await toggle(t);
      await save(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      await replace(f);
      held.complete(preferences({'translateAutomatically': true}));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text(l.languageRegionSaved), findsNothing);
      expect(find.byKey(const Key('content-language-hi')), findsNothing);
    },
  );

  testWidgets(
    'open language picker removed when owner changes, no stale selection adoption',
    (t) async {
      final f = await fixture(), l = await english();
      await settings(t, f);
      await revealTap(t, addKey);
      await t.pumpAndSettle();
      expect(find.text(l.contentLanguagesChoose), findsOneWidget);
      await replace(f);
      await t.pumpAndSettle();
      expect(find.text(l.contentLanguagesChoose), findsNothing);
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(f.h.backend.calls('PATCH', path), isEmpty);
    },
  );

  testWidgets(
    'same owner credential epoch retires held preflight and private draft',
    (t) async {
      final f = await fixture(), held = Completer<Object?>();
      await settings(t, f);
      await toggle(t);
      var prefsReads = 0;
      f.h.backend.on(
        'GET',
        path,
        (_) => ++prefsReads == 1 ? held.future : f.current,
      );
      await save(t);
      await t.pump(const Duration(milliseconds: 50));
      expect(prefsReads, 1);
      const count = '/api/v1/notifications/unread-count';
      var reads = 0;
      f.h.backend
        ..on(
          'GET',
          count,
          (_) => ++reads == 1
              ? FakeBackend.json({
                  'error': {'code': 'UNAUTHORIZED'},
                }, 401)
              : {'count': 2},
        )
        ..on(
          'POST',
          '/api/v1/auth/refresh',
          (_) => {
            'accessToken': 'new-same-owner',
            'refreshToken': 'new-refresh',
          },
        );
      await f.h.services.api.get(count);
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), isEmpty);
      expect(t.widget<SwitchListTile>(find.byKey(translateKey)).value, isFalse);
    },
  );

  testWidgets(
    'onboarding waits for exact account receipt before device locale and step',
    (t) async {
      final f = await fixture(
            fields: {'locale': 'hi-IN', 'contentLanguages': <String>[]},
          ),
          held = Completer<Object?>();
      f.h.backend.on('PATCH', path, (_) => held.future);
      await onboarding(t, f);
      expect(f.h.services.settings.locale, isNull);
      await t.tap(find.byKey(nextKey));
      await t.pump(const Duration(milliseconds: 50));
      expect(jsonDecode(f.h.backend.calls('PATCH', path).single.body), {
        'contentLanguages': ['hi'],
      });
      expect(t.widget<TextButton>(find.byKey(skipKey)).onPressed, isNull);
      expect(f.h.services.settings.locale, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      f.current = preferences({
        'locale': 'hi-IN',
        'contentLanguages': ['hi'],
      });
      held.complete(f.current);
      await t.pumpAndSettle();
      expect(f.h.services.settings.locale, const Locale('hi'));
      expect(jsonDecode(f.h.backend.calls('POST', step).single.body), {
        'skipped': false,
      });
    },
  );

  testWidgets(
    'onboarding old owner exact receipt cannot change device language or progress',
    (t) async {
      final f = await fixture(
            fields: {'locale': 'hi-IN', 'contentLanguages': <String>[]},
          ),
          held = Completer<Object?>(),
          l = await english();
      f.h.backend.on('PATCH', path, (_) => held.future);
      await onboarding(t, f);
      await t.tap(find.byKey(nextKey));
      await t.pump(const Duration(milliseconds: 50));
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      await replace(f);
      held.complete(
        preferences({
          'locale': 'hi-IN',
          'contentLanguages': ['hi'],
        }),
      );
      await t.pumpAndSettle();
      expect(f.h.services.settings.locale, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
    },
  );

  testWidgets(
    'unknown onboarding native receipt cannot apply device locale or step',
    (t) async {
      final f = await fixture(
            fields: {'locale': 'hi-IN', 'contentLanguages': <String>[]},
          ),
          l = await english();
      f.h.backend.on('PATCH', path, (_) => f.current);
      await onboarding(t, f);
      await t.tap(find.byKey(nextKey));
      await t.pumpAndSettle();
      expect(find.text(l.languageRegionReviewUnknown), findsOneWidget);
      expect(f.h.services.settings.locale, isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
    },
  );

  testWidgets(
    'account confirmed but local device storage failure explicit warning; repeat Next does not replay PATCH',
    (t) async {
      final storage = FailingLocaleStorage(),
          f = await fixture(
            storage: storage,
            fields: {'locale': 'hi-IN', 'contentLanguages': <String>[]},
          ),
          l = await english();
      await onboarding(t, f);
      await t.tap(find.byKey(nextKey));
      await t.pumpAndSettle();
      expect(find.text(l.languageRegionDeviceUnconfirmed), findsOneWidget);
      expect(f.current['contentLanguages'], ['hi']);
      expect(storage['nx_locale'], isNull);
      expect(f.h.backend.calls('POST', step), isEmpty);
      await t.tap(find.byKey(nextKey));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', path), hasLength(1));
      expect(f.h.backend.calls('POST', step), hasLength(1));
    },
  );
}
