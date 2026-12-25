import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/moderation/report_sheet.dart';

import 'support/harness.dart';

const _endpoint = '/api/v1/reports';
const _target = 'cf968efd-3e55-4cd8-9353-d89ad25b6d47';
const _reportId = 'bc9d3881-0d2e-4f13-9379-a2d45c114828';
const _caseId = '4b3da84a-8d10-4ea4-9d54-8771c203f58f';
const _receipt = {
  'reportId': _reportId,
  'caseId': _caseId,
  'severity': 4,
  'escalated': true,
  'contentLimited': true,
};

class _SheetResult {
  bool closed = false;
  bool? confirmed;
}

Future<_SheetResult> _open(
  WidgetTester tester,
  TestHarness harness, {
  String type = 'POST',
  String surface = 'FEED',
  bool catchAll = false,
  Future<Object?>? pendingReasons,
}) async {
  addTearDown(harness.services.dispose);
  harness.backend.on(
    'GET',
    '$_endpoint/reasons',
    (_) =>
        pendingReasons ??
        [
          {'reason': catchAll ? 'OTHER' : 'SPAM', 'isCatchAll': catchAll},
        ],
  );
  await harness.boot();
  final result = _SheetResult();
  await pumpScreen(
    tester,
    harness,
    Scaffold(
      body: Builder(
        builder: (context) => TextButton(
          onPressed: () async {
            result.confirmed = await showReportSheet(
              context,
              targetType: type,
              targetId: _target,
              sourceSurface: surface,
            );
            result.closed = true;
          },
          child: const Text('Open report'),
        ),
      ),
    ),
  );
  await tester.tap(find.text('Open report'));
  if (pendingReasons != null) {
    await tester.pump(const Duration(milliseconds: 500));
    return result;
  }
  await tester.pumpAndSettle();
  await tester.tap(find.text(catchAll ? 'Other' : 'Spam'));
  await tester.pumpAndSettle();
  return result;
}

void _expectReportOnly(TestHarness harness, {int writes = 1}) {
  expect(harness.backend.calls('POST', _endpoint), hasLength(writes));
  expect(harness.backend.calls('GET', _endpoint), isEmpty);
  expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
  expect(harness.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
}

Future<void> _switchReporter(
  TestHarness harness, {
  required bool different,
}) async {
  if (different) {
    harness.backend.on(
      'GET',
      '/api/v1/users/me',
      (_) => {...viewerProfile, 'userId': 'other-synthetic-account'},
    );
  }
  await harness.services.session.adoptSession(
    const TokenPair(
      accessToken: 'new-fixture-access',
      refreshToken: 'new-fixture-refresh',
    ),
  );
}

void main() {
  for (final (type, surface) in [
    ('POST', 'FEED'),
    ('POST', 'REELS'),
    ('USER', 'PROFILE'),
    ('COMMENT', 'POST_DETAIL'),
    ('MESSAGE', 'CONVERSATION'),
  ]) {
    testWidgets('exact positive receipt is generic for $type/$surface', (
      tester,
    ) async {
      final h = TestHarness();
      h.backend.on('POST', _endpoint, (request) {
        expect(jsonDecode(request.body), {
          'targetType': type,
          'targetId': _target,
          'reason': 'SPAM',
          'sourceSurface': surface,
        });
        return FakeBackend.json(_receipt, 201);
      });
      final labels = await english();
      final result = await _open(tester, h, type: type, surface: surface);
      await tester.tap(find.text(labels.reportSheetSubmit));
      await tester.pumpAndSettle();
      expect(result.closed, isTrue);
      expect(result.confirmed, isTrue);
      expect(find.text(labels.reportSubmitted), findsOneWidget);
      expect(find.textContaining(_reportId), findsNothing);
      expect(find.textContaining(_caseId), findsNothing);
      _expectReportOnly(h);
    });
  }

  final responses = {
    'wrong status': FakeBackend.json(_receipt, 200),
    'too early': FakeBackend.json(_receipt, 202),
    'redirect': http.Response(
      '',
      303,
      headers: {'location': 'https://invalid.example/report'},
    ),
    'empty object': FakeBackend.json({}, 201),
    'missing id': FakeBackend.json({..._receipt}..remove('reportId'), 201),
    'malformed id': FakeBackend.json({..._receipt, 'caseId': 'other'}, 201),
    'wrong scalar': FakeBackend.json({..._receipt, 'escalated': 'true'}, 201),
    'out of range': FakeBackend.json({
      ..._receipt,
      'severity': 2147483648,
    }, 201),
    'invalid JSON': http.Response(
      '{',
      201,
      headers: {'content-type': 'application/json'},
    ),
    'wrong content type': http.Response(
      jsonEncode(_receipt),
      201,
      headers: {'content-type': 'text/plain'},
    ),
    'partial content': http.Response(
      jsonEncode(_receipt),
      201,
      headers: {
        'content-type': 'application/json',
        'content-range': 'bytes 0-31/32',
      },
    ),
    'revoked': FakeBackend.json({}, 401),
    'unavailable target': FakeBackend.json({}, 404),
    'ambiguous duplicate': FakeBackend.json({}, 409),
    'unavailable response': FakeBackend.json({}, 503),
  };
  for (final entry in responses.entries) {
    testWidgets('${entry.key} does not acknowledge or offer resend', (
      tester,
    ) async {
      final h = TestHarness();
      h.backend.on('POST', _endpoint, (_) => entry.value);
      final labels = await english();
      final result = await _open(tester, h);
      await tester.tap(find.text(labels.reportSheetSubmit));
      await tester.pumpAndSettle();
      expect(result.closed, isFalse);
      expect(result.confirmed, isNull);
      expect(find.text(labels.reportSheetUnconfirmed), findsOneWidget);
      expect(find.text(labels.reportSubmitted), findsNothing);
      expect(find.text(labels.reportSheetSubmit), findsNothing);
      _expectReportOnly(h);
      await tester.tap(find.widgetWithText(FilledButton, labels.actionClose));
      await tester.pumpAndSettle();
      expect(result.closed, isTrue);
      expect(result.confirmed, isNull);
      _expectReportOnly(h);
    });
  }

  for (final different in [false, true]) {
    testWidgets(
      'late valid response after credential replacement carries no acknowledgement (other actor: $different)',
      (tester) async {
        final h = TestHarness();
        final pending = Completer<Object?>();
        h.backend.on('POST', _endpoint, (_) => pending.future);
        final labels = await english();
        final result = await _open(tester, h);
        await tester.tap(find.text(labels.reportSheetSubmit));
        await tester.pump(const Duration(milliseconds: 100));
        _expectReportOnly(h);
        await _switchReporter(h, different: different);
        pending.complete(FakeBackend.json(_receipt, 201));
        await tester.pumpAndSettle();
        expect(result.closed, isFalse);
        expect(find.text(labels.reportSheetUnconfirmed), findsOneWidget);
        expect(find.text(labels.reportSubmitted), findsNothing);
        expect(find.text(labels.reportSheetSubmit), findsNothing);
        _expectReportOnly(h);
      },
    );
  }

  testWidgets(
    'previous actor’s target cannot be submitted under a new session from an open sheet',
    (tester) async {
      final h = TestHarness();
      final labels = await english();
      await _open(tester, h, type: 'MESSAGE', surface: 'CONVERSATION');
      await _switchReporter(h, different: true);
      await tester.pumpAndSettle();
      expect(find.text(labels.reportSheetSubmit), findsNothing);
      expect(find.text(labels.deleteAccountScreenSessionChanged), findsOneWidget);
      expect(find.text(labels.reportSubmitted), findsNothing);
      _expectReportOnly(h, writes: 0);
    },
  );
  testWidgets('replacement immediately retires private draft without submit', (
    tester,
  ) async {
    final h = TestHarness();
    final labels = await english();
    await _open(tester, h, catchAll: true);
    await tester.enterText(find.byType(TextField), 'private report detail');
    await tester.pump();
    expect(find.text('private report detail'), findsOneWidget);
    await _switchReporter(h, different: true);
    await tester.pumpAndSettle();
    expect(find.text('private report detail'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(find.text(labels.deleteAccountScreenSessionChanged), findsOneWidget);
    expect(find.text(labels.reportSheetSubmit), findsNothing);
    _expectReportOnly(h, writes: 0);
  });

  testWidgets('late reasons never reopen retired report sheet', (tester) async {
    final h = TestHarness();
    final labels = await english();
    final reasons = Completer<Object?>();
    await _open(tester, h, pendingReasons: reasons.future);
    await _switchReporter(h, different: true);
    await tester.pumpAndSettle();
    expect(find.text(labels.deleteAccountScreenSessionChanged), findsOneWidget);
    reasons.complete([
      {'reason': 'OTHER', 'isCatchAll': true},
    ]);
    await tester.pumpAndSettle();
    expect(find.text('Other'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(find.text(labels.reportSheetSubmit), findsNothing);
    _expectReportOnly(h, writes: 0);
  });
  testWidgets('new report cannot bind to old profile during pending identity', (tester) async {
    final h = TestHarness();
    await h.boot();
    addTearDown(h.services.dispose);
    await h.services.api.setTokens(const TokenPair(
      accessToken: 'synthetic-unresolved-report-owner',
      refreshToken: 'synthetic-unresolved-report-refresh',
    ));
    await pumpScreen(tester, h, Scaffold(body: Builder(builder: (context) =>
      TextButton(onPressed: () => showReportSheet(context, targetType: 'POST', targetId: _target),
          child: const Text('Open report')))));
    await tester.tap(find.text('Open report'));
    await tester.pumpAndSettle();
    final words = await english();
    expect(find.text(words.deleteAccountScreenSessionChanged), findsOneWidget);
    expect(find.text(words.reportSheetSubmit), findsNothing);
    expect(h.backend.calls('GET', '$_endpoint/reasons'), isEmpty);
    _expectReportOnly(h, writes: 0);
  });

}
