import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/own_list_screen.dart';
import 'package:nexora_mobile/src/models/own_lists.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const _path = '/api/v1/graph/mutes';
const _time = '2026-12-10T08:00:00.123456Z';
final _retry = find.byKey(const Key('muted-accounts-retry'));

String _id(int ordinal) =>
    '23456789-1234-1234-1234-${ordinal.toString().padLeft(12, '0')}';

Map<String, Object> _row(int ordinal, {bool masked = false}) => {
  'userId': _id(ordinal),
  'since': _time,
  'scope': 'FEED',
  if (!masked) 'handle': 'fixture_mute_$ordinal',
  if (!masked) 'displayName': 'Fictional muted account $ordinal',
};

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
  OwnListKind kind = OwnListKind.muted,
}) async {
  await h.boot();
  await pumpScreen(tester, h, OwnListScreen(kind: kind));
  if (settle) await tester.pumpAndSettle();
}

void _reads(TestHarness h, int number) {
  final reads = h.backend.calls('GET', _path);
  expect(reads, hasLength(number));
  expect(reads.every((r) => !r.followRedirects), isTrue);
  expect(reads.every((r) => r.url.queryParameters['limit'] == '50'), isTrue);
  expect(h.backend.requests.where((r) => r.method != 'GET'), isEmpty);
}

void main() {
  for (final (name, bad) in <(String, Object)>[
    ('non-array', <String, Object>{'items': []}),
    (
      'missing scope',
      [
        {..._row(1)}..remove('scope'),
      ],
    ),
    (
      'unknown scope',
      [
        {..._row(1), 'scope': 'OTHER'},
      ],
    ),
    (
      'malformed finite expiry',
      [
        {..._row(1), 'expiresAt': 'not-an-instant'},
      ],
    ),
    (
      'not after creation',
      [
        {..._row(1), 'expiresAt': _time},
      ],
    ),
    (
      'name without allowed identity',
      [
        {..._row(1, masked: true), 'displayName': 'withheld name'},
      ],
    ),
    (
      'unexpected continuation header',
      http.Response(
        '[]',
        200,
        headers: {
          'content-type': 'application/json',
          'x-next-cursor': 'not-this-contract',
        },
      ),
    ),
    (
      'missing account on one row',
      [
        _row(2),
        {'since': _time},
      ],
    ),
    (
      'malformed cursor precision',
      [
        {..._row(1), 'since': '2026-12-10T08:00:00.123456789Z'},
      ],
    ),
    (
      'ranges',
      http.Response(
        '[]',
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'items 0-1/50',
        },
      ),
    ),
    (
      'partial HTTP result',
      http.Response('[]', 206, headers: {'content-type': 'application/json'}),
    ),
    (
      'denied session',
      http.Response('{}', 401, headers: {'content-type': 'application/json'}),
    ),
  ]) {
    testWidgets('$name never appears as a verified list, then exact Retry', (
      tester,
    ) async {
      final h = TestHarness();
      var attempted = 0;
      h.backend.on('GET', _path, (_) => attempted++ == 0 ? bad : <Object>[]);
      await _open(tester, h);
      final words = await english();
      expect(find.text(words.stateErrorGeneric), findsOneWidget);
      expect(find.text(words.mutedAccountsEmptyTitle), findsNothing);
      expect(find.text('Fictional muted account 2'), findsNothing);
      _reads(h, 1);

      await tester.tap(_retry);
      await tester.pumpAndSettle();
      expect(find.text(words.stateErrorGeneric), findsNothing);
      expect(find.text(words.mutedAccountsEmptyTitle), findsOneWidget);
      _reads(h, 2);
    });
  }

  testWidgets('a valid withheld account remains a neutral removable row', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _path, (_) => [_row(1, masked: true)]);
    await _open(tester, h);
    final words = await english();
    expect(find.text(words.ownListUnavailable), findsOneWidget);
    expect(find.text(words.mutedAccountsEmptyTitle), findsNothing);
    expect(find.textContaining(_id(1)), findsNothing);
    expect(find.byType(ListTile), findsOneWidget);
    expect(tester.widget<ListTile>(find.byType(ListTile)).onTap, isNull);
    expect(find.text(words.actionUnmute), findsOneWidget);
    expect(find.textContaining(words.mutedWordsScopeFeed), findsOneWidget);
    expect(find.textContaining(words.mutedWordsUntilUnmuted), findsOneWidget);
    // A masked row has no profile tap and the deliberate undo still asks first.
    await tester.tap(find.text(words.actionUnmute));
    await tester.pumpAndSettle();
    expect(find.text(words.actionCancel), findsOneWidget);
    await tester.tap(find.text(words.actionCancel));
    await tester.pumpAndSettle();
    expect(find.text(words.ownListUnavailable), findsOneWidget);
    _reads(h, 1);
  });

  testWidgets(
    'an unverified next page offers same-cursor Retry, not end of list',
    (tester) async {
      final h = TestHarness();
      var attempted = 0;
      h.backend.on('GET', _path, (request) {
        if (request.url.queryParameters['before'] == null) {
          return [for (var count = 50; count > 0; count--) _row(count)];
        }
        attempted++;
        return attempted == 1 ? [_row(1)] : [_row(0)];
      });
      await _open(tester, h);
      final words = await english();
      final more = find.text(words.ownListLoadMore);
      final list = find.byWidgetPredicate(
        (widget) =>
            widget is Scrollable && widget.axisDirection == AxisDirection.down,
      );
      await tester.scrollUntilVisible(
        more,
        275,
        maxScrolls: 35,
        scrollable: list,
      );
      await tester.tap(more);
      await tester.pumpAndSettle();
      final footer = find.byType(PaginationFooter);
      expect(footer, findsOneWidget);
      expect(tester.widget<PaginationFooter>(footer).error, isNotNull);
      expect(find.text(words.mutedAccountsEmptyTitle), findsNothing);
      _reads(h, 2);
      final first = h.backend.calls('GET', _path).last.url.queryParameters;
      expect(first, {'limit': '50', 'before': _time, 'beforeId': _id(1)});

      final pageRetry = find.descendant(
        of: footer,
        matching: find.text(words.stateLoadMoreFailed),
      );
      await tester.ensureVisible(pageRetry);
      await tester.tap(pageRetry);
      await tester.pumpAndSettle();
      expect(footer, findsNothing);
      final addedRow = find.text('Fictional muted account 0');
      await tester.scrollUntilVisible(
        addedRow,
        75,
        maxScrolls: 4,
        scrollable: list,
      );
      expect(addedRow, findsOneWidget);
      expect(h.backend.calls('GET', _path).last.url.queryParameters, first);
      _reads(h, 3);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets(
      'late private muted list is not painted after scope changes ($sameActor)',
      (tester) async {
        final h = TestHarness();
        final pending = Completer<Object?>();
        h.backend.on('GET', _path, (_) => pending.future);
        await _open(tester, h, settle: false);
        await tester.pump();
        expect(h.backend.calls('GET', _path), hasLength(1));
        if (sameActor) {
          await h.services.api.setTokens(
            const TokenPair(
              accessToken: 'synthetic-muted-accounts-new-access',
              refreshToken: 'synthetic-muted-accounts-new-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'synthetic-muted-accounts-other',
              'handle': 'othermutedfixture',
            },
          );
          await h.services.session.refreshProfile();
        }
        pending.complete([_row(1)]);
        await tester.pumpAndSettle();
        final words = await english();
        expect(find.text(words.stateErrorGeneric), findsOneWidget);
        expect(find.text('Fictional muted account 1'), findsNothing);
        _reads(h, 1);
      },
    );
  }

  testWidgets(
    'named finite mute shows the known scope rather than permanent copy',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _path,
        (_) => [
          {
            ..._row(1),
            'scope': 'NOTIFICATIONS',
            'expiresAt': '2027-01-01T09:00:00Z',
          },
        ],
      );
      await _open(tester, h);
      final words = await english();
      expect(find.text('Fictional muted account 1'), findsOneWidget);
      expect(
        find.textContaining(words.mutedWordsScopeNotifications),
        findsOneWidget,
      );
      expect(find.textContaining(words.mutedWordsUntilUnmuted), findsNothing);
      _reads(h, 1);
    },
  );

  testWidgets(
    'the adjacent restricted route is unchanged and never loads mutes',
    (tester) async {
      final h = TestHarness();
      const otherPath = '/api/v1/graph/restrictions';
      h.backend.on('GET', otherPath, (_) => <Object>[]);
      await _open(tester, h, kind: OwnListKind.restricted);
      final words = await english();
      expect(find.text(words.restrictedAccountsEmptyTitle), findsOneWidget);
      expect(find.text(words.stateErrorGeneric), findsNothing);
      expect(h.backend.calls('GET', _path), isEmpty);
      expect(h.backend.calls('GET', otherPath), hasLength(1));
    },
  );
}
