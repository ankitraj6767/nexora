import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/profile/edit_profile_screen.dart';

import 'support/harness.dart';
import 'support/own_profile_fixture.dart';

const me = '/api/v1/users/me',
    patch = '$me/profile',
    privacy = '/api/v1/privacy/settings';
const birthdayKey = 'privacy.profile.birthday_visibility';
const imageId = '00000000-0000-4000-8000-000000000f01';
Map<String, Object?> privacyView({
  String value = 'NO_ONE',
  bool minor = false,
  bool missing = false,
}) => {
  'settings': missing
      ? []
      : [
          {
            'key': birthdayKey,
            'kind': 'LEVEL',
            'value': value,
            'defaultValue': 'NO_ONE',
            'explicit': true,
          },
        ],
  'minor': minor,
};

class Fixture {
  Fixture(this.h, this.current);
  final TestHarness h;
  Map<String, Object?> current;
}

Future<Fixture> fixture([Map<String, Object?> fields = const {}]) async {
  final h = TestHarness(), f = Fixture(h, ownProfile(fields));
  h.backend
    ..on('GET', me, (_) => f.current)
    ..on('PATCH', patch, (r) {
      f.current = applyOwnPatch(
        f.current,
        Map<String, dynamic>.from(jsonDecode(r.body) as Map),
      );
      return f.current;
    })
    ..on('GET', privacy, (_) => privacyView())
    ..on(
      'PATCH',
      privacy,
      (r) => privacyView(
        value: jsonDecode(r.body)['changes'][birthdayKey] as String,
      ),
    );
  await h.boot();
  return f;
}

Future<void> open(WidgetTester t, Fixture f) async {
  await pumpScreen(t, f.h, const EditProfileScreen());
  await t.pumpAndSettle();
}

Future<void> reveal(WidgetTester t, Finder finder) async {
  await t.scrollUntilVisible(
    finder,
    150,
    scrollable: find.byType(Scrollable).first,
  );
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
}

Future<void> change(WidgetTester t, String key, String value) async {
  final field = find.byKey(Key(key));
  await reveal(t, field);
  await t.enterText(field, value);
  await t.pumpAndSettle();
}

Future<void> choosePrivacy(WidgetTester t, String label) async {
  final control = find.byKey(const Key('edit-profile-birthday-visibility'));
  await reveal(t, control);
  await t.tap(control);
  await t.pumpAndSettle();
  await t.tap(find.text(label).last);
  await t.pumpAndSettle();
}

Future<void> replace(Fixture f) async {
  f.current = ownProfile({
    'userId': 'replacement-owner',
    'displayName': 'Replacement profile',
  });
  await f.h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-access',
      refreshToken: 'replacement-refresh',
    ),
  );
}

void main() {
  test(
    'exact own native profile200 identity and desired sparse fields, ordered links, explicit clear',
    () async {
      final f = await fixture({'bio': 'Old bio', 'avatarMediaId': imageId});
      final s = f.h.services.profiles;
      expect((await s.ownExact('u-me')).bio, 'Old bio');
      final receipt = await s.updateOwnExact('u-me', {
        'displayName': 'New name',
        'bio': '',
        'links': [
          {'url': 'https://a.example', 'label': 'A'},
          {'url': 'https://b.example'},
        ],
        'showBirthYear': true,
      });
      expect(receipt.displayName, 'New name');
      expect(receipt.bio, isNull);
      expect(receipt.links.map((link) => link.url), [
        'https://a.example',
        'https://b.example',
      ]);
      expect(receipt.websiteUrl, 'https://a.example');
      expect(receipt.showBirthYear, isTrue);
      expect(
        (await s.updateOwnExact('u-me', {'clearAvatar': true})).avatarMediaId,
        isNull,
      );
      f.h.backend.on('PATCH', patch, (_) => f.current);
      await expectLater(
        s.updateOwnExact('u-me', {'bio': 'Different wanted value'}),
        throwsFormatException,
      );
      await expectLater(
        s.updateOwnExact('u-me', {
          'links': [
            {'url': 'https://b.example'},
            {'url': 'https://a.example', 'label': 'A'},
          ],
        }),
        throwsFormatException,
      );
      final calls = f.h.backend.calls('PATCH', patch).length;
      await expectLater(
        s.updateOwnExact('wrong-owner', {'bio': 'No'}),
        throwsFormatException,
      );
      expect(f.h.backend.calls('PATCH', patch), hasLength(calls));
      f.h.backend.on(
        'GET',
        me,
        (_) => {...f.current, 'relationshipLabel': 'NONE'},
      );
      await expectLater(s.ownExact('u-me'), throwsFormatException);
    },
  );

  testWidgets(
    'current old profile owns text, but owner replacement retires entire form',
    (t) async {
      final f = await fixture({
        'displayName': 'Prior private name',
        'bio': 'Prior private biography',
      });
      final l = await english();
      await open(t, f);
      await reveal(t, find.byKey(const Key('edit-profile-bio')));
      expect(find.text('Prior private biography'), findsOneWidget);
      await replace(f);
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text('Prior private biography'), findsNothing);
      expect(find.text('Replacement profile'), findsNothing);
      final save = find.widgetWithText(FilledButton, l.actionSave);
      expect(t.widget<FilledButton>(save).onPressed, isNull);
      expect(f.h.backend.calls('PATCH', patch), isEmpty);
    },
  );

  testWidgets(
    'late previous owner profile receipt cannot dispatch birthday privacy under replacement owner',
    (t) async {
      final f = await fixture({
            'birthday': {'month': 7, 'day': 4, 'year': 1990},
          }),
          held = Completer<Object?>();
      final l = await english();
      final old = f.current;
      f.h.backend.on('PATCH', patch, (_) => held.future);
      await open(t, f);
      await change(t, 'edit-profile-display-name', 'Edited private name');
      await choosePrivacy(t, l.profileFriends);
      await t.tap(find.text(l.actionSave));
      await t.pump();
      expect(f.h.backend.calls('PATCH', patch), hasLength(1));
      expect(f.h.backend.calls('PATCH', privacy), isEmpty);
      await replace(f);
      held.complete(applyOwnPatch(old, {'displayName': 'Edited private name'}));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text(l.editProfileUpdated), findsNothing);
      expect(find.text('Edited private name'), findsNothing);
      expect(f.h.backend.calls('PATCH', privacy), isEmpty);
      expect(f.h.services.session.me?.userId, 'replacement-owner');
    },
  );

  testWidgets(
    'same owner replaced credential epoch retires old private draft and prevents dispatch',
    (t) async {
      final f = await fixture();
      final l = await english();
      await open(t, f);
      await change(t, 'edit-profile-bio', 'Private unsaved text');
      await f.h.services.api.setTokens(
        const TokenPair(
          accessToken: 'new-credential',
          refreshToken: 'new-refresh',
        ),
      );
      await f.h.services.session.refreshProfile();
      await t.pumpAndSettle();
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
      expect(find.text('Private unsaved text'), findsNothing);
      expect(f.h.backend.calls('PATCH', patch), isEmpty);
    },
  );

  testWidgets(
    'actual profile receipt and uncertain birthday privacy are independent; current review never repeats profile write',
    (t) async {
      final f = await fixture({
        'birthday': {'month': 7, 'day': 4, 'year': 1990},
      });
      final l = await english();
      f.h.backend.on('PATCH', privacy, (_) => http.Response('{}', 503));
      await open(t, f);
      await change(t, 'edit-profile-display-name', 'Confirmed new name');
      await choosePrivacy(t, l.profileFriends);
      await t.tap(find.text(l.actionSave));
      await t.pumpAndSettle();
      expect(find.text(l.editProfilePrivacyPartial), findsOneWidget);
      expect(f.h.services.session.me?.displayName, 'Confirmed new name');
      expect(f.h.backend.calls('PATCH', patch), hasLength(1));
      expect(f.h.backend.calls('PATCH', privacy), hasLength(1));
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', patch), hasLength(1));
      expect(f.h.backend.calls('PATCH', privacy), hasLength(1));
    },
  );

  testWidgets(
    'fresh touched field changed before dispatch, no overwrite and explicit current review',
    (t) async {
      final f = await fixture({'bio': 'Original biography'});
      final l = await english();
      await open(t, f);
      await change(t, 'edit-profile-bio', 'Local edited biography');
      f.current = ownProfile({'bio': 'New server biography'});
      await t.tap(find.text(l.actionSave));
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', patch), isEmpty);
      expect(find.text(l.editProfileReviewChanged), findsOneWidget);
      await t.tap(find.text(l.editProfileReviewCurrent));
      await t.pumpAndSettle();
      await reveal(t, find.byKey(const Key('edit-profile-bio')));
      expect(find.text('New server biography'), findsOneWidget);
    },
  );

  testWidgets(
    'untouched concurrent name retained: exact only changed biography sent and current receipt adopted',
    (t) async {
      final f = await fixture({'displayName': 'Initial server name'});
      final l = await english();
      await open(t, f);
      await change(t, 'edit-profile-bio', 'New sparse biography');
      f.current = ownProfile({'displayName': 'Other device name'});
      await t.tap(find.text(l.actionSave));
      await t.pumpAndSettle();
      expect(jsonDecode(f.h.backend.calls('PATCH', patch).single.body), {
        'bio': 'New sparse biography',
      });
      expect(f.h.services.session.me?.displayName, 'Other device name');
      expect(f.h.services.session.me?.bio, 'New sparse biography');
      expect(find.text(l.editProfileUpdated), findsOneWidget);
    },
  );

  testWidgets(
    'untouched profile no mutation; missing privacy key not invented as NO_ONE',
    (t) async {
      final f = await fixture();
      final l = await english();
      f.h.backend.on('GET', privacy, (_) => privacyView(missing: true));
      await open(t, f);
      await reveal(t, find.text(l.editProfileBirthdayUnavailable));
      expect(
        find.byKey(const Key('edit-profile-birthday-visibility')),
        findsNothing,
      );
      await t.tap(find.text(l.actionSave));
      await t.pumpAndSettle();
      expect(find.text(l.editProfileNoChanges), findsOneWidget);
      expect(f.h.backend.calls('PATCH', patch), isEmpty);
      expect(f.h.backend.calls('PATCH', privacy), isEmpty);
    },
  );

  testWidgets(
    'old photo removal dialog cannot clear replacement account image',
    (t) async {
      final f = await fixture({'avatarMediaId': imageId});
      final l = await english();
      await open(t, f);
      final remove = find.text(l.editProfileRemovePhoto);
      await reveal(t, remove);
      await t.tap(remove);
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      await replace(f);
      await t.pumpAndSettle();
      final confirm = find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text(l.actionRemove),
      );
      expect(confirm, findsNothing);
      await t.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(l.actionCancel),
        ),
      );
      await t.pumpAndSettle();
      expect(f.h.backend.calls('PATCH', patch), isEmpty);
      expect(find.text(l.editProfileScopeUnavailable), findsOneWidget);
    },
  );
}
