import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/notification_settings_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/users/me/notification-preferences';

Map<String, dynamic> _view(String mode) => {
  'categories': [
    {'category': 'COMMENT', 'inApp': false, 'push': false, 'email': true},
  ],
  'previewMode': mode,
  'pushAvailable': false,
  'emailAvailable': false,
  'customised': true,
};

String? _selection(WidgetTester tester) => tester
    .widget<RadioGroup<String>>(
      find.byWidgetPredicate((w) => w is RadioGroup<String>),
    )
    .groupValue;

List<bool?> _channelValues(WidgetTester tester) => tester
    .widgetList<Checkbox>(find.byType(Checkbox))
    .map((box) => box.value)
    .toList();

void _noExtraWork(
  TestHarness harness, {
  required int reads,
  required int writes,
}) {
  expect(harness.backend.calls('GET', _path), hasLength(reads));
  expect(harness.backend.calls('PATCH', _path), hasLength(writes));
  expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  for (final request in harness.backend.calls('PATCH', _path)) {
    expect(request.followRedirects, isFalse);
    expect(jsonDecode(request.body), {'previewMode': 'GENERIC'});
  }
}

Future<void> _tap(WidgetTester tester, String label) async {
  final target = find.text(label);
  await tester.ensureVisible(target);
  await tester.tap(target);
}

void main() {
  testWidgets(
    'canonical GENERIC is selected by the verified read without an automatic write',
    (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', _path, (_) => _view('GENERIC'));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const NotificationSettingsScreen());
      await tester.pumpAndSettle();

      expect(_selection(tester), 'GENERIC');
      expect(
        find.text(l10n.notificationSettingsScreenPreviewGeneric),
        findsOneWidget,
      );
      _noExtraWork(harness, reads: 1, writes: 0);
    },
  );

  testWidgets(
    'sends only GENERIC and adopts the matching complete receipt without new channel changes',
    (tester) async {
      final harness = TestHarness();
      harness.backend
        ..on('GET', _path, (_) => _view('SENDER_ONLY'))
        ..on(
          'PATCH',
          _path,
          (_) => {
            ..._view('GENERIC'),
            'categories': [
              {
                'category': 'COMMENT',
                'inApp': true,
                'push': true,
                'email': false,
              },
            ],
            'pushAvailable': true,
            'emailAvailable': true,
          },
        );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const NotificationSettingsScreen());
      await tester.pumpAndSettle();

      expect(_selection(tester), 'SENDER_ONLY');
      final channels = _channelValues(tester);
      expect(channels, [false, false, true]);
      await _tap(tester, l10n.notificationSettingsScreenPreviewGeneric);
      await tester.pumpAndSettle();
      _noExtraWork(harness, reads: 1, writes: 1);
      expect(_selection(tester), 'GENERIC');
      expect(_channelValues(tester), channels);
      // Quiet-hours controls extend the list; return to the top to verify the
      // unchanged channel availability notices rather than relying on offscreen layout.
      final scroll = tester.state<ScrollableState>(
        find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable)).first,
      );
      scroll.position.jumpTo(0);
      await tester.pumpAndSettle();
      _noExtraWork(harness, reads: 1, writes: 1);
      expect(find.text(l10n.settingsPushUnavailable), findsOneWidget);
      expect(find.text(l10n.settingsEmailUnavailable), findsOneWidget);
      expect(
        find.text(l10n.notificationPreviewUpdateUnconfirmed),
        findsNothing,
      );
    },
  );

  for (final (name, response) in [
    ('matching but incomplete', FakeBackend.json({'previewMode': 'GENERIC'})),
    ('complete but different mode', FakeBackend.json(_view('FULL'))),
    ('202 accepted only', FakeBackend.json(_view('GENERIC'), 202)),
    (
      'partial range',
      http.Response(
        jsonEncode(_view('GENERIC')),
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'bytes 0-100/200',
        },
      ),
    ),
    ('malformed JSON', http.Response('invalid', 200)),
    ('session refused', FakeBackend.json(null, 401)),
    ('redirect', http.Response('', 307, headers: {'location': _path})),
    ('upstream unavailable', FakeBackend.json(null, 503)),
  ]) {
    testWidgets('unconfirmed $name retains selection and permits a read only', (
      tester,
    ) async {
      final harness = TestHarness();
      var reads = 0;
      harness.backend
        ..on('GET', _path, (request) {
          reads++;
          if (reads > 1) expect(request.followRedirects, isFalse);
          if (reads == 1) return _view('SENDER_ONLY');
          if (reads == 2) return FakeBackend.json({}, 200);
          return _view('FULL');
        })
        ..on('PATCH', _path, (_) => response);
      await harness.boot();
      final l10n = await english();
      await pumpScreen(tester, harness, const NotificationSettingsScreen());
      await tester.pumpAndSettle();
      await _tap(tester, l10n.notificationSettingsScreenPreviewGeneric);
      await tester.pumpAndSettle();

      _noExtraWork(harness, reads: 1, writes: 1);
      expect(_selection(tester), 'SENDER_ONLY');
      expect(
        find.text(l10n.notificationPreviewUpdateUnconfirmed),
        findsOneWidget,
      );
      await _tap(tester, l10n.notificationPreviewCheckCurrent);
      await tester.pumpAndSettle();
      _noExtraWork(harness, reads: 2, writes: 1);
      expect(_selection(tester), 'SENDER_ONLY');
      expect(
        find.text(l10n.notificationPreviewUpdateUnconfirmed),
        findsOneWidget,
      );
      await _tap(tester, l10n.notificationPreviewCheckCurrent);
      await tester.pumpAndSettle();
      _noExtraWork(harness, reads: 3, writes: 1);
      expect(_selection(tester), 'FULL');
      expect(
        find.text(l10n.notificationPreviewUpdateUnconfirmed),
        findsNothing,
      );
    });
  }

  for (final changeActor in [false, true]) {
    testWidgets(
      'late receipt after relock does not adopt another epoch: $changeActor',
      (tester) async {
        final harness = TestHarness();
        final held = Completer<Object?>();
        harness.backend
          ..on('GET', _path, (_) => _view('SENDER_ONLY'))
          ..on('PATCH', _path, (_) => held.future);
        await harness.boot();
        final l10n = await english();
        await pumpScreen(tester, harness, const NotificationSettingsScreen());
        await tester.pumpAndSettle();
        await _tap(tester, l10n.notificationSettingsScreenPreviewGeneric);
        await tester.pump();
        _noExtraWork(harness, reads: 1, writes: 1);

        if (changeActor) {
          harness.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {...viewerProfile, 'userId': 'separate-fixture-account'},
          );
        }
        await harness.services.session.adoptSession(
          const TokenPair(
            accessToken: 'new-fixture-access',
            refreshToken: 'new-fixture-refresh',
          ),
        );
        held.complete(_view('GENERIC'));
        await tester.pumpAndSettle();
        _noExtraWork(harness, reads: 1, writes: 1);
        if (changeActor) {
          expect(
            find.byWidgetPredicate((w) => w is RadioGroup<String>),
            findsNothing,
          );
        } else {
          expect(_selection(tester), 'SENDER_ONLY');
          expect(
            find.text(l10n.notificationPreviewUpdateUnconfirmed),
            findsOneWidget,
          );
        }
      },
    );
  }
}
