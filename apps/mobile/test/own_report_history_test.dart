import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/settings/report_history_screen.dart';
import 'package:nexora_mobile/src/features/settings/settings_screen.dart';
import 'community_shell_report_receipt_test.dart' show switchOwner;
import 'support/harness.dart';

const path = '/api/v1/reports',
    first = '12345678-1234-4123-8123-123456789abc',
    second = '12345678-1234-4123-8123-123456789abd';
Map<String, Object?> row({
  String id = first,
  String reason = 'SPAM',
  String type = 'POST',
  String status = 'RECEIVED',
  bool withdrawn = false,
}) => {
  'reportId': id,
  'reason': reason,
  'targetType': type,
  'createdAt': '2026-12-01T00:00:00Z',
  'withdrawn': withdrawn,
  'status': status,
};

void main() {
  test(
    'exact current own bounded array and unknown metadata neutralized',
    () async {
      final h = TestHarness();
      h.backend.on('GET', path, (r) {
        expect(r.url.queryParameters, {'limit': '30'});
        return [
          row(),
          row(id: second, reason: 'FUTURE', type: 'FUTURE', status: 'FUTURE'),
        ];
      });
      await h.boot();
      final rows = await h.services.moderation.myReports();
      expect(rows.first.reason, 'SPAM');
      expect(rows.last.reason, isNull);
      expect(rows.last.targetType, isNull);
      expect(rows.last.status, isNull);
      h.backend.on('GET', path, (_) => {'items': []});
      await expectLater(
        h.services.moderation.myReports(),
        throwsFormatException,
      );
      h.backend.on('GET', path, (_) => [row(), row()]);
      await expectLater(
        h.services.moderation.myReports(),
        throwsFormatException,
      );
    },
  );

  testWidgets('own recent metadata only and withdrawn distinct from reviewed', (
    t,
  ) async {
    final h = TestHarness();
    h.backend.on(
      'GET',
      path,
      (_) => [
        row(),
        row(
          id: second,
          reason: 'PRIVACY_VIOLATION',
          type: 'COMMUNITY',
          status: 'REVIEWED',
          withdrawn: true,
        ),
      ],
    );
    await h.boot();
    final l = await english();
    await pumpScreen(t, h, const ReportHistoryScreen());
    await t.pumpAndSettle();
    expect(find.text(l.reportHistoryBounded), findsOneWidget);
    expect(find.text('Spam'), findsOneWidget);
    expect(find.text(l.reportHistoryReceived), findsOneWidget);
    expect(find.text(l.reportHistoryReviewed), findsOneWidget);
    expect(find.text(l.reportHistoryWithdrawn), findsOneWidget);
    expect(find.text(l.reportHistoryCommunity), findsOneWidget);
    expect(find.text(first), findsNothing);
    expect(find.text(second), findsNothing);
    expect(h.backend.calls('GET', path), hasLength(1));
    expect(h.backend.calls('DELETE', path), isEmpty);
  });

  testWidgets(
    'failed history is unavailable not empty; explicit refresh yields exact empty',
    (t) async {
      final h = TestHarness();
      h.backend.on(
        'GET',
        path,
        (_) => FakeBackend.json({
          'error': {'code': 'DEPENDENCY_UNAVAILABLE'},
        }, 503),
      );
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const ReportHistoryScreen());
      await t.pumpAndSettle();
      expect(find.text(l.stateErrorGeneric), findsOneWidget);
      expect(find.text(l.reportHistoryEmpty), findsNothing);
      h.backend.on('GET', path, (_) => <Object>[]);
      await t.tap(find.widgetWithText(OutlinedButton, l.actionRetry));
      await t.pumpAndSettle();
      expect(find.text(l.reportHistoryEmpty), findsOneWidget);
    },
  );

  testWidgets(
    'late ordinary previous account load does not appear for current account',
    (t) async {
      final h = TestHarness(), held = Completer<Object?>();
      h.backend.on('GET', path, (_) => held.future);
      await h.boot();
      final l = await english();
      await pumpScreen(t, h, const ReportHistoryScreen());
      await t.pump();
      h.backend.on('GET', path, (_) => <Object>[]);
      await switchOwner(h);
      await t.pumpAndSettle();
      held.complete([row()]);
      await t.pumpAndSettle();
      expect(find.text('Spam'), findsNothing);
      expect(find.text(l.reportHistoryEmpty), findsOneWidget);
    },
  );

  testWidgets('settings search can find and open own history', (t) async {
    final h = TestHarness();
    await h.boot();
    final l = await english();
    await pumpScreen(t, h, const SettingsScreen());
    await t.pumpAndSettle();
    await t.enterText(
      find.byKey(const Key('settings-hub-search')),
      l.reportHistoryTitle,
    );
    await t.pumpAndSettle();
    final entry = find.widgetWithText(ListTile, l.reportHistoryTitle);
    expect(entry, findsOneWidget);
    await t.tap(entry);
    await t.pumpAndSettle();
    expect(find.text('route:/settings/reports'), findsOneWidget);
  });
}
