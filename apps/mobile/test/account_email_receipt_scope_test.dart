import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/account_screen.dart';

import 'support/harness.dart';

const contact = '/api/v1/auth/contact/email';
const phone = '/api/v1/auth/contact/phone';
const changeId = '00000000-0000-4000-8000-000000000701';
const confirm = '$contact/$changeId/confirm';
const fixtureEmail = 'synthetic-email@example.invalid';
const fixtureNotice = 'Synthetic uniform code notice';
const fixturePhone = '+00 •••• 01';
const emailTile = Key('account-email');
const emailField = Key('account-email-new');
const codeField = Key('account-email-code');
const submit = Key('account-email-submit');

Map<String, Object?> requestReceipt() => {
  'changeId': changeId,
  'validFor': 'PT10M',
  'notice': fixtureNotice,
};
Map<String, Object?> mask() => {
  'available': true,
  'number': fixturePhone,
  'lastDigits': '01',
  'confirmWith': 'password',
  'allowedPrefixes': ['+00'],
};

Future<void> open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
}) async {
  tester.view.physicalSize = const Size(800, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester, h, const AccountScreen());
  if (settle) await tester.pumpAndSettle();
}

Future<void> replaceOwner(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-email-access',
      refreshToken: 'replacement-email-refresh',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-email-owner'},
  );
  await h.services.session.refreshProfile();
}

Future<void> request(WidgetTester tester) async {
  await tester.tap(find.byKey(emailTile));
  await tester.pumpAndSettle();
  await tester.enterText(find.byKey(emailField), fixtureEmail);
  await tester.tap(find.byKey(submit));
  await tester.pumpAndSettle();
}

void main() {
  test(
    'exact email request and proof receipt require right status, UUID and nonnegative integer count',
    () async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await h.boot();
      h.backend.on('POST', contact, (request) {
        expect(jsonDecode(request.body), {'newEmail': fixtureEmail});
        return requestReceipt();
      });
      final started = await h.services.account.requestEmailChange(fixtureEmail);
      expect(started.changeId, changeId);
      expect(started.notice, fixtureNotice);
      for (final response in [
        FakeBackend.json(requestReceipt(), 201),
        {...requestReceipt(), 'changeId': ''},
        {'changeId': changeId, 'notice': fixtureNotice},
      ]) {
        h.backend.on('POST', contact, (_) => response);
        await expectLater(
          h.services.account.requestEmailChange(fixtureEmail),
          throwsA(isA<ApiException>()),
        );
      }
      for (final response in [
        <String, Object?>{},
        {'otherSessionsEnded': -1},
        {'otherSessionsEnded': 1.5},
        FakeBackend.json({'otherSessionsEnded': 2}, 201),
      ]) {
        h.backend.on('POST', confirm, (_) => response);
        await expectLater(
          h.services.account.confirmEmailChange(
            changeId: changeId,
            newEmail: fixtureEmail,
            code: '000000',
          ),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on('POST', confirm, (request) {
        expect(jsonDecode(request.body), {
          'newEmail': fixtureEmail,
          'code': '000000',
        });
        return {'otherSessionsEnded': 2};
      });
      expect(
        await h.services.account.confirmEmailChange(
          changeId: changeId,
          newEmail: fixtureEmail,
          code: '000000',
        ),
        2,
      );
    },
  );

  testWidgets('actual email proof end to end displays only confirmed count', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend
      ..on('GET', phone, (_) => mask())
      ..on('POST', contact, (_) => requestReceipt())
      ..on('POST', confirm, (req) {
        expect(jsonDecode(req.body), {
          'newEmail': fixtureEmail,
          'code': '000000',
        });
        return {'otherSessionsEnded': 2};
      });
    await open(tester, h);
    await request(tester);
    expect(find.text(fixtureNotice), findsOneWidget);
    expect(find.byKey(codeField), findsOneWidget);
    expect(find.text((await english()).accountEmailChanged(2)), findsNothing);
    await tester.enterText(find.byKey(codeField), '000000');
    await tester.tap(find.byKey(submit));
    await tester.pumpAndSettle();
    expect(h.backend.calls('POST', confirm), hasLength(1));
    expect(find.text((await english()).accountEmailChanged(2)), findsOneWidget);
  });

  testWidgets('malformed request receipt does not advance to code step', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('POST', contact, (_) => {'notice': fixtureNotice});
    await open(tester, h);
    await request(tester);
    expect(find.byKey(codeField), findsNothing);
    expect(find.byKey(emailField), findsOneWidget);
    expect(find.text(fixtureNotice), findsNothing);
    expect(h.backend.calls('POST', confirm), isEmpty);
  });

  testWidgets(
    'masked phone and pending email form retire on owner replacement',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', phone, (_) => mask())
        ..on('POST', contact, (_) => requestReceipt());
      await open(tester, h);
      expect(find.text(fixturePhone), findsOneWidget);
      await request(tester);
      expect(find.byKey(codeField), findsOneWidget);
      await replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.byKey(codeField), findsNothing);
      expect(find.byKey(emailField), findsNothing);
      expect(find.text(fixtureEmail), findsNothing);
      expect(find.text(fixturePhone), findsNothing);
      expect(find.byKey(submit), findsNothing);
      expect(h.backend.calls('POST', confirm), isEmpty);
    },
  );

  testWidgets(
    'late email proof response cannot show success for replacement owner',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      h.backend
        ..on('POST', contact, (_) => requestReceipt())
        ..on('POST', confirm, (_) => held.future);
      await open(tester, h);
      await request(tester);
      await tester.enterText(find.byKey(codeField), '000000');
      await tester.tap(find.byKey(submit));
      await tester.pump();
      expect(h.backend.calls('POST', confirm), hasLength(1));
      await replaceOwner(h);
      held.complete({'otherSessionsEnded': 2});
      await tester.pumpAndSettle();
      expect(find.text((await english()).accountEmailChanged(2)), findsNothing);
      expect(find.byKey(emailField), findsNothing);
    },
  );

  testWidgets(
    'late masked phone receipt does not repopulate old account number',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      h.backend.on('GET', phone, (_) => held.future);
      await open(tester, h, settle: false);
      for (var i = 0; i < 10 && h.backend.calls('GET', phone).isEmpty; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
      expect(h.backend.calls('GET', phone), hasLength(1));
      await replaceOwner(h);
      held.complete(mask());
      await tester.pumpAndSettle();
      expect(find.text(fixturePhone), findsNothing);
    },
  );
}
