import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:nexora_mobile/src/features/onboarding/onboarding_screen.dart';
import 'package:nexora_mobile/src/features/profile/edit_profile_screen.dart';
import 'package:nexora_mobile/src/features/settings/language_region_screen.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/models/account_preferences.dart';
import 'package:nexora_mobile/src/models/profile.dart';
import 'package:nexora_mobile/src/util/birthday_format.dart';
import 'package:nexora_mobile/src/util/profile_link_rules.dart';

import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

/// Profile links and birthday (V1074) and reading languages (V1073): the models, the client mirror of the
/// server's link rules, and the two forms that write them.
void main() {
  group('Profile model', () {
    test(
      'reads links, birthday and showBirthYear, and round-trips them through the cache shape',
      () {
        final profile = Profile.fromJson({
          ...viewerProfile,
          'websiteUrl': 'https://a.example',
          'links': [
            {'url': 'https://a.example', 'label': 'Shop'},
            {'url': 'https://b.example/'},
            {'url': ''},
          ],
          'birthday': {'month': 7, 'day': 4, 'year': 1990},
          'showBirthYear': false,
        });
        expect(profile.links, const [
          ProfileLink(url: 'https://a.example', label: 'Shop'),
          ProfileLink(url: 'https://b.example/'),
        ], reason: 'a link with no address is dropped');
        expect(profile.links[0].display, 'Shop');
        expect(
          profile.links[1].display,
          'b.example',
          reason: 'no label shows the address without scheme or slash',
        );
        expect(profile.birthday?.month, 7);
        expect(profile.birthday?.year, 1990);
        expect(profile.showBirthYear, isFalse);

        final again = Profile.fromJson(profile.toJson());
        expect(again.links, profile.links);
        expect(again.birthday?.day, 4);
        expect(again.showBirthYear, isFalse);
      },
    );

    test(
      'absent fields read as no links, no birthday; an out-of-range birthday is ignored',
      () {
        final plain = Profile.fromJson(viewerProfile);
        expect(plain.links, isEmpty);
        expect(plain.birthday, isNull);
        expect(plain.showBirthYear, isNull);
        final broken = Profile.fromJson({
          ...viewerProfile,
          'birthday': {'month': 13, 'day': 1},
        });
        expect(broken.birthday, isNull);
      },
    );

    test('a birthday formats with or without its year', () async {
      // The app's localisation delegates load this; a plain unit test has to.
      await initializeDateFormatting('en');
      expect(
        formatBirthday(const ProfileBirthday(month: 7, day: 4), 'en'),
        'July 4',
      );
      expect(
        formatBirthday(
          const ProfileBirthday(month: 7, day: 4, year: 1990),
          'en',
        ),
        'July 4, 1990',
      );
      expect(
        formatBirthday(const ProfileBirthday(month: 2, day: 29), 'en'),
        'February 29',
      );
    });
  });

  group('ProfileLinkRules', () {
    test(
      'accepts http(s) with a dotted host, refuses the rest like the server',
      () {
        expect(ProfileLinkRules.isValidUrl('https://example.com/x'), isTrue);
        expect(ProfileLinkRules.isValidUrl('http://example.com'), isTrue);
        expect(ProfileLinkRules.isValidUrl('javascript:alert(1)'), isFalse);
        expect(ProfileLinkRules.isValidUrl('example.com'), isFalse);
        expect(ProfileLinkRules.isValidUrl('https://localhost'), isFalse);
        expect(
          ProfileLinkRules.isValidUrl('https://bank.example@evil.example/'),
          isFalse,
        );
      },
    );

    test('names the first problem per row and ignores empty rows', () {
      final problems = ProfileLinkRules.problems(const [
        ProfileLink(url: 'https://a.example'),
        ProfileLink(url: ''),
        ProfileLink(url: '', label: 'Shop'),
        ProfileLink(url: 'ftp://a.example'),
        ProfileLink(url: 'HTTPS://A.EXAMPLE'),
        ProfileLink(url: 'https://c.example', label: 'x'),
      ]);
      expect(problems, [
        null,
        null,
        ProfileLinkProblem.required,
        ProfileLinkProblem.invalid,
        ProfileLinkProblem.duplicate,
        null,
      ]);
      final long = ProfileLinkRules.problems([
        ProfileLink(url: 'https://d.example', label: 'a' * 41),
      ]);
      expect(long.single, ProfileLinkProblem.labelTooLong);
      // Code points, as the server counts: forty emoji fit.
      final emoji = ProfileLinkRules.problems([
        ProfileLink(url: 'https://d.example', label: '😀' * 40),
      ]);
      expect(emoji.single, isNull);
    });

    test(
      'toSave trims, drops empty rows and blank labels; sameAsSaved compares what would be sent',
      () {
        const edited = [
          ProfileLink(url: ' https://a.example ', label: '  '),
          ProfileLink(url: ''),
          ProfileLink(url: 'https://b.example', label: ' Blog '),
        ];
        expect(ProfileLinkRules.toSave(edited), [
          {'url': 'https://a.example'},
          {'url': 'https://b.example', 'label': 'Blog'},
        ]);
        expect(
          ProfileLinkRules.sameAsSaved(edited, const [
            ProfileLink(url: 'https://a.example'),
            ProfileLink(url: 'https://b.example', label: 'Blog'),
          ]),
          isTrue,
        );
        expect(
          ProfileLinkRules.sameAsSaved(edited.reversed.toList(), edited),
          isFalse,
          reason: 'order is the point',
        );
      },
    );

    test("maps the server's links[i] to the i-th non-empty row", () {
      const rows = [
        ProfileLink(url: ''),
        ProfileLink(url: 'https://a.example'),
        ProfileLink(url: 'https://b.example'),
      ];
      final mapped = ProfileLinkRules.serverProblems([
        {'field': 'links[1].url', 'code': 'INVALID_URL', 'message': 'x'},
        {
          'field': 'links[0].label',
          'code': 'INVALID_CHARACTERS',
          'message': 'x',
        },
        {'field': 'links', 'code': 'TOO_MANY', 'message': 'x'},
        {'field': 'displayName', 'code': 'BLANK', 'message': 'x'},
      ], rows);
      expect(mapped, {
        2: ProfileLinkProblem.invalid,
        1: ProfileLinkProblem.labelInvalid,
        -1: ProfileLinkProblem.tooMany,
      });
      expect(ProfileLinkRules.serverProblems(null, rows), isEmpty);
    });
  });

  group('content languages', () {
    test('the closed list has no repeats and matches the server size', () {
      final codes = contentLanguageCodes.map((option) => option.$1).toList();
      expect(codes.toSet(), hasLength(codes.length));
      expect(
        codes,
        hasLength(40),
        reason: 'identity.api.ContentLanguages.SUPPORTED',
      );
      expect(codes.first, 'en');
      expect(contentLanguageName('hi'), 'हिन्दी');
      expect(contentLanguageName('xx'), 'xx');
    });

    test(
      'normalise reduces to supported primary subtags, keeps order, drops repeats, caps at ten',
      () {
        expect(
          normaliseContentLanguages(['hi-IN', 'en_GB', 'HI', 'zz', 'ta']),
          ['hi', 'en', 'ta'],
        );
        final many = contentLanguageCodes.map((option) => option.$1);
        expect(normaliseContentLanguages(many), hasLength(maxContentLanguages));
        expect(moveListItem(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c']);
        expect(moveListItem(['a', 'b'], 0, -1), ['a', 'b'], reason: 'clamped');
      },
    );

    test(
      'preferences read the languages and the translation choice, defaulting when absent',
      () {
        final prefs = AccountPreferences.fromJson({
          'locale': 'en-IN',
          'timezone': 'Asia/Kolkata',
          'region': 'IN',
          'contentLanguages': ['hi', 'en'],
          'translateAutomatically': true,
        });
        expect(prefs.contentLanguages, ['hi', 'en']);
        expect(prefs.translateAutomatically, isTrue);
        final old = AccountPreferences.fromJson({
          'locale': 'en',
          'timezone': 'UTC',
        });
        expect(old.contentLanguages, isEmpty);
        expect(old.translateAutomatically, isFalse);
      },
    );
  });

  group('edit profile', () {
    Future<(TestHarness, L10n)> open(
      WidgetTester tester, {
      Map<String, Object?> me = const {},
      bool minor = false,
    }) async {
      final harness = TestHarness();
      var current = ownProfile(me);
      harness.backend
        ..on('GET', '/api/v1/users/me', (_) => current)
        ..on('PATCH', '/api/v1/users/me/profile', (r) {
          current = applyOwnPatch(
            current,
            Map<String, dynamic>.from(jsonDecode(r.body) as Map),
          );
          return current;
        })
        ..on(
          'GET',
          '/api/v1/privacy/settings',
          (_) => {
            'settings': [
              {
                'key': 'privacy.profile.birthday_visibility',
                'kind': 'LEVEL',
                'value': 'NO_ONE',
                'defaultValue': 'NO_ONE',
                'explicit': false,
              },
            ],
            'minor': minor,
          },
        )
        ..on(
          'PATCH',
          '/api/v1/privacy/settings',
          (request) => {
            'settings': [
              {
                'key': 'privacy.profile.birthday_visibility',
                'kind': 'LEVEL',
                'value': jsonDecode(
                  request.body,
                )['changes']['privacy.profile.birthday_visibility'],
                'defaultValue': 'NO_ONE',
                'explicit': true,
              },
            ],
            'minor': minor,
          },
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => const EditProfileScreen(),
                ),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      return (harness, l10n);
    }

    // Built is not on screen in a lazy list: scroll it into the tree, then fully into view before a tap.
    Future<void> reveal(WidgetTester tester, Finder finder) async {
      await tester.scrollUntilVisible(
        finder,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(finder);
      await tester.pumpAndSettle();
    }

    testWidgets(
      'an invalid link is refused locally; a fixed one is sent as the whole list',
      (tester) async {
        final (harness, l10n) = await open(
          tester,
          me: {
            'links': [
              {'url': 'https://a.example', 'label': 'Shop'},
            ],
          },
        );
        await reveal(tester, find.byKey(const Key('profile-links-add')));
        await tester.tap(find.byKey(const Key('profile-links-add')));
        await tester.pumpAndSettle();
        await reveal(tester, find.byKey(const Key('profile-link-url-1')));
        await tester.enterText(
          find.byKey(const Key('profile-link-url-1')),
          'example.com',
        );
        await tester.pumpAndSettle();
        expect(find.text(l10n.editProfileLinkInvalid), findsOneWidget);

        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        expect(
          harness.backend.calls('PATCH', '/api/v1/users/me/profile'),
          isEmpty,
        );

        await tester.enterText(
          find.byKey(const Key('profile-link-url-1')),
          'https://b.example',
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        final body =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/users/me/profile')
                      .single
                      .body,
                )
                as Map;
        expect(body['links'], [
          {'url': 'https://a.example', 'label': 'Shop'},
          {'url': 'https://b.example'},
        ]);
        expect(
          body.containsKey('websiteUrl'),
          isFalse,
          reason: 'the list replaces the single website',
        );
        expect(
          harness.backend.calls('PATCH', '/api/v1/privacy/settings'),
          isEmpty,
          reason: 'visibility unchanged',
        );
      },
    );

    testWidgets(
      'untouched links and year choice are not sent, and the birthday is shown',
      (tester) async {
        final (harness, l10n) = await open(
          tester,
          me: {
            'links': [
              {'url': 'https://a.example'},
            ],
            'birthday': {'month': 7, 'day': 4, 'year': 1990},
            'showBirthYear': false,
          },
        );
        await reveal(tester, find.byKey(const Key('edit-profile-bio')));
        await tester.enterText(
          find.byKey(const Key('edit-profile-bio')),
          'Unrelated bio edit',
        );
        await tester.pumpAndSettle();

        await reveal(
          tester,
          find.byKey(const Key('edit-profile-show-birth-year')),
        );
        expect(
          find.text(l10n.editProfileBirthdayDate('July 4, 1990')),
          findsOneWidget,
        );
        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        final first =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/users/me/profile')
                      .single
                      .body,
                )
                as Map;
        expect(first.containsKey('links'), isFalse);
        expect(first.containsKey('showBirthYear'), isFalse);
      },
    );

    testWidgets(
      'the year and who can see the birthday are saved when changed',
      (tester) async {
        final (harness, l10n) = await open(
          tester,
          me: {
            'birthday': {'month': 7, 'day': 4, 'year': 1990},
            'showBirthYear': false,
          },
        );
        await reveal(
          tester,
          find.byKey(const Key('edit-profile-show-birth-year')),
        );
        await tester.tap(find.byKey(const Key('edit-profile-show-birth-year')));
        await tester.pumpAndSettle();
        await reveal(
          tester,
          find.byKey(const Key('edit-profile-birthday-visibility')),
        );
        await tester.tap(
          find.byKey(const Key('edit-profile-birthday-visibility')),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text(l10n.profileFriends).last);
        await tester.pumpAndSettle();

        await tester.tap(find.text(l10n.actionSave));
        await tester.pumpAndSettle();
        final body =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/users/me/profile')
                      .single
                      .body,
                )
                as Map;
        expect(body['showBirthYear'], isTrue);
        final privacy =
            jsonDecode(
                  harness.backend
                      .calls('PATCH', '/api/v1/privacy/settings')
                      .single
                      .body,
                )
                as Map;
        expect(privacy, {
          'changes': {'privacy.profile.birthday_visibility': 'FRIENDS'},
        });
      },
    );

    testWidgets('a minor sees the birthday control locked, with the reason', (
      tester,
    ) async {
      final (_, l10n) = await open(tester, minor: true);
      await reveal(
        tester,
        find.byKey(const Key('edit-profile-birthday-locked')),
      );
      expect(find.text(l10n.editProfileBirthdayMinorLocked), findsOneWidget);
      expect(
        find.byKey(const Key('edit-profile-birthday-visibility')),
        findsNothing,
      );
    });
  });

  testWidgets(
    'language and region saves the reading languages and the translation choice',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on(
          'GET',
          '/api/v1/users/me/preferences',
          (_) => {
            'locale': 'en-IN',
            'timezone': 'Asia/Kolkata',
            'region': 'IN',
            'contentLanguages': ['hi'],
            'translateAutomatically': false,
          },
        )
        ..on(
          'PATCH',
          '/api/v1/users/me/preferences',
          (_) => {
            'locale': 'en-IN',
            'timezone': 'Asia/Kolkata',
            'region': 'IN',
            'contentLanguages': ['hi', 'ta'],
            'translateAutomatically': true,
          },
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const LanguageRegionScreen());
      await tester.pumpAndSettle();

      expect(find.text('हिन्दी'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.byKey(const Key('content-languages-add')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(
        find.byKey(const Key('content-languages-add')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('content-languages-add')));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.byKey(const Key('content-language-option-ta')),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.tap(find.byKey(const Key('content-language-option-ta')));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.byKey(const Key('language-translate')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(find.byKey(const Key('language-translate')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('language-translate')));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.byKey(const Key('language-save')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.ensureVisible(find.byKey(const Key('language-save')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('language-save')));
      await tester.pumpAndSettle();

      final body =
          jsonDecode(
                harness.backend
                    .calls('PATCH', '/api/v1/users/me/preferences')
                    .single
                    .body,
              )
              as Map;
      expect(body, {
        'contentLanguages': ['hi', 'ta'],
        'translateAutomatically': true,
      }, reason: 'only what changed; locale and zone untouched');
      expect(find.text(l10n.languageRegionSaved), findsOneWidget);
    },
  );

  testWidgets(
    'the onboarding language step preselects the account language as a reading language and saves it',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on(
          'GET',
          '/api/v1/users/me/preferences',
          (_) => {
            'locale': 'hi-IN',
            'timezone': 'Asia/Kolkata',
            'region': 'IN',
            'contentLanguages': <String>[],
            'translateAutomatically': false,
          },
        )
        ..on(
          'PATCH',
          '/api/v1/users/me/preferences',
          (_) => {
            'locale': 'hi-IN',
            'timezone': 'Asia/Kolkata',
            'region': 'IN',
            'contentLanguages': ['hi'],
            'translateAutomatically': false,
          },
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const OnboardingScreen());
      await tester.pumpAndSettle();
      for (
        var i = 0;
        i < 12 && find.text(l10n.onboardingLanguagesTitle).evaluate().isEmpty;
        i++
      ) {
        await tester.tap(find.byKey(const Key('onboarding-skip-step')));
        await tester.pumpAndSettle();
      }
      expect(find.text(l10n.onboardingLanguagesTitle), findsOneWidget);
      final editor = find.byKey(const Key('onboarding-content-languages'));
      final list = find
          .ancestor(
            of: find.byType(RadioListTile<String>).first,
            matching: find.byType(Scrollable),
          )
          .first;
      await tester.scrollUntilVisible(editor, 200, scrollable: list);
      expect(
        find.descendant(of: editor, matching: find.text('हिन्दी')),
        findsOneWidget,
      );

      await tester.tap(find.byKey(const Key('onboarding-languages-next')));
      await tester.pumpAndSettle();
      final body =
          jsonDecode(
                harness.backend
                    .calls('PATCH', '/api/v1/users/me/preferences')
                    .single
                    .body,
              )
              as Map;
      expect(
        body,
        {
          'contentLanguages': ['hi'],
        },
        reason:
            'the locale was unchanged, so only the reading languages are sent',
      );
    },
  );
}
