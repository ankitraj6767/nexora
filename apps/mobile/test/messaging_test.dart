import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/api_client.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/media/media_viewer_screen.dart';
import 'package:nexora_mobile/src/features/messages/conversation_screen.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';
import 'package:nexora_mobile/src/features/messages/outgoing_media.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/services/media_service.dart';
import 'package:nexora_mobile/src/widgets/post_media.dart';

import 'support/fake_storage.dart';
import 'support/harness.dart';

/// A media service whose uploads are driven by the test, one progress event at a time.
class ScriptedMedia extends MediaService {
  ScriptedMedia() : super(NexoraApiClient(tokenStore: TokenStore(inMemorySecureStorage({}))));

  final List<StreamController<UploadProgress>> uploads = [];

  @override
  Stream<UploadProgress> upload({required Uint8List bytes, required String contentType, String? altText}) {
    final controller = StreamController<UploadProgress>();
    uploads.add(controller);
    return controller.stream;
  }
}

Message sentMessage(String assetId) => Message.fromJson({
      'id': 'm-1',
      'conversationId': 'c1',
      'senderId': 'u-me',
      'body': '',
      'kind': 'IMAGE',
      'media': [
        {'id': assetId, 'kind': 'IMAGE', 'status': 'READY'},
      ],
    });

final png = Uint8List.fromList(base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='));

void main() {
  group('OutgoingMedia', () {
    test('uploads, then sends once the asset is uploaded, then is sent', () async {
      final media = ScriptedMedia();
      final sends = <String>[];
      final outgoing = OutgoingMedia(
        clientId: 'c-1',
        contentType: 'image/png',
        bytes: png,
        media: media,
        send: (assetId) async {
          sends.add(assetId);
          return sentMessage(assetId);
        },
      )..start();
      final upload = media.uploads.single;
      upload.add(const UploadProgress(phase: UploadPhase.uploading, assetId: 'a1', sentBytes: 5, totalBytes: 10));
      await pumpEventQueue();
      expect(outgoing.stage, OutgoingStage.uploading);
      expect(outgoing.fraction, 0.5);
      expect(sends, isEmpty);

      upload.add(const UploadProgress(phase: UploadPhase.processing, assetId: 'a1'));
      await pumpEventQueue();
      expect(sends, ['a1']);
      expect(outgoing.stage, OutgoingStage.sent);
      expect(outgoing.sent?.media.single.id, 'a1');
    });

    test('a failed send cannot replay or delete its potentially referenced asset', () async {
      final media = ScriptedMedia();
      var attempts = 0;
      final outgoing = OutgoingMedia(
        clientId: 'c-1',
        contentType: 'image/png',
        bytes: png,
        media: media,
        send: (assetId) async {
          attempts++;
          if (attempts == 1) throw http.ClientException('lost');
          return sentMessage(assetId);
        },
      )..start();
      media.uploads.single.add(const UploadProgress(phase: UploadPhase.ready, assetId: 'a1'));
      await pumpEventQueue();
      expect(outgoing.stage, OutgoingStage.sendFailed);

      outgoing.retry();
      await pumpEventQueue();
      expect(outgoing.stage, OutgoingStage.sendFailed);
      expect(attempts, 1);
      expect(outgoing.cancel(), isNull);
      expect(media.uploads, hasLength(1), reason: 'the bytes were not uploaded twice');
    });

    test('exact own history confirmation retires the pending media attempt before its lost receipt', () async {
      final media = ScriptedMedia();
      final pending = Completer<Message>();
      final outgoing = OutgoingMedia(
        clientId: 'c-1', contentType: 'image/png', bytes: png, media: media,
        send: (_) => pending.future,
      )..start();
      media.uploads.single.add(const UploadProgress(phase: UploadPhase.ready, assetId: 'a1'));
      await pumpEventQueue();
      Message receipt(String assetId) => Message.fromJson({
        'id': 'm-1', 'clientId': 'c-1', 'senderId': 'u-me', 'conversationId': 'c1',
        'kind': 'IMAGE', 'media': [{'id': assetId, 'kind': 'IMAGE', 'status': 'READY'}],
      });
      outgoing.confirmFromHistory(receipt('wrong'));
      expect(outgoing.stage, OutgoingStage.sending);
      outgoing.confirmFromHistory(receipt('a1'));
      expect(outgoing.stage, OutgoingStage.sent);
      pending.completeError(http.ClientException('lost receipt'));
      await pumpEventQueue();
      expect(outgoing.stage, OutgoingStage.sent);
      expect(outgoing.sent?.media.single.id, 'a1');
    });

    test('a failed upload retries the upload; cancel reports the asset to delete', () async {
      final media = ScriptedMedia();
      final outgoing = OutgoingMedia(
        clientId: 'c-1',
        contentType: 'image/png',
        bytes: png,
        media: media,
        send: (assetId) async => sentMessage(assetId),
      )..start();
      media.uploads.single.add(const UploadProgress(phase: UploadPhase.failed, assetId: 'a1', error: 'nope'));
      await pumpEventQueue();
      expect(outgoing.stage, OutgoingStage.uploadFailed);
      expect(outgoing.error, 'nope');

      outgoing.retry();
      expect(media.uploads, hasLength(2));
      media.uploads.last.add(const UploadProgress(phase: UploadPhase.uploading, assetId: 'a2'));
      await pumpEventQueue();
      expect(outgoing.cancel(), 'a2');
      expect(outgoing.stage, OutgoingStage.cancelled);
    });
  });

  group('conversation', () {
    TestHarness conversationHarness() {
      final harness = TestHarness();
      harness.backend
        ..on('GET', '/api/v1/conversations/c1', (_) => {
              'id': 'c1',
              'type': 'DIRECT',
              'participants': [
                {'userId': 'u-me', 'handle': 'ankit'},
                {'userId': 'u-priya', 'handle': 'priya', 'displayName': 'Priya'},
              ],
            })
        ..on('GET', '/api/v1/conversations/c1/messages', (_) => {
              'items': [
                {
                  'id': 'm-0',
                  'conversationId': 'c1',
                  'senderId': 'u-priya',
                  'senderHandle': 'priya',
                  'body': 'Look at this',
                  'kind': 'IMAGE',
                  'sentAt': '2026-01-01T00:00:00Z',
                  'media': [
                    {
                      'id': 'a-old',
                      'kind': 'IMAGE',
                      'status': 'READY',
                      'width': 100,
                      'height': 100,
                      'renditions': [
                        {'url': 'https://cdn.test/a-old.jpg', 'width': 100, 'height': 100},
                      ],
                    },
                  ],
                },
              ],
            })
        ..on('POST', '/api/v1/media/tickets', (_) => {
              'ticketId': 't1',
              'assetId': 'a-new',
              'url': 'https://storage.test/put/a-new',
              'method': 'PUT',
            })
        ..on('PUT', '/put/a-new', (_) => http.Response('', 200))
        ..on('POST', '/api/v1/media/a-new/complete', (_) => {'id': 'a-new', 'kind': 'IMAGE', 'status': 'READY'})
        ..on('POST', '/api/v1/conversations/c1/messages', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          return FakeBackend.json({
            'message': {
              'id': '11111111-1111-4111-8111-111111111111',
              'conversationId': 'c1',
              'senderId': 'u-me',
              'body': body['body'],
              'clientId': body['clientId'],
              'kind': 'IMAGE',
              'sentAt': DateTime.now().toUtc().toIso8601String(),
              'attachments': [
                {'id': body['mediaAssetId'], 'kind': 'IMAGE', 'status': 'READY'},
              ],
              'media': [
                {'id': body['mediaAssetId'], 'kind': 'IMAGE', 'status': 'READY'},
              ],
            },
            'delivered': true,
          }, 201);
        });
      return harness;
    }

    testWidgets('an attached photo uploads in its bubble and is sent with its asset id', (tester) async {
      final harness = conversationHarness();
      final gate = Completer<void>();
      harness.backend.on('PUT', '/put/a-new', (_) async {
        await gate.future;
        return http.Response('', 200);
      });
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        ConversationScreen(
          conversationId: 'c1',
          pickAttachment: (_) async => PickedAttachment(bytes: png, contentType: 'image/png'),
        ),
      );
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField), 'caption here');
      await tester.tap(find.byTooltip(l10n.messagesAttach));
      await tester.pump(const Duration(milliseconds: 300));
      // The optimistic bubble shows the local image and a progress row with a cancel control, while the
      // bytes are on their way to storage.
      expect(find.byType(UploadProgressRow), findsOneWidget);
      expect(find.byTooltip(l10n.mediaCancelUpload), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/conversations/c1/messages'), isEmpty);

      gate.complete();
      await tester.pumpAndSettle();
      final send = harness.backend.calls('POST', '/api/v1/conversations/c1/messages').single;
      final body = jsonDecode(send.body) as Map<String, dynamic>;
      expect(body['mediaAssetId'], 'a-new');
      expect(body['body'], 'caption here');
      expect(body['clientId'], isNotEmpty);
      // Replaced by the server's copy: no progress row left.
      expect(find.byType(UploadProgressRow), findsNothing);
    });

    testWidgets('cancelling an upload removes the bubble and deletes the asset', (tester) async {
      final harness = conversationHarness();
      final gate = Completer<void>();
      harness.backend
        ..on('PUT', '/put/a-new', (_) async {
          await gate.future;
          return http.Response('', 200);
        })
        ..on('DELETE', '/api/v1/media/a-new', (_) => http.Response('', 204));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        ConversationScreen(
          conversationId: 'c1',
          pickAttachment: (_) async => PickedAttachment(bytes: png, contentType: 'image/png'),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip(l10n.messagesAttach));
      // Not pumpAndSettle: the bubble's sending spinner never settles while the upload is held.
      await tester.pump(const Duration(milliseconds: 500));
      expect(find.byType(UploadProgressRow), findsOneWidget);

      await tester.ensureVisible(find.byTooltip(l10n.mediaCancelUpload));
      await tester.pump(const Duration(milliseconds: 300));
      await tester.tap(find.byTooltip(l10n.mediaCancelUpload));
      await tester.pump();
      expect(find.byType(UploadProgressRow), findsNothing);
      gate.complete();
      await tester.pumpAndSettle();
      expect(harness.backend.calls('DELETE', '/api/v1/media/a-new'), hasLength(1));
      expect(harness.backend.calls('POST', '/api/v1/conversations/c1/messages'), isEmpty);
    });

    testWidgets('a received photo opens the full-screen viewer', (tester) async {
      final harness = conversationHarness();
      await harness.boot();
      await pumpScreen(tester, harness, const ConversationScreen(conversationId: 'c1'));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(PostMediaGrid));
      await tester.pumpAndSettle();
      // The harness router renders unknown routes by name; the real app maps this to MediaViewerScreen.
      expect(find.text('route:/media-viewer'), findsOneWidget);
    });
  });

  testWidgets('media viewer: pages between items and closes on a downward swipe', (tester) async {
    final harness = TestHarness();
    await harness.boot();
    final l10n = await english();
    final media = [
      MediaAsset.fromJson({'id': 'x1', 'kind': 'IMAGE', 'status': 'PENDING'}),
      MediaAsset.fromJson({'id': 'x2', 'kind': 'IMAGE', 'status': 'PENDING'}),
    ];
    await pumpScreen(
      tester,
      harness,
      Builder(
        builder: (context) => TextButton(
          onPressed: () => Navigator.of(context).push(
            PageRouteBuilder<void>(
              opaque: false,
              pageBuilder: (_, _, _) => MediaViewerScreen(media: media),
            ),
          ),
          child: const Text('open'),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text(l10n.mediaViewerPosition(1, 2)), findsOneWidget);
    await tester.drag(find.byType(PageView), const Offset(-600, 0));
    await tester.pumpAndSettle();
    expect(find.text(l10n.mediaViewerPosition(2, 2)), findsOneWidget);

    await tester.fling(find.byType(PageView), const Offset(0, 400), 1500);
    await tester.pumpAndSettle();
    expect(find.byType(MediaViewerScreen), findsNothing);
  });

  testWidgets('inbox search filters loaded conversations and can page further back', (tester) async {
    final harness = TestHarness();
    Map<String, Object?> convo(int i, String handle) => {
          'id': 'c$i',
          'type': 'DIRECT',
          'participants': [
            {'userId': 'u-me', 'handle': 'ankit'},
            {'userId': 'u-$handle', 'handle': handle, 'displayName': handle},
          ],
          'lastMessageAt': DateTime.utc(2026, 1, 30 - i).toIso8601String(),
        };
    harness.backend
      ..on('GET', '/api/v1/conversations', (request) {
        final older = request.url.queryParameters.containsKey('before');
        return older
            ? [convo(40, 'zara')]
            : [for (var i = 0; i < 30; i++) convo(i, i == 3 ? 'priya' : 'person$i')];
      })
      ..on('GET', '/api/v1/message-requests/count', (_) => {'count': 0});
    await harness.boot();
    final l10n = await english();
    await pumpScreen(tester, harness, const MessagesScreen());
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('inbox-search')), 'pri');
    await tester.pump();
    expect(find.widgetWithText(ListTile, 'priya'), findsOneWidget);
    expect(find.widgetWithText(ListTile, 'person4'), findsNothing);

    await tester.enterText(find.byKey(const Key('inbox-search')), 'zara');
    await tester.pump();
    expect(find.text(l10n.messagesSearchOnlyLoaded), findsOneWidget);
    await tester.tap(find.byKey(const Key('inbox-load-more')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(ListTile, 'zara'), findsOneWidget);
    expect(
      harness.backend.calls('GET', '/api/v1/conversations').last.url.queryParameters['before'],
      isNotNull,
    );
  });
}
