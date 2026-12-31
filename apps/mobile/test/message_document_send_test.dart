import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/document_send_panel.dart';
import 'package:nexora_mobile/src/services/message_document_service.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:http/http.dart' as http;

import 'support/harness.dart';

const owner = '11111111-1111-4111-8111-111111111111';
const convo = '22222222-2222-4222-8222-222222222222';
const assetId = '33333333-3333-4333-8333-333333333333';
const ticketId = '44444444-4444-4444-8444-444444444444';
const messageId = '55555555-5555-4555-8555-555555555555';
const signed = 'https://storage.example.test/signed-doc?synthetic=1';
const path = '/api/v1/conversations/$convo';
const config = {
  'attachments': {
    'allowedDocumentTypes': ['application/pdf', 'text/plain'],
    'maxDocumentBytes': 100,
  },
};
const bytes = [1, 2, 3, 4];

Map<String, Object?> media({
  String status = 'READY',
  int length = 4,
  String mime = 'text/plain',
}) => {
  'id': assetId,
  'kind': 'DOCUMENT',
  'status': status,
  'contentType': mime,
  'renditions': status == 'READY'
      ? [
          {
            'variant': 'ORIGINAL',
            'contentType': mime,
            'byteSize': length,
            'url': 'https://storage.example.test/original?synthetic=1',
            'expiresAt': '2099-01-01T00:00:00Z',
          },
        ]
      : [],
};
Map<String, Object?> receipt(String key, {int length = 4}) => {
  'id': messageId,
  'conversationId': convo,
  'senderId': owner,
  'kind': 'DOCUMENT',
  'body': null,
  'clientId': key,
  'sentAt': '2025-01-01T10:00:00Z',
  'deletedForEveryone': false,
  'editedFlag': false,
  'pendingReview': false,
  'fromBlockedAccount': false,
  'attachments': [media(length: length)],
  'media': [media(length: length)],
};
Map<String, Object?> ticket({Map<String, String>? headers}) => {
  'assetId': assetId,
  'ticketId': ticketId,
  'url': signed,
  'method': 'PUT',
  'headers': headers ?? {'Content-Type': 'text/plain', 'Content-Length': '4'},
  'expiresAt': '2099-01-01T00:00:00Z',
};
DocumentSelection selected({
  String name = 'sample.txt',
  int size = 4,
  Stream<List<int>>? stream,
}) => DocumentSelection(
  name: name,
  byteSize: size,
  bytes: stream ?? Stream.value(bytes),
);

class Fixture {
  final h = TestHarness();
  String status = 'PROCESSING';
  String? sentKey;
  bool mismatched = false;
  List<Map<String, Object?>> history = [];
  int putStatus = 200;
  Fixture({Object? documentConfig = config}) {
    h.backend
      ..on(
        'GET',
        '/api/v1/users/me',
        (_) => {...viewerProfile, 'userId': owner},
      )
      ..on('GET', '/api/v1/meta/config', (_) => documentConfig)
      ..on(
        'GET',
        path,
        (_) => {
          'id': convo,
          'type': 'GROUP',
          'title': 'Group',
          'ownRole': 'MEMBER',
          'readOnly': false,
          'participants': [
            {'userId': owner, 'handle': 'ankit'},
          ],
        },
      )
      ..on(
        'GET',
        '$path/messages/page',
        (_) => {'items': [], 'nextCursor': null, 'totalCount': null},
      )
      ..on('GET', '$path/messages', (_) => history)
      ..on('POST', '$path/read', (_) => const <String, Object?>{})
      ..on(
        'POST',
        '/api/v1/media/tickets',
        (_) => FakeBackend.json(ticket(), 201),
      )
      ..on('PUT', '/signed-doc', (_) => http.Response('', putStatus))
      ..on(
        'POST',
        '/api/v1/media/$assetId/complete',
        (_) => media(status: status),
      )
      ..on('GET', '/api/v1/media/$assetId', (_) => media(status: status))
      ..on('POST', '$path/messages', (request) {
        final payload = jsonDecode(request.body) as Map<String, dynamic>;
        sentKey = payload['clientId'] as String;
        return FakeBackend.json({
          'message': receipt(sentKey!, length: mismatched ? 5 : 4),
          'delivered': false,
        }, 201);
      });
  }

  Future<void> open(WidgetTester t, MessageDocumentPicker picker) async {
    await h.boot();
    await pumpScreen(
      t,
      h,
      ConversationScreen(conversationId: convo, pickDocument: picker),
    );
    await t.pumpAndSettle();
    final l = await english();
    await t.tap(find.byTooltip(l.messagesAttach));
    await t.pumpAndSettle();
    await t.tap(find.text(l.messagesDocumentChoose));
    await t.pumpAndSettle();
  }

  Future<void> tap(WidgetTester t, String label) async {
    final f = find.text(label).last;
    await t.ensureVisible(f);
    await t.tap(f);
    await t.pumpAndSettle();
  }

  List<http.Request> calls(String method, String url) =>
      h.backend.calls(method, url);
}

void main() {
  test(
    'fresh native catalogue intersects only verified document types and local bound',
    () {
      expect(DocumentLimits.parse(config)?.types, {
        'application/pdf',
        'text/plain',
      });
      expect(
        DocumentLimits.parse({
          'attachments': {
            'allowedDocumentTypes': ['image/png'],
            'maxDocumentBytes': 1,
          },
        }),
        isNull,
      );
      expect(
        DocumentLimits.parse({
          'attachments': {
            'allowedDocumentTypes': ['text/plain', 'text/plain'],
            'maxDocumentBytes': 1,
          },
        }),
        isNull,
      );
      expect(
        DocumentLimits.parse({
          'attachments': {
            'allowedDocumentTypes': ['text/plain'],
            'maxDocumentBytes': 1.5,
          },
        }),
        isNull,
      );
      expect(
        DocumentLimits.parse({
          'attachments': {
            'allowedDocumentTypes': ['text/csv', 'application/zip'],
            'maxDocumentBytes': 999999999,
          },
        })?.maxBytes,
        maxNativeDocumentBytes,
      );
    },
  );
  test(
    'ticket exact MIME length, expiry, safe URL and no unexpected header',
    () {
      final file = selected();
      final now = DateTime.utc(2026);
      expect(DocumentTicket.parse(ticket(), file, now)?.uri.toString(), signed);
      expect(
        DocumentTicket.parse(
          ticket(
            headers: {'Content-Type': 'text/plain', 'Content-Length': '5'},
          ),
          file,
          now,
        ),
        isNull,
      );
      expect(
        DocumentTicket.parse(
          ticket(
            headers: {
              'Content-Type': 'text/plain',
              'Content-Length': '4',
              'Authorization': 'fixture',
            },
          ),
          file,
          now,
        ),
        isNull,
      );
      expect(
        DocumentTicket.parse(
          ticket()..['expiresAt'] = '2025-01-01T00:00:00Z',
          file,
          now,
        ),
        isNull,
      );
      expect(
        DocumentTicket.parse(
          ticket()..['url'] = 'https://user@storage.example.test/x',
          file,
          now,
        ),
        isNull,
      );
    },
  );
  test('exact own standalone receipt uses both native attachment shapes', () {
    const attempt = DocumentAttempt(
      key: 'key',
      mime: 'text/plain',
      byteSize: 4,
      assetId: assetId,
    );
    expect(
      exactDocumentMessage(receipt('key'), owner, convo, attempt)?.id,
      messageId,
    );
    expect(
      exactDocumentMessage(receipt('key', length: 5), owner, convo, attempt),
      isNull,
    );
    expect(
      exactDocumentMessage(
        receipt('key')..['media'] = [],
        owner,
        convo,
        attempt,
      ),
      isNull,
    );
    expect(
      exactDocumentMessage(
        receipt('key')..['replyToMessageId'] = messageId,
        owner,
        convo,
        attempt,
      ),
      isNull,
    );
    expect(
      exactDocumentMessage(
        receipt('key')..['body'] = 'caption',
        owner,
        convo,
        attempt,
      ),
      isNull,
    );
    expect(
      exactDocumentMessage(
        receipt('key')..['senderId'] = ticketId,
        owner,
        convo,
        attempt,
      ),
      isNull,
    );
  });
  testWidgets(
    'actual thread: choice, one bounded upload, processing not sent, explicit ready send, draft untouched',
    (t) async {
      final f = Fixture();
      final l = await english();
      await f.open(t, () async => selected());
      expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
      await t.enterText(find.byType(TextField).last, 'draft that must stay');
      await f.tap(t, l.messagesDocumentChoose);
      expect(find.text('sample.txt'), findsOneWidget);
      expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
      await f.tap(t, l.messagesDocumentPrepare);
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      final put = f.calls('PUT', '/signed-doc').single;
      expect(put.bodyBytes, bytes);
      expect(put.headers['content-type'], 'text/plain');
      expect(put.headers['content-length'], '4');
      expect(put.headers['authorization'], isNull);
      expect(put.followRedirects, isFalse);
      expect(f.calls('POST', '$path/messages'), isEmpty);
      expect(find.text(l.messagesDocumentSend), findsNothing);
      f.status = 'READY';
      await f.tap(t, l.messagesDocumentCheck);
      expect(f.calls('POST', '$path/messages'), isEmpty);
      await f.tap(t, l.messagesDocumentSend);
      final send =
          jsonDecode(f.calls('POST', '$path/messages').single.body)
              as Map<String, dynamic>;
      expect(send.keys.toSet(), {'mediaAssetIds', 'clientId'});
      expect(send['mediaAssetIds'], [assetId]);
      expect(send['clientId'], f.sentKey);
      expect(find.text(l.messagesDocumentConfirmed), findsOneWidget);
      expect(
        t.widget<TextField>(find.byType(TextField).last).controller?.text,
        'draft that must stay',
      );
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), hasLength(1));
    },
  );
  testWidgets(
    'selected reply and composer text remain after standalone document send',
    (t) async {
      final f = Fixture()..status = 'READY';
      final l = await english();
      f.h.backend.on(
        'GET',
        '$path/messages/page',
        (_) => {
          'items': [
            {
              'id': '66666666-6666-4666-8666-666666666666',
              'conversationId': convo,
              'senderId': '77777777-7777-4777-8777-777777777777',
              'senderHandle': 'friend',
              'senderDisplayName': 'Friend',
              'kind': 'TEXT',
              'body': 'Previous message',
              'sentAt': '2025-01-01T10:00:00Z',
              'deletedForEveryone': false,
              'editedFlag': false,
              'pendingReview': false,
              'fromBlockedAccount': false,
              'media': [],
              'attachments': [],
            },
          ],
          'nextCursor': null,
        },
      );
      await f.h.boot();
      await pumpScreen(
        t,
        f.h,
        ConversationScreen(
          conversationId: convo,
          pickDocument: () => Future.value(selected()),
        ),
      );
      await t.pumpAndSettle();
      await t.longPress(find.text('Previous message'));
      await t.pumpAndSettle();
      await t.tap(find.text(l.actionReply));
      await t.pumpAndSettle();
      expect(find.byTooltip(l.commentCancelReply), findsOneWidget);
      await t.enterText(find.byType(TextField).last, 'reply draft');
      await t.tap(find.byTooltip(l.messagesAttach));
      await t.pumpAndSettle();
      await t.tap(find.text(l.messagesDocumentChoose));
      await t.pumpAndSettle();
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      await f.tap(t, l.messagesDocumentSend);
      expect(find.text(l.messagesDocumentConfirmed), findsOneWidget);
      expect(find.byTooltip(l.commentCancelReply), findsOneWidget);
      expect(
        t.widget<TextField>(find.byType(TextField).last).controller?.text,
        'reply draft',
      );
      final payload =
          jsonDecode(f.calls('POST', '$path/messages').single.body)
              as Map<String, dynamic>;
      expect(payload.containsKey('replyToMessageId'), isFalse);
      expect(payload.containsKey('body'), isFalse);
    },
  );

  testWidgets(
    'missing config prevents picker, cancellation and unsupported type never dispatch',
    (t) async {
      final l = await english();
      var picks = 0;
      final f = Fixture(documentConfig: {});
      await f.open(t, () async {
        picks++;
        return null;
      });
      await f.tap(t, l.messagesDocumentChoose);
      expect(picks, 0);
      expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
      f.h.backend.on('GET', '/api/v1/meta/config', (_) => config);
      await f.tap(t, l.messagesDocumentChoose);
      expect(picks, 1);
      expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
      expect(find.text(l.messagesDocumentPrepare), findsNothing);
    },
  );
  testWidgets('invalid MIME and over-limit file do not prepare or send', (
    t,
  ) async {
    final l = await english();
    final f = Fixture();
    var count = 0;
    await f.open(
      t,
      () async =>
          ++count == 1 ? selected(name: 'unsafe.zip') : selected(size: 101),
    );
    await f.tap(t, l.messagesDocumentChoose);
    expect(find.text(l.messagesDocumentPrepare), findsNothing);
    await f.tap(t, l.messagesDocumentChoose);
    expect(find.text(l.messagesDocumentPrepare), findsNothing);
    expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
    expect(f.calls('POST', '$path/messages'), isEmpty);
  });
  testWidgets(
    'malformed ticket retains no reupload and dispatches no signed PUT',
    (t) async {
      final l = await english();
      final f = Fixture();
      f.h.backend.on(
        'POST',
        '/api/v1/media/tickets',
        (_) => FakeBackend.json(
          ticket(
            headers: {'Content-Type': 'text/plain', 'Content-Length': '5'},
          ),
          201,
        ),
      );
      await f.open(t, () async => selected());
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(f.calls('PUT', '/signed-doc'), isEmpty);
      expect(find.text(l.messagesDocumentChoose), findsNothing);
      expect(find.text(l.messagesDocumentTicketUnknown), findsOneWidget);
    },
  );
  testWidgets(
    'declared length mismatch cannot complete or send; no new ticket',
    (t) async {
      final l = await english();
      final f = Fixture();
      await f.open(
        t,
        () async => selected(stream: Stream.value([1, 2, 3, 4, 5])),
      );
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), isEmpty);
      expect(f.calls('POST', '$path/messages'), isEmpty);
      expect(find.text(l.messagesDocumentChoose), findsNothing);
      expect(find.text(l.messagesDocumentUploadReview), findsOneWidget);
    },
  );
  testWidgets(
    'scan rejection cannot send; ambiguous send only bounded exact history review',
    (t) async {
      final l = await english();
      final f = Fixture()..status = 'REJECTED';
      await f.open(t, () async => selected());
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      expect(find.text(l.messagesDocumentRejected), findsOneWidget);
      expect(find.text(l.messagesDocumentSend), findsNothing);
      expect(f.calls('POST', '$path/messages'), isEmpty);
    },
  );
  testWidgets(
    'unknown receipt keeps same attempt, absence not proof, exact bounded review confirms without replay',
    (t) async {
      final l = await english();
      final f = Fixture()
        ..status = 'READY'
        ..mismatched = true;
      await f.open(t, () async => selected());
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      await f.tap(t, l.messagesDocumentSend);
      expect(find.text(l.messagesDocumentSendReview), findsOneWidget);
      await f.tap(t, l.messagesDocumentReview);
      expect(find.text(l.messagesDocumentSendReview), findsOneWidget);
      expect(f.calls('POST', '$path/messages'), hasLength(1));
      expect(
        f.calls('GET', '$path/messages').single.url.queryParameters['limit'],
        '50',
      );
      f.history = [receipt(f.sentKey!)];
      await f.tap(t, l.messagesDocumentReview);
      expect(find.text(l.messagesDocumentConfirmed), findsOneWidget);
      expect(f.calls('POST', '$path/messages'), hasLength(1));
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(f.calls('PUT', '/signed-doc'), hasLength(1));
      expect(f.calls('DELETE', '/api/v1/media/$assetId'), isEmpty);
      expect(f.h.services.outbox.pendingMessagesFor(convo), isEmpty);
      expect(f.h.services.outbox.failedMessagesFor(convo), isEmpty);
    },
  );
  testWidgets(
    'redirect/unknown PUT cannot auto-complete; explicit same-asset review only',
    (t) async {
      final l = await english();
      final f = Fixture()
        ..status = 'PENDING'
        ..putStatus = 307;
      await f.open(t, () => Future.value(selected()));
      await f.tap(t, l.messagesDocumentChoose);
      await f.tap(t, l.messagesDocumentPrepare);
      expect(f.calls('PUT', '/signed-doc').single.followRedirects, isFalse);
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), isEmpty);
      await f.tap(t, l.messagesDocumentCheck);
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), isEmpty);
      f.h.backend.on('POST', '/api/v1/media/$assetId/complete', (_) {
        f.status = 'READY';
        return media();
      });
      await f.tap(t, l.messagesDocumentComplete);
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), hasLength(1));
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(f.calls('PUT', '/signed-doc'), hasLength(1));
      expect(f.calls('POST', '$path/messages'), isEmpty);
      await f.tap(t, l.messagesDocumentSend);
      expect(f.calls('POST', '$path/messages'), hasLength(1));
    },
  );

  testWidgets('fresh denied read-only receipt prevents selecting any file', (
    t,
  ) async {
    final l = await english();
    final f = Fixture();
    var picks = 0;
    await f.open(t, () async {
      picks++;
      return selected();
    });
    f.h.backend.on(
      'GET',
      path,
      (_) => {
        'id': convo,
        'type': 'GROUP',
        'ownRole': 'MEMBER',
        'readOnly': true,
        'participants': [
          {'userId': owner, 'handle': 'ankit'},
        ],
      },
    );
    await f.tap(t, l.messagesDocumentChoose);
    expect(picks, 0);
    expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
  });

  testWidgets(
    'current route retirement while selected byte stream is held prevents later completion or send',
    (t) async {
      final l = await english();
      final f = Fixture();
      var cancelled = false;
      final chunks = StreamController<List<int>>(
        onCancel: () {
          cancelled = true;
        },
      );
      await f.open(t, () async => selected(stream: chunks.stream));
      await f.tap(t, l.messagesDocumentChoose);
      final prepare = find.text(l.messagesDocumentPrepare);
      await t.ensureVisible(prepare);
      await t.tap(prepare);
      for (var i = 0; i < 20; i++) {
        await t.pump(const Duration(milliseconds: 10));
      }
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      chunks.add([1, 2]);
      await t.pump();
      await pumpScreen(t, f.h, const SizedBox());
      if (!chunks.isClosed) {
        chunks.add([3, 4]);
        unawaited(chunks.close());
      }
      await t.pumpAndSettle();
      expect(f.calls('POST', '/api/v1/media/$assetId/complete'), isEmpty);
      expect(f.calls('POST', '$path/messages'), isEmpty);
      expect(f.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(cancelled, isTrue);
    },
  );

  testWidgets(
    'held picker callback after owner retirement cannot start any mutation',
    (t) async {
      final l = await english();
      final f = Fixture();
      final held = Completer<DocumentSelection?>();
      await f.open(t, () => held.future);
      await t.tap(find.text(l.messagesDocumentChoose));
      await t.pump();
      await t.pump(const Duration(milliseconds: 200));
      await f.h.services.api.setTokens(
        const TokenPair(
          accessToken: 'fixture-new',
          refreshToken: 'fixture-refresh',
        ),
      );
      await f.h.services.session.refreshProfile();
      held.complete(selected());
      await t.pumpAndSettle();
      expect(f.calls('POST', '/api/v1/media/tickets'), isEmpty);
      expect(f.calls('PUT', '/signed-doc'), isEmpty);
      expect(f.calls('POST', '$path/messages'), isEmpty);
    },
  );
}
