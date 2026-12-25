import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/notification_settings_screen.dart';

import 'support/harness.dart';

const route = '/api/v1/users/me/notification-preferences';

Map<String, Object?> view({
  bool app = false,
  bool push = false,
  bool email = false,
  bool pushAvailable = true,
  bool emailAvailable = true,
  int? start,
  int? end,
}) => {
  'categories': [
    {'category': 'FOLLOW', 'inApp': app, 'push': push, 'email': email},
  ],
  'previewMode': 'GENERIC',
  'pushAvailable': pushAvailable,
  'emailAvailable': emailAvailable,
  'customised': true,
  'quietHoursStart': start,
  'quietHoursEnd': end,
};

Future<void> open(WidgetTester tester, TestHarness h) async {
  tester.view.physicalSize = const Size(800, 1100);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await h.boot();
  await pumpScreen(tester, h, const NotificationSettingsScreen());
  await tester.pumpAndSettle();
}

List<Checkbox> boxes(WidgetTester tester) =>
    tester.widgetList<Checkbox>(find.byType(Checkbox)).toList();
Future<void> replaceOwner(TestHarness h, {bool other = true}) async {
  if (other) {
    h.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'replacement-notification-owner'},
    );
  }
  await h.services.session.adoptSession(
    const TokenPair(
      accessToken: 'replacement-notification-access',
      refreshToken: 'replacement-notification-refresh',
    ),
  );
}

void main() {
  test(
    'native category payload uses enabled channel sets and exact full response',
    () async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      await h.boot();
      h.backend.on('PATCH', route, (req) {
        expect(jsonDecode(req.body), {
          'categories': {
            'FOLLOW': ['IN_APP', 'EMAIL'],
          },
        });
        return view(app: true, email: true);
      });
      final confirmed = await h.services.account.updateNotificationPreferences(
        categories: {
          'FOLLOW': {'inApp': true, 'push': false, 'email': true},
        },
      );
      expect(confirmed.categories.single.email, isTrue);
      h.backend.on('PATCH', route, (req) {
        expect(jsonDecode(req.body), {
          'categories': {'FOLLOW': <String>[]},
        });
        return view();
      });
      await h.services.account.updateNotificationPreferences(
        categories: {
          'FOLLOW': {'inApp': false, 'push': false, 'email': false},
        },
      );
      await expectLater(
        h.services.account.updateNotificationPreferences(
          categories: {
            'SECURITY_ALERT': {'inApp': false, 'push': false, 'email': false},
          },
        ),
        throwsA(isA<ApiException>()),
      );
      expect(h.backend.calls('PATCH', route), hasLength(2));
      h.backend.on('PATCH', route, (_) => {'categories': []});
      await expectLater(
        h.services.account.updateNotificationPreferences(clearQuietHours: true),
        throwsFormatException,
      );
    },
  );

  testWidgets(
    'channel toggle rereads latest and preserves sibling channels in exact native set',
    (tester) async {
      final h = TestHarness();
      var reads = 0;
      h.backend
        ..on(
          'GET',
          route,
          (_) => ++reads == 1 ? view() : view(push: true, email: true),
        )
        ..on('PATCH', route, (req) {
          expect(jsonDecode(req.body), {
            'categories': {
              'FOLLOW': ['IN_APP', 'PUSH', 'EMAIL'],
            },
          });
          return view(app: true, push: true, email: true);
        });
      await open(tester, h);
      expect(boxes(tester).map((box) => box.value), [false, false, false]);
      await tester.tap(find.byType(Checkbox).first);
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', route), hasLength(2));
      expect(h.backend.calls('PATCH', route), hasLength(1));
      expect(boxes(tester).map((box) => box.value), [true, true, true]);
    },
  );

  testWidgets(
    'malformed mutation leaves previous values historical and disables changes until exact read',
    (tester) async {
      final h = TestHarness();
      h.backend
        ..on('GET', route, (_) => view())
        ..on('PATCH', route, (_) => FakeBackend.json(view(app: true), 202));
      await open(tester, h);
      await tester.tap(find.byType(Checkbox).first);
      await tester.pumpAndSettle();
      final words = await english();
      expect(boxes(tester).first.value, isFalse);
      expect(boxes(tester).every((box) => box.onChanged == null), isTrue);
      expect(
        find.text(words.notificationPreferencesRefreshRequired),
        findsOneWidget,
      );
      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
      expect(boxes(tester).first.onChanged, isNotNull);
      expect(h.backend.calls('PATCH', route), hasLength(1));
    },
  );

  testWidgets(
    'held latest-read after tap cannot write replacement owner settings',
    (tester) async {
      final h = TestHarness();
      final held = Completer<Object?>();
      var reads = 0;
      h.backend.on('GET', route, (_) => ++reads == 1 ? view() : held.future);
      await open(tester, h);
      await tester.tap(find.byType(Checkbox).first);
      await tester.pump();
      expect(h.backend.calls('GET', route), hasLength(2));
      await replaceOwner(h);
      held.complete(view(push: true, email: true));
      await tester.pumpAndSettle();
      expect(find.byType(Checkbox), findsNothing);
      expect(h.backend.calls('PATCH', route), isEmpty);
    },
  );

  testWidgets(
    'same actor new credentials display historical preview only and disable stale channel writes',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', route, (_) => view(app: true));
      await open(tester, h);
      await replaceOwner(h, other: false);
      await tester.pumpAndSettle();
      expect(boxes(tester).first.value, isTrue);
      expect(boxes(tester).every((box) => box.onChanged == null), isTrue);
      expect(
        find.text((await english()).notificationPreferencesRefreshRequired),
        findsOneWidget,
      );
      expect(h.backend.calls('PATCH', route), isEmpty);
      await tester.tap(find.text((await english()).actionRetry));
      await tester.pumpAndSettle();
      expect(boxes(tester).first.onChanged, isNotNull);
    },
  );

  testWidgets(
    'quiet hours can be set and explicitly cleared using exact native fields',
    (tester) async {
      final h = TestHarness();
      int? start;
      int? end;
      h.backend
        ..on('GET', route, (_) => view(start: start, end: end))
        ..on('PATCH', route, (req) {
          final body = jsonDecode(req.body);
          if (body['clearQuietHours'] == true) {
            expect(body, {'clearQuietHours': true});
            start = null;
            end = null;
          } else {
            expect(body, {'quietHoursStart': 22, 'quietHoursEnd': 7});
            start = 22;
            end = 7;
          }
          return view(start: start, end: end);
        });
      await open(tester, h);
      final words = await english();
      await tester.ensureVisible(find.text(words.notificationQuietSet));
      await tester.tap(find.text(words.notificationQuietSet));
      await tester.pumpAndSettle();
      final dropdowns = tester
          .widgetList<DropdownButton<int>>(
            find.byWidgetPredicate((w) => w is DropdownButton<int>),
          )
          .toList();
      expect(dropdowns.map((item) => item.value), [22, 7]);
      await tester.tap(find.widgetWithText(TextButton, words.actionSave));
      await tester.pumpAndSettle();
      expect(find.text('22:00 – 07:00'), findsOneWidget);
      await tester.ensureVisible(
        find.text(words.notificationSettingsScreenTurnOff),
      );
      await tester.tap(find.text(words.notificationSettingsScreenTurnOff));
      await tester.pumpAndSettle();
      expect(h.backend.calls('PATCH', route), hasLength(2));
      expect(find.text('22:00 – 07:00'), findsNothing);
    },
  );

  testWidgets('quiet hours editing dialog retires before stale account write', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', route, (_) => view());
    await open(tester, h);
    final words = await english();
    await tester.ensureVisible(find.text(words.notificationQuietSet));
    await tester.tap(find.text(words.notificationQuietSet));
    await tester.pumpAndSettle();
    expect(find.text(words.notificationQuietStart), findsOneWidget);
    await replaceOwner(h);
    await tester.pumpAndSettle();
    expect(find.text(words.notificationQuietStart), findsNothing);
    expect(find.widgetWithText(TextButton, words.actionSave), findsNothing);
    expect(h.backend.calls('PATCH', route), isEmpty);
  });
  testWidgets('held category PATCH cannot adopt another actor receipt', (
    tester,
  ) async {
    final h = TestHarness();
    final held = Completer<Object?>();
    h.backend
      ..on('GET', route, (_) => view())
      ..on('PATCH', route, (_) => held.future);
    await open(tester, h);
    await tester.tap(find.byType(Checkbox).first);
    for (var i = 0; i < 10 && h.backend.calls('PATCH', route).isEmpty; i++) {
      await tester.pump(const Duration(milliseconds: 20));
    }
    expect(h.backend.calls('PATCH', route), hasLength(1));
    await replaceOwner(h);
    held.complete(view(app: true, push: true, email: true));
    await tester.pumpAndSettle();
    expect(find.byType(Checkbox), findsNothing);
  });
}
