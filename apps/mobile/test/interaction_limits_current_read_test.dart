import 'dart:async';
import 'dart:convert';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/interaction_limits_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/users/me/interaction-limits';
const _off = {
  'active': false,
  'surfaces': <String>[],
  'nonFollowers': false,
  'recentFollowers': false,
};
const _active = {
  'active': true,
  'enabledAt': '2026-12-01T09:30:00.123456789Z',
  'expiresAt': '2026-12-08T09:30:00.123456789Z',
  'surfaces': ['COMMENTS', 'MENTIONS'],
  'nonFollowers': false,
  'recentFollowers': true,
};
final _save = find.byKey(const Key('interaction-limits-save'));

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
}) async {
  await h.boot();
  await pumpScreen(tester, h, const InteractionLimitsScreen());
  if (settle) await tester.pumpAndSettle();
}

void _onlyReads(TestHarness h, int n) {
  final requests = h.backend.calls('GET', _path);
  expect(requests, hasLength(n));
  expect(requests.every((request) => !request.followRedirects), isTrue);
  expect(h.backend.calls('PUT', _path), isEmpty);
  expect(h.backend.calls('DELETE', _path), isEmpty);
  expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
}

void main() {
  for (final (tag, result) in <(String, Object)>[
    ('no object', <Object>[]),
    ('missing active and flags', <String, Object>{}),
    ('partial OFF', {'active': false}),
    ('contradictory OFF', {..._off, 'nonFollowers': true}),
    (
      'nonempty OFF',
      {
        ..._off,
        'surfaces': ['COMMENTS'],
      },
    ),
    (
      'unknown active surface',
      {
        ..._active,
        'surfaces': ['FUTURE'],
      },
    ),
    (
      'duplicate active surface',
      {
        ..._active,
        'surfaces': ['COMMENTS', 'COMMENTS'],
      },
    ),
    (
      'invalid active expiry',
      {..._active, 'expiresAt': '2026-02-31T09:30:00Z'},
    ),
    ('202', FakeBackend.json(_off, 202)),
    ('206', FakeBackend.json(_off, 206)),
    (
      'non-JSON content type',
      http.Response(
        jsonEncode(_off),
        200,
        headers: {'content-type': 'text/plain'},
      ),
    ),
    (
      'ranged JSON',
      http.Response(
        jsonEncode(_off),
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'bytes 0-50/120',
        },
      ),
    ),
    ('401', FakeBackend.json(null, 401)),
  ]) {
    testWidgets('$tag never looks OFF/ACTIVE until an exact retry', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on('GET', _path, (_) => ++reads == 1 ? result : _off);
      await _open(tester, h);
      final words = await english();
      expect(find.text(words.interactionLimitsStatusOff), findsNothing);
      expect(find.textContaining('On until'), findsNothing);
      expect(_save, findsNothing);
      expect(find.text(words.stateErrorGeneric), findsOneWidget);
      _onlyReads(h, 1);

      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
      expect(find.text(words.interactionLimitsStatusOff), findsOneWidget);
      expect(find.text(words.stateErrorGeneric), findsNothing);
      _onlyReads(h, 2);
    });
  }

  testWidgets(
    'an exact active read preserves native status and allowed scope',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', _path, (_) => _active);
      await _open(tester, h);
      final words = await english();
      expect(find.text(words.interactionLimitsStatusOff), findsNothing);
      expect(find.textContaining('On until'), findsOneWidget);
      expect(find.text(words.stateErrorGeneric), findsNothing);
      _onlyReads(h, 1);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets(
      'late first read cannot adopt after a retired scope ($sameActor)',
      (tester) async {
        final h = TestHarness();
        final pending = Completer<Object?>();
        var reads = 0;
        h.backend.on('GET', _path, (_) => ++reads == 1 ? pending.future : _off);
        await _open(tester, h, settle: false);
        final words = await english();
        expect(h.backend.calls('GET', _path), hasLength(1));

        if (sameActor) {
          await h.services.api.setTokens(
            const TokenPair(
              accessToken: 'synthetic-limits-new-session',
              refreshToken: 'synthetic-limits-new-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'synthetic-limits-other-actor',
              'handle': 'limitsother',
            },
          );
          await h.services.session.refreshProfile();
        }

        pending.complete(_active);
        await tester.pumpAndSettle();
        expect(find.textContaining('On until'), findsNothing);
        expect(find.text(words.interactionLimitsStatusOff), findsNothing);
        expect(find.text(words.stateErrorGeneric), findsOneWidget);
        _onlyReads(h, 1);
        await tester.tap(find.text(words.actionRetry));
        await tester.pumpAndSettle();
        expect(find.text(words.interactionLimitsStatusOff), findsOneWidget);
        _onlyReads(h, 2);
      },
    );
  }
}
