import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/own_list_screen.dart';
import 'package:nexora_mobile/src/models/own_lists.dart';
import 'package:nexora_mobile/src/widgets/states.dart';

import 'support/harness.dart';

const _path = '/api/v1/graph/close-friends';
const _unavailable = 'Your close friends list couldn’t be checked.';
const _time = '2026-12-10T08:00:00.123456Z';
final _retry = find.byKey(const Key('close-friends-retry'));

String _id(int ordinal) =>
    '23456789-1234-1234-1234-${ordinal.toString().padLeft(12, '0')}';

Map<String, Object> _row(int ordinal, {bool masked = false}) => {
  'userId': _id(ordinal),
  'since': _time,
  if (!masked) 'handle': 'fixture_friend_$ordinal',
  if (!masked) 'displayName': 'Fictional friend $ordinal',
};

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
  OwnListKind kind = OwnListKind.closeFriends,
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
      'denied session',
      http.Response('{}', 401, headers: {'content-type': 'application/json'}),
    ),
  ]) {
    testWidgets(
      '$name never appears as a verified audience, then exact Retry',
      (tester) async {
        final h = TestHarness();
        var attempted = 0;
        h.backend.on('GET', _path, (_) => attempted++ == 0 ? bad : <Object>[]);
        await _open(tester, h);
        final words = await english();
        expect(find.text(_unavailable), findsOneWidget);
        expect(find.text(words.closeFriendsEmptyTitle), findsNothing);
        expect(find.text('Fictional friend 2'), findsNothing);
        _reads(h, 1);

        await tester.tap(_retry);
        await tester.pumpAndSettle();
        expect(find.text(_unavailable), findsNothing);
        expect(find.text(words.closeFriendsEmptyTitle), findsOneWidget);
        _reads(h, 2);
      },
    );
  }

  testWidgets('a valid withheld account remains a neutral removable row', (
    tester,
  ) async {
    final h = TestHarness();
    h.backend.on('GET', _path, (_) => [_row(1, masked: true)]);
    await _open(tester, h);
    final words = await english();
    expect(find.text(words.ownListUnavailable), findsOneWidget);
    expect(find.text(words.closeFriendsEmptyTitle), findsNothing);
    expect(find.textContaining(_id(1)), findsNothing);
    expect(find.byType(ListTile), findsOneWidget);
    expect(tester.widget<ListTile>(find.byType(ListTile)).onTap, isNull);
    expect(find.text(words.actionRemove), findsOneWidget);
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
      expect(find.text(words.closeFriendsEmptyTitle), findsNothing);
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
      final addedRow = find.text('Fictional friend 0');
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
      'late private audience is not painted after scope changes ($sameActor)',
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
              accessToken: 'synthetic-close-friends-new-access',
              refreshToken: 'synthetic-close-friends-new-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'synthetic-close-friends-other',
              'handle': 'otherfriendsfixture',
            },
          );
          await h.services.session.refreshProfile();
        }
        pending.complete([_row(1)]);
        await tester.pumpAndSettle();
        expect(find.text(_unavailable), findsOneWidget);
        expect(find.text('Fictional friend 1'), findsNothing);
        _reads(h, 1);
      },
    );
  }

  testWidgets('a failed refresh keeps the same owner’s unsent search draft', (
    tester,
  ) async {
    final h = TestHarness();
    var reads = 0;
    h.backend.on(
      'GET',
      _path,
      (_) => reads++ == 0 ? [_row(1)] : <String, Object>{},
    );
    await _open(tester, h);
    final input = find.byType(TextField);
    await tester.enterText(input, 'unsent fictional search');
    FocusManager.instance.primaryFocus?.unfocus();
    final refresh = tester.state<RefreshIndicatorState>(
      find.byType(RefreshIndicator),
    );
    unawaited(refresh.show());
    await tester.pumpAndSettle();
    expect(find.text(_unavailable), findsOneWidget);
    expect(
      tester.widget<TextField>(input).controller?.text,
      'unsent fictional search',
    );
    expect(find.text('Fictional friend 1'), findsNothing);
    _reads(h, 2);
  });

  testWidgets('the adjacent restricted lists still use their original read', (
    tester,
  ) async {
    final h = TestHarness();
    const otherPath = '/api/v1/graph/restrictions';
    h.backend.on('GET', otherPath, (_) => <Object>[]);
    await _open(tester, h, kind: OwnListKind.restricted);
    final words = await english();
    expect(find.text(words.restrictedAccountsEmptyTitle), findsOneWidget);
    expect(find.text(_unavailable), findsNothing);
    expect(h.backend.calls('GET', _path), isEmpty);
    expect(h.backend.calls('GET', otherPath), hasLength(1));
  });
}
