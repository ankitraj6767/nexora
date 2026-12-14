import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/messages/message_search_screen.dart';

import 'support/harness.dart';

const _path = '/api/v1/messages/search';
const _oldQuery = 'fictional alpha';
const _newQuery = 'fictional beta';
const _oldCursor = 'opaque-fixture-alpha-continuation';
const _newCursor = 'opaque-fixture-beta-continuation';
const _oldError = 'Only the earlier matching page failed';

Map<String, Object?> _results(
  String query, {
  int count = 18,
  String? cursor,
  bool continuation = false,
}) => {
  'items': [
    for (var i = 0; i < count; i++)
      {
        'id': '$query-$continuation-$i',
        'conversationId': 'fictional-message-thread',
        'senderId': 'fixture-author',
        'senderDisplayName': 'Fictional author',
        'body': '$query ${continuation ? 'continuation' : 'first'} $i',
        'sentAt': '2026-12-12T00:00:00Z',
      },
  ],
  'nextCursor': cursor,
};

Future<void> _frames(WidgetTester tester) async {
  // An available continuation already has a progress widget on this screen,
  // so settle just the normal route/input/schedule work, not ongoing animations.
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _open(WidgetTester tester, TestHarness h) async {
  await bootApp(tester, h);
  GoRouter.of(tester.element(find.byType(HomeShell))).push('/messages/search');
  await _frames(tester);
  expect(find.byType(MessageSearchScreen), findsOneWidget);
}

Future<void> _submit(WidgetTester tester, String query) async {
  final field = find.byKey(const Key('message-search-input'));
  await tester.enterText(field, query);
  await tester.testTextInput.receiveAction(TextInputAction.search);
  await _frames(tester);
}

Future<void> _submitReplacement(
  WidgetTester tester,
  Completer<Object?> firstPage,
) async {
  await _submit(tester, _newQuery);
  expect(find.byType(ListView), findsNothing);
  firstPage.complete(_results(_newQuery, cursor: _newCursor));
  await _frames(tester);
  expect(find.text('$_newQuery first 0'), findsOneWidget);
}

Future<void> _scroll(WidgetTester tester) async {
  final list = find.descendant(
    of: find.byType(MessageSearchScreen),
    matching: find.byType(ListView),
  );
  expect(list, findsOneWidget);
  await tester.drag(list, const Offset(0, -1300));
  await _frames(tester);
}

void _route(
  TestHarness h,
  Completer<Object?> oldPage, {
  Completer<Object?>? newFirst,
  Completer<Object?>? newPage,
}) {
  h.backend.on('GET', _path, (request) {
    final query = request.url.queryParameters['q'];
    final cursor = request.url.queryParameters['cursor'];
    if (query == _oldQuery && cursor == null) {
      return _results(_oldQuery, cursor: _oldCursor);
    }
    if (query == _oldQuery && cursor == _oldCursor) return oldPage.future;
    if (query == _newQuery && cursor == null) {
      if (newFirst != null) return newFirst.future;
      return _results(_newQuery, cursor: _newCursor);
    }
    if (query == _newQuery && cursor == _newCursor) {
      return newPage == null
          ? _results(_newQuery, count: 2, continuation: true)
          : newPage.future;
    }
    fail('Unexpected query/cursor pair');
  });
}

List<(String?, String?)> _requests(TestHarness h) =>
    h.backend.calls('GET', _path).map((request) {
      final parameters = request.url.queryParameters;
      return (parameters['q'], parameters['cursor']);
    }).toList();

void main() {
  testWidgets(
    'a late successful earlier page cannot strand a new search cursor',
    (tester) async {
      final h = TestHarness();
      final delayed = Completer<Object?>();
      final firstReplacement = Completer<Object?>();
      _route(h, delayed, newFirst: firstReplacement);
      await _open(tester, h);
      expect(_requests(h), isEmpty);
      await _submit(tester, _oldQuery);
      await _scroll(tester);
      expect(_requests(h), [(_oldQuery, null), (_oldQuery, _oldCursor)]);

      await _submitReplacement(tester, firstReplacement);
      delayed.complete(_results(_oldQuery, count: 2, continuation: true));
      await _frames(tester);
      expect(find.text('$_oldQuery continuation 0'), findsNothing);

      await _scroll(tester);
      expect(_requests(h), [
        (_oldQuery, null),
        (_oldQuery, _oldCursor),
        (_newQuery, null),
        (_newQuery, _newCursor),
      ]);
      await _scroll(tester);
      expect(find.text('$_newQuery continuation 0'), findsOneWidget);
      expect(_requests(h).length, 4);
    },
  );

  testWidgets('a late earlier-page error does not appear on a new result set', (
    tester,
  ) async {
    final h = TestHarness();
    final delayed = Completer<Object?>();
    final firstReplacement = Completer<Object?>();
    _route(h, delayed, newFirst: firstReplacement);
    await _open(tester, h);
    expect(_requests(h), isEmpty);
    await _submit(tester, _oldQuery);
    await _scroll(tester);
    expect(_requests(h).last, (_oldQuery, _oldCursor));

    await _submitReplacement(tester, firstReplacement);
    delayed.complete(
      FakeBackend.json({
        'error': {'code': 'UNAVAILABLE', 'message': _oldError},
      }, 503),
    );
    await _frames(tester);
    expect(find.byType(SnackBar), findsNothing);
    expect(find.text('$_newQuery first 0'), findsOneWidget);
    expect(_requests(h), [
      (_oldQuery, null),
      (_oldQuery, _oldCursor),
      (_newQuery, null),
    ]);
    await _scroll(tester);
    expect(_requests(h).last, (_newQuery, _newCursor));
    expect(_requests(h).length, 4);
  });
  testWidgets('an old failure cannot release a newly loading exact cursor', (
    tester,
  ) async {
    final h = TestHarness();
    final oldPage = Completer<Object?>();
    final newPage = Completer<Object?>();
    final firstReplacement = Completer<Object?>();
    _route(h, oldPage, newFirst: firstReplacement, newPage: newPage);
    await _open(tester, h);
    await _submit(tester, _oldQuery);
    await _scroll(tester);
    await _submitReplacement(tester, firstReplacement);
    await _scroll(tester);
    expect(_requests(h), [
      (_oldQuery, null),
      (_oldQuery, _oldCursor),
      (_newQuery, null),
      (_newQuery, _newCursor),
    ]);

    oldPage.complete(
      FakeBackend.json({
        'error': {'code': 'UNAVAILABLE', 'message': _oldError},
      }, 503),
    );
    await _frames(tester);
    expect(find.byType(SnackBar), findsNothing);
    await _scroll(tester);
    expect(_requests(h).length, 4);
    newPage.complete(_results(_newQuery, count: 2, continuation: true));
    await _frames(tester);
    await _scroll(tester);
    expect(find.text('$_newQuery continuation 0'), findsOneWidget);
    expect(_requests(h).length, 4);
  });

  for (final sameActor in [true, false]) {
    testWidgets(
      'late pages are retired with the existing session: $sameActor',
      (tester) async {
        final h = TestHarness();
        final delayed = Completer<Object?>();
        final firstReplacement = Completer<Object?>();
        _route(h, delayed, newFirst: firstReplacement);
        await _open(tester, h);
        expect(_requests(h), isEmpty);
        await _submit(tester, _oldQuery);
        await _scroll(tester);
        expect(_requests(h).last, (_oldQuery, _oldCursor));

        if (sameActor) {
          await h.services.api.setTokens(
            const TokenPair(
              accessToken: 'new-fixture-session',
              refreshToken: 'new-fixture-refresh',
            ),
          );
        } else {
          h.backend.on(
            'GET',
            '/api/v1/users/me',
            (_) => {
              ...viewerProfile,
              'userId': 'separate-fixture-viewer',
              'handle': 'separate_fixture',
            },
          );
          await h.services.session.refreshProfile();
        }
        await _frames(tester);
        delayed.complete(_results(_oldQuery, count: 2, continuation: true));
        await _frames(tester);
        expect(find.byType(ListView), findsNothing);
        expect(_requests(h).length, 2);
        final input = tester.widget<TextField>(
          find.byKey(const Key('message-search-input')),
        );
        expect(input.controller!.text, sameActor ? _oldQuery : '');

        if (!sameActor) {
          h.backend.on('GET', '/api/v1/users/me', (_) => viewerProfile);
          await h.services.session.refreshProfile();
          await _frames(tester);
          expect(find.byType(ListView), findsNothing);
          expect(_requests(h).length, 2);
        }
      },
    );
  }

  testWidgets(
    'an ordinary complete empty search stays empty without eager reads',
    (tester) async {
      final h = TestHarness();
      h.backend.on('GET', _path, (_) => _results(_newQuery, count: 0));
      await _open(tester, h);
      expect(_requests(h), isEmpty);
      await _submit(tester, _newQuery);
      final words = await english();
      expect(find.text(words.emptySearchNoResults(_newQuery)), findsOneWidget);
      expect(find.byType(ListView), findsNothing);
      expect(find.byType(SnackBar), findsNothing);
      expect(_requests(h), [(_newQuery, null)]);
    },
  );
}
