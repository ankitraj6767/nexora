import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/settings/muted_words_screen.dart';
import 'package:nexora_mobile/src/models/safety.dart';

import 'support/harness.dart';

const _path = '/api/v1/graph/muted-keywords';
final _input = find.byKey(const Key('muted-words-input'));
final _add = find.byKey(const Key('muted-words-add'));

Map<String, Object?> _row(String word) => {
  'keyword': word,
  'scope': 'ALL',
  'createdAt': '2026-12-07T10:00:00Z',
  'expiresAt': null,
};

String _draft(WidgetTester tester) =>
    tester.widget<TextField>(_input).controller!.text;

Future<void> _open(WidgetTester tester, TestHarness h) async {
  h.backend.on('GET', _path, (_) => []);
  await h.boot();
  await pumpScreen(tester, h, const MutedWordsScreen());
  await tester.pumpAndSettle();
}

Future<void> _submit(WidgetTester tester, String text) async {
  await tester.enterText(_input, text);
  await tester.ensureVisible(_add);
  await tester.tap(_add);
  await tester.pump();
}

void main() {
  testWidgets('button and repeated keyboard Done share one in-flight save', (
    tester,
  ) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend.on('POST', _path, (_) => pending.future);
    await _open(tester, h);
    try {
      await _submit(tester, 'first test word');
      expect(h.backend.calls('POST', _path), hasLength(1));
      for (var i = 0; i < 2; i++) {
        await tester.showKeyboard(_input);
        await tester.testTextInput.receiveAction(TextInputAction.done);
        await tester.pump();
      }
      expect(h.backend.calls('POST', _path), hasLength(1));
    } finally {
      pending.complete(FakeBackend.json(_row('first test word'), 201));
      await tester.pumpAndSettle();
    }
    expect(_draft(tester), isEmpty);
    expect(find.byKey(const Key('muted-first test word')), findsOneWidget);
    expect(h.backend.calls('POST', _path), hasLength(1));
  });

  testWidgets('an older successful word does not erase new typed text', (
    tester,
  ) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend.on('POST', _path, (_) => pending.future);
    await _open(tester, h);
    await _submit(tester, 'first test word');
    await tester.enterText(_input, 'new draft');
    pending.complete(FakeBackend.json(_row('first test word'), 201));
    await tester.pumpAndSettle();
    expect(_draft(tester), 'new draft');
    expect(find.byKey(const Key('muted-first test word')), findsOneWidget);
    expect(h.backend.calls('POST', _path), hasLength(1));
  });

  testWidgets('changing only the pending draft scope also preserves its text', (
    tester,
  ) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend.on('POST', _path, (_) => pending.future);
    await _open(tester, h);
    await _submit(tester, 'first test word');
    final words = await english();
    final scope = find.byWidgetPredicate(
      (widget) => widget is DropdownButtonFormField<MuteScope>,
    );
    await tester.ensureVisible(scope);
    await tester.tap(scope);
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.mutedWordsScopeFeed).last);
    await tester.pumpAndSettle();
    pending.complete(FakeBackend.json(_row('first test word'), 201));
    await tester.pumpAndSettle();
    expect(_draft(tester), 'first test word');
    final sent = h.backend.calls('POST', _path).single;
    expect(jsonDecode(sent.body), {
      'keyword': 'first test word',
      'scope': 'ALL',
    });
  });

  testWidgets('an old refusal is quiet; a new deliberate submit still works', (
    tester,
  ) async {
    final h = TestHarness();
    final pending = Completer<Object?>();
    var calls = 0;
    h.backend.on(
      'POST',
      _path,
      (_) => ++calls == 1
          ? pending.future
          : FakeBackend.json(_row('new draft'), 201),
    );
    await _open(tester, h);
    await _submit(tester, 'first test word');
    await tester.enterText(_input, 'new draft');
    pending.complete(
      FakeBackend.json({
        'error': {
          'code': 'VALIDATION_FAILED',
          'message': 'synthetic prior refusal',
          'details': [
            {'field': 'keyword', 'code': 'TOO_LONG'},
          ],
        },
      }, 400),
    );
    await tester.pumpAndSettle();
    expect(_draft(tester), 'new draft');
    expect(tester.widget<TextField>(_input).decoration?.errorText, isNull);
    expect(h.backend.calls('POST', _path), hasLength(1));
    await _submit(tester, 'new draft');
    await tester.pumpAndSettle();
    expect(_draft(tester), isEmpty);
    expect(find.byKey(const Key('muted-new draft')), findsOneWidget);
    expect(h.backend.calls('POST', _path), hasLength(2));
  });

  testWidgets('late success from a retired same-user session does not adopt', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 1000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final h = TestHarness();
    final pending = Completer<Object?>();
    h.backend.on('POST', _path, (_) => pending.future);
    await _open(tester, h);
    await _submit(tester, 'first test word');
    await tester.enterText(_input, 'new draft');
    await h.services.api.setTokens(
      const TokenPair(
        accessToken: 'synthetic-new-mute-session',
        refreshToken: 'synthetic-new-mute-refresh',
      ),
    );
    await tester.pumpAndSettle();
    expect(_input, findsNothing);
    pending.complete(FakeBackend.json(_row('first test word'), 201));
    await tester.pumpAndSettle();
    expect(_input, findsNothing);
    await h.services.session.refreshProfile();
    await tester.pumpAndSettle();
    final words = await english();
    await tester.ensureVisible(find.text(words.actionRetry));
    await tester.pumpAndSettle();
    await tester.tap(find.text(words.actionRetry));
    await tester.pumpAndSettle();
    expect(_draft(tester), 'new draft');
    expect(h.backend.calls('GET', _path), hasLength(2));
    expect(find.byKey(const Key('muted-first test word')), findsNothing);
    expect(h.backend.calls('POST', _path), hasLength(1));
  });
}
