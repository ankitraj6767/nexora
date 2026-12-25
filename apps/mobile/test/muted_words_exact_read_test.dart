import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/muted_words_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/graph/muted-keywords';
const _entry = {
  'keyword': 'synthetic word',
  'scope': 'FEED',
  'createdAt': '2026-12-01T12:30:00.123456789Z',
};
final _input = find.byKey(const Key('muted-words-input'));

Future<void> _open(
  WidgetTester tester,
  TestHarness h, {
  bool settle = true,
}) async {
  await h.boot();
  await pumpScreen(tester, h, const MutedWordsScreen());
  if (settle) await tester.pumpAndSettle();
}

void _onlyReads(TestHarness h, int n) {
  final requests = h.backend.calls('GET', _path);
  expect(requests, hasLength(n));
  expect(requests.every((request) => !request.followRedirects), isTrue);
  expect(h.backend.calls('POST', _path), isEmpty);
  expect(h.backend.calls('DELETE', _path), isEmpty);
  expect(h.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
}

void main() {
  for (final (tag, receipt) in <(String, Object)>[
    ('not a complete list', <String, Object>{}),
    ('mixed partial list', [_entry, 'bad row']),
    ('duplicate rows', [_entry, _entry]),
    (
      'unknown scope',
      [
        {..._entry, 'scope': 'FUTURE'},
      ],
    ),
    (
      'invalid permanent-like expiry',
      [
        {..._entry, 'expiresAt': '2027-02-31T12:30:00Z'},
      ],
    ),
    (
      'missing created timestamp',
      [
        {'keyword': 'synthetic word', 'scope': 'ALL'},
      ],
    ),
    (
      'partial ranged success',
      http.Response(
        jsonEncode([]),
        200,
        headers: {
          'content-type': 'application/json',
          'content-range': 'bytes 0-1/512',
        },
      ),
    ),
    (
      'unexpected next page',
      http.Response(
        jsonEncode([]),
        200,
        headers: {
          'content-type': 'application/json',
          'x-next-cursor': 'synthetic-cursor',
        },
      ),
    ),
    (
      'wrong media type',
      http.Response(
        jsonEncode([]),
        200,
        headers: {'content-type': 'text/plain'},
      ),
    ),
    ('HTTP 206', FakeBackend.json(<Object>[], 206)),
    ('401', FakeBackend.json(null, 401)),
  ]) {
    testWidgets('$tag neither shows a partial list nor false empty', (
      tester,
    ) async {
      final h = TestHarness();
      var reads = 0;
      h.backend.on('GET', _path, (_) => ++reads == 1 ? receipt : <Object>[]);
      await _open(tester, h);
      final words = await english();
      expect(find.text(words.mutedWordsEmptyTitle), findsNothing);
      expect(find.byKey(const Key('muted-synthetic word')), findsNothing);
      expect(find.text(words.stateErrorGeneric), findsOneWidget);
      expect(_input, findsNothing);
      _onlyReads(h, 1);
      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
      expect(find.text(words.mutedWordsEmptyTitle), findsOneWidget);
      expect(_input, findsOneWidget);
      _onlyReads(h, 2);
    });
  }

  testWidgets(
    'exact native-shaped permanent and finite rows keep their scope',
    (tester) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        _path,
        (_) => [
          _entry,
          {
            ..._entry,
            'keyword': 'finite entry',
            'scope': 'NOTIFICATIONS',
            'expiresAt': '2027-02-28T00:00:00Z',
          },
        ],
      );
      await _open(tester, h);
      final words = await english();
      final openEnded = find.byKey(const Key('muted-synthetic word'));
      final finite = find.byKey(const Key('muted-finite entry'));
      await tester.scrollUntilVisible(
        openEnded,
        175,
        scrollable: find.byWidgetPredicate(
          (widget) =>
              widget is Scrollable &&
              widget.axisDirection == AxisDirection.down,
        ),
      );
      expect(
        find.descendant(
          of: openEnded,
          matching: find.textContaining(words.mutedWordsScopeFeed),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: openEnded,
          matching: find.textContaining(words.mutedWordsUntilUnmuted),
        ),
        findsOneWidget,
      );
      await tester.scrollUntilVisible(
        finite,
        175,
        scrollable: find.byWidgetPredicate(
          (widget) =>
              widget is Scrollable &&
              widget.axisDirection == AxisDirection.down,
        ),
      );
      expect(
        find.descendant(
          of: finite,
          matching: find.textContaining(words.mutedWordsScopeNotifications),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: finite,
          matching: find.textContaining(words.mutedWordsUntilUnmuted),
        ),
        findsNothing,
      );
      _onlyReads(h, 1);
    },
  );

  for (final sameActor in [true, false]) {
    testWidgets('late list from an earlier scope is private ($sameActor)', (
      tester,
    ) async {
      final h = TestHarness();
      final pending = Completer<Object?>();
      var reads = 0;
      h.backend.on(
        'GET',
        _path,
        (_) => ++reads == 1 ? pending.future : <Object>[],
      );
      await _open(tester, h, settle: false);
      final words = await english();
      if (sameActor) {
        await h.services.api.setTokens(
          const TokenPair(
            accessToken: 'synthetic-muted-read-new-session',
            refreshToken: 'synthetic-muted-read-new-refresh',
          ),
        );
      } else {
        h.backend.on(
          'GET',
          '/api/v1/users/me',
          (_) => {
            ...viewerProfile,
            'userId': 'synthetic-muted-other-actor',
            'handle': 'mutedother',
          },
        );
        await h.services.session.refreshProfile();
      }

      pending.complete([_entry]);
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('muted-synthetic word')), findsNothing);
      expect(find.text(words.mutedWordsEmptyTitle), findsNothing);
      expect(find.text(words.stateErrorGeneric), findsOneWidget);
      _onlyReads(h, 1);
      if (sameActor) await h.services.session.refreshProfile();
      await tester.pumpAndSettle();
      await tester.tap(find.text(words.actionRetry));
      await tester.pumpAndSettle();
      expect(find.text(words.mutedWordsEmptyTitle), findsOneWidget);
      _onlyReads(h, 2);
    });
  }
  testWidgets('wrong 2xx remove is unconfirmed; exact query and fresh read required', (tester) async {
    tester.view.physicalSize = const Size(800, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final h = TestHarness();
    h.backend
      ..on('GET', _path, (_) => [_entry])
      ..on('DELETE', _path, (_) => FakeBackend.json({}, 200));
    await _open(tester, h);
    final words = await english();
    await tester.tap(find.text(words.mutedWordsRemove));
    await tester.pumpAndSettle();
    final sent = h.backend.calls('DELETE', _path);
    expect(sent, hasLength(1));
    expect(sent.single.url.queryParameters['keyword'], _entry['keyword']);
    expect(sent.single.followRedirects, isFalse);
    expect(find.text(words.mutedWordsRemoved('synthetic word')), findsNothing);
    expect(find.text(words.stateErrorGeneric), findsOneWidget);
    expect(find.text(words.mutedWordsRemove), findsNothing);
    await tester.ensureVisible(find.text(words.actionRetry));
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.actionRetry));
    await tester.pumpAndSettle();
    h.backend.on('DELETE', _path, (_) => http.Response('', 204));
    await tester.ensureVisible(find.text(words.mutedWordsRemove));
    await tester.tap(find.text(words.mutedWordsRemove));
    await tester.pumpAndSettle();
    expect(find.text(words.mutedWordsRemoved('synthetic word')), findsOneWidget);
    expect(h.backend.calls('DELETE', _path), hasLength(2));
  });

  testWidgets('late removed private keyword and old draft never reach replacement identity', (tester) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend
      ..on('GET', _path, (_) => [_entry])
      ..on('DELETE', _path, (_) => pending.future);
    await _open(tester, h);
    final words = await english();
    await tester.enterText(_input, 'private draft');
    await tester.tap(find.text(words.mutedWordsRemove));
    await tester.pump();
    expect(h.backend.calls('DELETE', _path), hasLength(1));
    await h.services.api.setTokens(const TokenPair(accessToken:'new-mute-owner',refreshToken:'new-mute-refresh'));
    h.backend.on('GET', '/api/v1/users/me', (_) => {...viewerProfile, 'userId':'new-mute-owner'});
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    expect(find.text('private draft'), findsNothing);
    expect(find.byKey(const Key('muted-synthetic word')), findsNothing);
    pending.complete(http.Response('',204));
    await tester.pumpAndSettle();
    expect(find.text(words.mutedWordsRemoved('synthetic word')), findsNothing);
    expect(h.backend.calls('DELETE', _path), hasLength(1));
    expect(h.backend.calls('POST','/api/v1/auth/refresh'),isEmpty);
  });

  test('exact keyword remove refuses nonempty 204 or 401 without refresh/replay', () async {
    final h = TestHarness();
    await h.boot();
    addTearDown(h.services.dispose);
    h.backend.on('DELETE',_path,(_) => http.Response('not empty',204));
    expect(await h.services.social.unmuteKeyword('synthetic word'), isFalse);
    h.backend.on('DELETE',_path,(_) => http.Response('',401));
    expect(await h.services.social.unmuteKeyword('synthetic word'), isFalse);
    expect(h.backend.calls('DELETE',_path),hasLength(2));
    expect(h.backend.calls('POST','/api/v1/auth/refresh'),isEmpty);
    expect(h.backend.calls('DELETE',_path).every((r)=>!r.followRedirects),isTrue);
  });

}
