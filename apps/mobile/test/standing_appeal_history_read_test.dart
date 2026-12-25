import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/standing_screen.dart';

import 'support/harness.dart';

const _appeals = '/api/v1/appeals';
const _standing = '/api/v1/account-status';
const _known = '23456789-1234-1234-1234-123456789abc';
const _other = '23456789-1234-1234-1234-123456789abd';
const _statusUnavailable = 'Your appeals couldn’t be checked.';
const _notVerified =
    'We couldn’t verify whether this decision already has an appeal.';
const _older = 'Showing recent appeals. Older appeals may not appear here.';
const _ownerNote = 'Fictional owner-visible decision note only.';
final _retry = find.byKey(const Key('own-appeals-retry'));

Map<String, Object> _row(String decision, int ordinal) => {
  'appealId': '3456789a-1234-1234-1234-${ordinal.toString().padLeft(12, '0')}',
  'decisionId': decision,
  'status': 'IN_REVIEW',
  'createdAt': '2026-12-10T08:00:00.123456789Z',
  'slaDeadline': '2026-12-17T08:00:00Z',
};

Map<String, Object> _notice(String id, String reason) => {
  'enforcementId': id,
  'action': 'WARN',
  'reason': reason,
  'appealable': true,
  'decisionId': id,
  'createdAt':'2026-12-10T08:00:00Z',
};

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool other = false,
  bool includeKnown = true,
  bool settle = true,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(430, 950);
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  h.backend.on(
    'GET',
    _standing,
    (_) => {
      'inGoodStanding': !includeKnown && !other,
      'activeStrikes': includeKnown || other ? 1 : 0,
      'activeStrikeWeight': includeKnown || other ? 1 : 0,
      'restrictions': [],
      'notices': [
        if (includeKnown) _notice(_known, 'Fictional account-standing notice.'),
        if (other)
          _notice(_other, 'Fictional second notice may still be appealed.'),
      ],
    },
  );
  await h.boot();
  await pumpScreen(tester, h, const StandingScreen());
  if (settle) await tester.pumpAndSettle();
}

void _onlyReads(TestHarness h, int count) {
  final calls = h.backend.calls('GET', _appeals);
  expect(calls, hasLength(count));
  for (final request in calls) {
    expect(request.url.queryParameters, {'limit': '20'});
    expect(request.followRedirects, isFalse);
  }
  expect(h.backend.calls('GET', _standing), hasLength(1));
  expect(h.backend.requests.where((r) => r.method != 'GET'), isEmpty);
}

void main() {
  for (final (name, bad) in <(String, Object)>[
    ('not the native bare array', {'items': []}),
    (
      'malformed row in a mixed slice',
      [
        _row(_known, 1),
        {'decisionId': _other, 'status': 'RECEIVED'},
      ],
    ),
    ('native duplicate decision', [_row(_known, 1), _row(_known, 2)]),
    (
      'unknown status',
      [
        {..._row(_known, 1), 'status': 'UNKNOWN'},
      ],
    ),
    (
      'unverified decided outcome',
      [
        {..._row(_known, 1), 'status': 'DECIDED', 'outcome': 'UNKNOWN'},
      ],
    ),
    (
      'partial response',
      http.Response('[]', 206, headers: {'content-type': 'application/json'}),
    ),
    (
      'ranged body',
      http.Response(
        '[]',
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'items 0-0/20',
        },
      ),
    ),
    (
      'outage',
      http.Response('{}', 503, headers: {'content-type': 'application/json'}),
    ),
  ]) {
    testWidgets('$name is neutral and retries only own history', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on('GET', _appeals, (_) {
        reads++;
        return reads == 1 ? bad : <Object>[_row(_known, 1)];
      });
      await _open(tester, h);
      final words = await english();

      expect(find.text(words.standingLimited), findsOneWidget);
      expect(find.text(_statusUnavailable), findsOneWidget);
      expect(find.text(_notVerified), findsOneWidget);
      expect(find.text(words.appealsNone), findsNothing);
      // Unverified is not a denial: the user's deliberate native form remains available.
      expect(find.text(words.appealAction), findsOneWidget);
      _onlyReads(h, 1);

      await tester.ensureVisible(_retry);
      await tester.tap(_retry);
      await tester.pumpAndSettle();
      expect(find.text(_statusUnavailable), findsNothing);
      expect(find.text(_notVerified), findsNothing);
      expect(find.text(words.appealAction), findsNothing);
      expect(find.text(words.appealStatusInReview), findsWidgets);
      _onlyReads(h, 2);
    });
  }

  testWidgets('a verified empty slice uses actual no-appeals copy', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _appeals, (_) => <Object>[]);
    await _open(tester, h);
    final words = await english();
    expect(find.text(words.appealsNone), findsOneWidget);
    expect(find.text(words.appealAction), findsOneWidget);
    expect(find.text(_notVerified), findsNothing);
    expect(_retry, findsNothing);
    _onlyReads(h, 1);
  });

  testWidgets(
    'verified decided note is unchanged and no reviewer-only data renders',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _appeals,
        (_) => [
          {
            ..._row(_known, 1),
            'status': 'DECIDED',
            'outcome': 'OVERTURNED',
            'outcomeNote': _ownerNote,
            'decidedAt': '2026-12-11T08:00:00Z',
            'reviewerRationale': 'Synthetic invisible reviewer fixture.',
          },
        ],
      );
      // Reversed enforcements are excluded from the native standing response.
      await _open(tester, h, includeKnown: false);
      final words = await english();
      expect(find.text(words.standingGood), findsOneWidget);
      expect(find.text(words.appealOutcomeOverturned), findsWidgets);
      expect(find.textContaining(_ownerNote), findsOneWidget);
      expect(
        find.textContaining('Synthetic invisible reviewer fixture.'),
        findsNothing,
      );
      expect(find.text(words.appealAction), findsNothing);
      _onlyReads(h, 1);
    },
  );

  testWidgets(
    'full capped slice keeps known appeal and unverified recourse distinct',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _appeals,
        (_) => [
          _row(_known, 0),
          for (var i = 1; i < 20; i++)
            _row('456789ab-1234-1234-1234-${i.toString().padLeft(12, '0')}', i),
        ],
      );
      await _open(tester, h, other: true);
      final words = await english();
      expect(find.text(words.appealStatusInReview), findsWidgets);
      expect(find.text(_notVerified), findsOneWidget);
      expect(find.text(_older), findsOneWidget);
      final open = find.text(words.appealAction);
      expect(open, findsOneWidget);
      await tester.ensureVisible(open);
      await tester.tap(open);
      await tester.pumpAndSettle();
      expect(find.byType(AppealForm), findsOneWidget);
      await tester.tapAt(const Offset(5, 20));
      await tester.pumpAndSettle();
      expect(find.byType(AppealForm), findsNothing);
      _onlyReads(h, 1);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets('retired appeal response stays private ($sameActor)', (
      tester,
    ) async {
      final h = TestHarness();
      final pending = Completer<Object?>();
      h.backend.on('GET', _appeals, (_) => pending.future);
      await _open(tester, h, settle: false);
      await tester.pump();
      expect(h.backend.calls('GET', _appeals), hasLength(1));

      if (sameActor) {
        await h.services.api.setTokens(
          const TokenPair(
            accessToken: 'synthetic-appeal-new-access',
            refreshToken: 'synthetic-appeal-new-refresh',
          ),
        );
      } else {
        h.backend.on(
          'GET',
          '/api/v1/users/me',
          (_) => {
            ...viewerProfile,
            'userId': 'synthetic-other-appeals-owner',
            'handle': 'otherappealowner',
          },
        );
        await h.services.session.refreshProfile();
      }
      pending.complete([
        {
          ..._row(_known, 1),
          'status': 'DECIDED',
          'outcome': 'UPHELD',
          'outcomeNote': _ownerNote,
          'decidedAt': '2026-12-11T08:00:00Z',
        },
      ]);
      await tester.pumpAndSettle();
      final words = await english();
      expect(find.text(_statusUnavailable), findsOneWidget);
      expect(find.textContaining(_ownerNote), findsNothing);
      expect(find.text(words.appealAction), findsNothing);
      expect(find.text(words.appealsNone), findsNothing);
      _onlyReads(h, 1);
    });
  }
}
