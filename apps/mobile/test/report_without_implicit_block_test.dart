import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/profile/profile_screen.dart';

import 'support/harness.dart';

const _reports = '/api/v1/reports';
const _peerId = '69ead210-15ec-4d86-a96b-a06f2af2b2af';
const _messageId = 'c50dfaee-e2dc-437a-acac-2287ac220bc6';

void _reportEndpoints(TestHarness harness) {
  harness.backend
    ..on(
      'GET',
      '$_reports/reasons',
      (_) => [
        {'reason': 'SPAM', 'isCatchAll': false},
      ],
    )
    ..on(
      'POST',
      _reports,
      (_) => FakeBackend.json({
        'reportId': '860dd06c-aa99-47b1-9ac1-5e34adda5bc0',
        'caseId': '9e1c12d8-f61a-4453-9d78-3e980c6ffca7',
        'severity': 5,
        'escalated': false,
        'contentLimited': false,
      }, 201),
    );
}

Future<void> _fileShownReport(WidgetTester tester) async {
  final labels = await english();
  await tester.tap(find.text(labels.actionReport));
  await tester.pumpAndSettle();
  expect(find.byType(SwitchListTile), findsNothing);
  await tester.tap(find.text('Spam'));
  await tester.pumpAndSettle();
  await tester.tap(find.text(labels.reportSheetSubmit));
  await tester.pumpAndSettle();
}

void _expectReport(
  TestHarness harness,
  String type,
  String id,
  String surface,
) {
  final request = harness.backend.calls('POST', _reports).single;
  expect(jsonDecode(request.body), {
    'targetType': type,
    'targetId': id,
    'reason': 'SPAM',
    'sourceSurface': surface,
  });
  expect(harness.backend.calls('POST', '/api/v1/graph/blocks/*'), isEmpty);
  expect(harness.backend.calls('POST', '/api/v1/auth/refresh'), isEmpty);
}

void main() {
  testWidgets(
    'reporting an actual DM bubble does not offer or submit blocking',
    (tester) async {
      final h = TestHarness();
      addTearDown(h.services.dispose);
      _reportEndpoints(h);
      h.backend
        ..on(
          'GET',
          '/api/v1/conversations/c1',
          (_) => {
            'id': 'c1',
            'type': 'DIRECT',
            'participants': [
              {'userId': 'u-me', 'handle': 'ankit'},
              {'userId': _peerId, 'handle': 'priya'},
            ],
          },
        )
        ..on(
          'GET',
          '/api/v1/conversations/c1/messages',
          (_) => {
            'items': [
              {
                'id': _messageId,
                'conversationId': 'c1',
                'senderId': _peerId,
                'senderHandle': 'priya',
                'senderDisplayName': 'Priya',
                'body': 'Synthetic message to report',
                'sentAt': '2025-01-01T10:00:00Z',
                'kind': 'TEXT',
              },
            ],
          },
        )
        ..on('POST', '/api/v1/conversations/c1/read', (_) => {});
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: 'c1'),
      );
      await tester.pumpAndSettle();
      await tester.longPress(find.text('Synthetic message to report'));
      await tester.pumpAndSettle();
      await _fileShownReport(tester);
      _expectReport(h, 'MESSAGE', _messageId, 'CONVERSATION');
      expect(find.text('Synthetic message to report'), findsOneWidget);
    },
  );

  testWidgets(
    'actual profile reporting stays separate from explicit confirmed block',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(414, 896);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final h = TestHarness();
      addTearDown(h.services.dispose);
      _reportEndpoints(h);
      final block = '/api/v1/graph/blocks/$_peerId';
      h.backend
        ..on(
          'GET',
          '/api/v1/users/priya',
          (_) => {
            'userId': _peerId,
            'handle': 'priya',
            'displayName': 'Priya',
            'isSelf': false,
          },
        )
        ..on('POST', block, (_) => http.Response('', 204));
      await h.boot();
      final labels = await english();
      await pumpScreen(tester, h, const ProfileScreen(handle: 'priya'));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip(labels.postMoreOptions));
      await tester.pumpAndSettle();
      await _fileShownReport(tester);
      _expectReport(h, 'USER', _peerId, 'PROFILE');

      await tester.tap(find.byTooltip(labels.postMoreOptions));
      await tester.pumpAndSettle();
      await tester.tap(find.text(labels.actionBlock));
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', block), isEmpty);
      await tester.tap(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.widgetWithText(TextButton, labels.actionBlock),
        ),
      );
      await tester.pumpAndSettle();
      expect(h.backend.calls('POST', block), hasLength(1));
      expect(h.backend.calls('POST', _reports), hasLength(1));
    },
  );
}
