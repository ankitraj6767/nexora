import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/message_document.dart';
import 'package:nexora_mobile/src/features/messages/voice_note.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/util/external_links.dart';

import 'support/harness.dart';

const _messageId = '11111111-1111-4111-8111-111111111111';
const _assetId = '22222222-2222-4222-8222-222222222222';
const _signed = 'https://storage.example.test/object?synthetic=abc%2F123';
const _conversation = '33333333-3333-4333-8333-333333333333';
const _api = 'https://api.example.test';
Map<String, Object?> rendition({
  Object? size = 1234,
  String variant = 'ORIGINAL',
  String expires = '2099-01-01T00:00:00Z',
  String mime = 'application/pdf',
  String url = _signed,
}) => {
  'variant': variant,
  'url': url,
  'contentType': mime,
  'byteSize': size,
  'expiresAt': expires,
};
Map<String, Object?> asset({
  String status = 'READY',
  String mime = 'application/pdf',
  List<Object?>? renditions,
}) => {
  'id': _assetId,
  'kind': 'DOCUMENT',
  'status': status,
  'contentType': mime,
  'renditions': renditions ?? [rendition()],
};
Map<String, Object?> row({
  List<Object?>? attachments,
  bool blocked = false,
  bool deleted = false,
  String kind = 'DOCUMENT',
}) => {
  'id': _messageId,
  'conversationId': _conversation,
  'senderId': 'u-friend',
  'senderHandle': 'friend',
  'senderDisplayName': 'Friend',
  'kind': kind,
  'sentAt': '2025-01-01T10:00:00Z',
  'body': '',
  'deletedForEveryone': deleted,
  'editedFlag': false,
  'pendingReview': false,
  'fromBlockedAccount': blocked,
  'attachments': attachments ?? [asset()],
};
Uri? open(Map<String, Object?> receipt, {String api = _api}) => documentOpenUri(
  Message.fromJson(receipt),
  now: DateTime.utc(2027),
  apiBaseUrl: api,
);
TestHarness harness(Map<String, Object?> receipt) {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      '/api/v1/conversations/$_conversation',
      (_) => {
        'id': _conversation,
        'type': 'GROUP',
        'title': 'Group',
        'participants': [
          {'userId': 'u-me', 'handle': 'ankit'},
          {'userId': 'u-friend', 'handle': 'friend'},
        ],
        'ownRole': 'MEMBER',
        'readOnly': false,
      },
    )
    ..on(
      'GET',
      '/api/v1/conversations/$_conversation/messages/page',
      (_) => {
        'items': [receipt],
        'nextCursor': null,
        'totalCount': null,
      },
    )
    ..on(
      'POST',
      '/api/v1/conversations/$_conversation/read',
      (_) => const <String, Object?>{},
    );
  return h;
}

void main() {
  final ready = row();
  test(
    'exact scanned original is preserved without normalizing its signed URL',
    () {
      expect(open(ready)?.toString(), _signed);
    },
  );
  test(
    'pending, rejected, failed, tombstone and non-document are not openable',
    () {
      for (final status in [
        'PENDING',
        'UPLOADED',
        'PROCESSING',
        'FAILED',
        'REJECTED',
      ]) {
        expect(open(row(attachments: [asset(status: status)])), isNull);
      }
      expect(open(row(deleted: true)), isNull);
      expect(open(row(kind: 'IMAGE')), isNull);
    },
  );
  test(
    'refuses missing variant, malformed rows, non-integer size, extra renditions and MIME mismatch',
    () {
      final missingVariant = rendition()..remove('variant');
      for (final entries in [
        [missingVariant],
        [rendition(size: 2.5)],
        [rendition(size: 0)],
        [rendition(size: '10')],
        [rendition(variant: 'THUMB')],
        [rendition(), null],
        [rendition(), rendition()],
        [rendition(mime: 'image/png')],
        [rendition(expires: '2027-02-31T00:00:00Z')],
        [rendition(expires: '2027-01-01T00:00:00Z')],
      ]) {
        expect(open(row(attachments: [asset(renditions: entries)])), isNull);
      }
      expect(open(row(attachments: [asset(), null])), isNull);
      expect(open(row(attachments: [asset(), asset()])), isNull);
      expect(
        open(
          row(
            attachments: [
              asset(
                mime: 'application/zip',
                renditions: [rendition(mime: 'application/zip')],
              ),
            ],
          ),
        ),
        isNull,
      );
    },
  );
  test(
    'unknown native visibility flags or missing document are unavailable',
    () {
      for (final flag in [
        'deletedForEveryone',
        'pendingReview',
        'fromBlockedAccount',
      ]) {
        expect(open(row()..remove(flag)), isNull);
      }
      expect(open(row()..['pendingReview'] = true), isNull);
      expect(open(row(attachments: [])), isNull);
    },
  );
  test('refuses unsafe URLs and only permits exact development loopback', () {
    for (final url in [
      'file:///foo',
      'https://user@storage.example.test/object',
      'https://storage.example.test/object#fragment',
      'http://remote.example.test/object',
      'https://storage.example.test/with space',
    ]) {
      expect(
        open(
          row(
            attachments: [
              asset(renditions: [rendition(url: url)]),
            ],
          ),
        ),
        isNull,
      );
    }
    final loopback = row(
      attachments: [
        asset(renditions: [rendition(url: 'http://localhost:9000/obj?x=1')]),
      ],
    );
    expect(open(loopback), isNull);
    expect(
      open(loopback, api: 'http://localhost:8080')?.toString(),
      'http://localhost:9000/obj?x=1',
    );
  });

  group('current authorized conversation entry', () {
    late Future<bool> Function(Uri) original;
    final launched = <Uri>[];
    setUp(() {
      original = ExternalLinks.launcher;
      launched.clear();
      ExternalLinks.launcher = (uri) async {
        launched.add(uri);
        return true;
      };
    });
    tearDown(() => ExternalLinks.launcher = original);

    testWidgets('voice note retains its existing player, not a document card', (
      tester,
    ) async {
      final h = harness(
        row(
          kind: 'AUDIO',
          attachments: [
            {
              'id': _assetId,
              'kind': 'AUDIO',
              'status': 'READY',
              'contentType': 'audio/mp4',
              'durationMs': 2000,
              'renditions': [rendition(mime: 'audio/mp4')],
            },
          ],
        ),
      );
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: _conversation),
      );
      await tester.pumpAndSettle();
      expect(find.byType(VoiceNotePlayer), findsOneWidget);
      expect(find.byType(MessageDocumentCard), findsNothing);
      expect(launched, isEmpty);
    });
    testWidgets('expired authorized document is not presented as openable', (
      tester,
    ) async {
      final h = harness(
        row(
          attachments: [
            asset(renditions: [rendition(expires: '2020-01-01T00:00:00Z')]),
          ],
        ),
      );
      await h.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: _conversation),
      );
      await tester.pumpAndSettle();
      expect(find.text(l10n.messagesDocumentUnavailable), findsOneWidget);
      expect(find.text(l10n.messagesDocumentOpen), findsNothing);
      expect(launched, isEmpty);
    });
    testWidgets(
      'ready document shows truthful type/size and explicit external handoff only',
      (tester) async {
        final h = harness(ready);
        await h.boot();
        final l10n = await english();
        await pumpScreen(
          tester,
          h,
          const ConversationScreen(conversationId: _conversation),
        );
        await tester.pumpAndSettle();
        expect(find.text(l10n.messagesDocumentPdf), findsOneWidget);
        expect(find.text(l10n.messagesDocumentBytes('1,234')), findsOneWidget);
        expect(find.text(l10n.messagesDocumentExternalNote), findsOneWidget);
        expect(launched, isEmpty);
        await tester.tap(find.text(l10n.messagesDocumentOpen));
        await tester.pumpAndSettle();
        expect(launched.map((uri) => uri.toString()), [_signed]);
        expect(h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
      },
    );
    testWidgets('pending and malformed ready do not show an opener', (
      tester,
    ) async {
      final l10n = await english();
      final h = harness(
        row(
          attachments: [asset(status: 'PROCESSING', renditions: [])],
        ),
      );
      await h.boot();
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: _conversation),
      );
      await tester.pumpAndSettle();
      expect(find.text(l10n.messagesDocumentProcessing), findsOneWidget);
      expect(find.text(l10n.messagesDocumentOpen), findsNothing);
      await pumpScreen(tester, h, const SizedBox());
      h.backend.on(
        'GET',
        '/api/v1/conversations/$_conversation/messages/page',
        (_) => {
          'items': [
            row(
              attachments: [
                asset(renditions: [rendition(size: 1.1)]),
              ],
            ),
          ],
          'nextCursor': null,
        },
      );
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: _conversation),
      );
      await tester.pumpAndSettle();
      expect(find.text(l10n.messagesDocumentUnavailable), findsOneWidget);
      expect(find.text(l10n.messagesDocumentOpen), findsNothing);
      expect(launched, isEmpty);
    });
    testWidgets(
      'collapsed group row has no opener before existing explicit Show',
      (tester) async {
        final h = harness(row(blocked: true));
        await h.boot();
        final l10n = await english();
        await pumpScreen(
          tester,
          h,
          const ConversationScreen(conversationId: _conversation),
        );
        await tester.pumpAndSettle();
        expect(find.text(l10n.messagesDocumentOpen), findsNothing);
        await tester.tap(find.byKey(const Key('blocked-message-show')));
        await tester.pumpAndSettle();
        expect(launched, isEmpty);
        await tester.tap(find.text(l10n.messagesDocumentOpen));
        await tester.pumpAndSettle();
        expect(launched.map((uri) => uri.toString()), [_signed]);
      },
    );
    testWidgets('a held callback cannot open after leaving the conversation', (
      tester,
    ) async {
      final h = harness(ready);
      await h.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        h,
        const ConversationScreen(conversationId: _conversation),
      );
      await tester.pumpAndSettle();
      final button = tester.widget<TextButton>(
        find.widgetWithText(TextButton, l10n.messagesDocumentOpen),
      );
      await pumpScreen(tester, h, const SizedBox());
      button.onPressed!();
      await tester.pumpAndSettle();
      expect(launched, isEmpty);
    });
    testWidgets(
      'a held old callback cannot open after current session retirement',
      (tester) async {
        final h = harness(ready);
        await h.boot();
        final l10n = await english();
        await pumpScreen(
          tester,
          h,
          const ConversationScreen(conversationId: _conversation),
        );
        await tester.pumpAndSettle();
        final button = tester.widget<TextButton>(
          find.widgetWithText(TextButton, l10n.messagesDocumentOpen),
        );
        await h.services.api.setTokens(
          const TokenPair(
            accessToken: 'replacement-fixture-access',
            refreshToken: 'replacement-fixture-refresh',
          ),
        );
        await h.services.session.refreshProfile();
        await tester.pumpAndSettle();
        button.onPressed!();
        await tester.pumpAndSettle();
        expect(launched, isEmpty);
        expect(h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
      },
    );
  });
}
