import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/security_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/auth/signins';
const _mfa = '/api/v1/auth/mfa';
const _unavailable = 'Recent sign-ins couldn’t be checked.';
const _success = {'outcome': 'SUCCESS', 'at': '2026-12-10T08:01:00.123456789Z'};
const _failed = {'outcome': 'FAILED_MFA', 'at': '2026-12-09T08:01:00Z'};
final _retry = find.byKey(const Key('sign-in-history-retry'));

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
}) async {
  h.backend.on('GET', _mfa, (_) => <String, Object>{});
  await h.boot();
  await pumpScreen(tester, h, const SecurityScreen());
  if (settle) await tester.pumpAndSettle();
}

Future<void> _showHistory(WidgetTester tester) async {
  final words = await english();
  final scrollable = find.byWidgetPredicate(
    (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
  );
  final position = tester.state<ScrollableState>(scrollable).position;
  final title = find.text(words.settingsSignInHistory.toUpperCase());
  for (var frame = 0; frame < 12 && title.evaluate().isEmpty; frame++) {
    position.jumpTo(position.pixels + 185);
    await tester.pumpAndSettle();
  }
  expect(title, findsOneWidget);
  await tester.ensureVisible(title);
  await tester.pumpAndSettle();
}

void _readsOnly(TestHarness h, int count) {
  final requests = h.backend.calls('GET', _path);
  expect(requests, hasLength(count));
  for (final r in requests) {
    expect(r.followRedirects, isFalse);
    expect(r.url.queryParameters, {'limit': '30'});
  }
  expect(h.backend.calls('GET', _mfa), hasLength(1));
  expect(h.backend.requests.where((r) => r.method != 'GET'), isEmpty);
}

void main() {
  for (final (name, bad) in <(String, Object)>[
    ('non-list', <String, Object>{}),
    (
      'one incomplete row',
      [
        _success,
        {'at': _success['at']},
      ],
    ),
    (
      'one unknown outcome',
      [
        {..._success, 'outcome': 'UNVERIFIED'},
      ],
    ),
    (
      'impossible date',
      [
        {..._success, 'at': '2027-02-31T08:01:00Z'},
      ],
    ),
    (
      'partial',
      http.Response('[]', 206, headers: {'content-type': 'application/json'}),
    ),
    (
      'ranged',
      http.Response(
        '[]',
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'bytes 0-1/105',
        },
      ),
    ),
    ('401 no auth replay', FakeBackend.json(null, 401)),
    ('503', FakeBackend.json(null, 503)),
  ]) {
    testWidgets('$name shows unavailable, and Retry reads only history', (
      tester,
    ) async {
      final h = TestHarness();
      var attempt = 0;
      h.backend.on('GET', _path, (_) => ++attempt == 1 ? bad : <Object>[]);
      await _open(tester, h);
      await _showHistory(tester);
      final words = await english();
      expect(find.text(words.securityScreenNothingRecorded), findsNothing);
      expect(find.text(words.securityScreenSignedIn), findsNothing);
      expect(find.text(words.securityScreenFailedSignIn), findsNothing);
      expect(find.text(_unavailable), findsOneWidget);
      _readsOnly(h, 1);
      final otherReads = [
        for (final r in h.backend.requests)
          if (r.url.path != _path) r.url.path,
      ];
      await tester.ensureVisible(_retry);
      await tester.tap(_retry);
      await tester.pumpAndSettle();
      expect(find.text(_unavailable), findsNothing);
      expect(find.text(words.securityScreenNothingRecorded), findsOneWidget);
      _readsOnly(h, 2);
      expect([
        for (final r in h.backend.requests)
          if (r.url.path != _path) r.url.path,
      ], otherReads);
    });
  }

  testWidgets(
    'an exact list shows true success and failure but no added metadata',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _path,
        (_) => [
          {
            ..._success,
            'newDevice': true,
            'currentSession': false,
            'appVersion': 'fixture-app',
          },
          _failed,
        ],
      );
      await _open(tester, h);
      await _showHistory(tester);
      final words = await english();
      expect(find.text(words.securityScreenSignedIn), findsOneWidget);
      final scrollable = find.byWidgetPredicate(
        (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
      );
      final position = tester.state<ScrollableState>(scrollable).position;
      position.jumpTo(position.pixels + 70);
      await tester.pumpAndSettle();
      expect(find.text(words.securityScreenFailedSignIn), findsOneWidget);
      expect(find.textContaining('fixture-app'), findsNothing);
      _readsOnly(h, 1);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets('retired history response is not displayed ($sameActor)', (
      tester,
    ) async {
      final h = TestHarness();
      final pending = Completer<Object?>();
      h.backend.on('GET', _path, (_) => pending.future);
      await _open(tester, h, settle: false);
      await tester.pump();
      expect(h.backend.calls('GET', _path), hasLength(1));
      if (sameActor) {
        await h.services.api.setTokens(
          const TokenPair(
            accessToken: 'synthetic-history-new-session',
            refreshToken: 'synthetic-history-new-refresh',
          ),
        );
      } else {
        h.backend.on(
          'GET',
          '/api/v1/users/me',
          (_) => {
            ...viewerProfile,
            'userId': 'synthetic-other-history',
            'handle': 'otherhistory',
          },
        );
        await h.services.session.refreshProfile();
      }
      pending.complete([_success]);
      await tester.pumpAndSettle();
      await _showHistory(tester);
      final words = await english();
      expect(find.text(_unavailable), findsOneWidget);
      expect(find.text(words.securityScreenSignedIn), findsNothing);
      expect(find.text(words.securityScreenNothingRecorded), findsNothing);
      _readsOnly(h, 1);
    });
  }
}
