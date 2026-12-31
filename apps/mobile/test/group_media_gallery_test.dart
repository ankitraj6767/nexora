import 'dart:async';
import 'package:cached_network_image/cached_network_image.dart';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';
import 'package:nexora_mobile/src/features/messages/group_details_screen.dart';
import 'package:nexora_mobile/src/features/media/media_viewer_screen.dart';
import 'package:nexora_mobile/src/widgets/ephemeral_media_image.dart';
import 'package:nexora_mobile/src/widgets/video_view.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/services/settings_controller.dart';
import 'package:nexora_mobile/src/features/messages/group_media_screen.dart';
import 'package:nexora_mobile/src/features/messages/message_document.dart';
import 'package:nexora_mobile/src/l10n/generated/app_localizations.dart';
import 'package:nexora_mobile/src/util/external_links.dart';

import 'group_conversation_lifecycle_contract_test.dart' as group_fixture;
import 'message_document_view_test.dart' as document_fixture;
import 'support/harness.dart';

const _path = '${group_fixture.groupRoute}/media/page';
const _cursor = 'opaque +/?= continuation';
const _docId = '00000000-0000-4000-8000-000000000701';
const _blockedId = '00000000-0000-4000-8000-000000000702';

Map<String, Object?> doc({
  String id = _docId,
  bool blocked = false,
  String expiry = '2099-01-01T00:00:00Z',
}) => {
  ...document_fixture.row(
    blocked: blocked,
    attachments: [
      document_fixture.asset(
        renditions: [document_fixture.rendition(expires: expiry)],
      ),
    ],
  ),
  'conversationId': group_fixture.group,
  'id': id,
};

Map<String, Object?> page(List<Object?> items, {String? next}) => {
  'items': items,
  'nextCursor': next,
  'totalCount': null,
  'empty': items.isEmpty,
};

Future<void> details(WidgetTester tester, TestHarness h) async {
  await bootApp(tester, h);
  await tester.pumpAndSettle();
  GoRouter.of(
    tester.element(find.byType(HomeShell)),
  ).push('/messages/${group_fixture.group}/details');
  await tester.pumpAndSettle();
  expect(find.byType(GroupDetailsScreen), findsOneWidget);
  expect(tester.takeException(), isNull);
}

Future<void> open(WidgetTester tester) async {
  final l = L10n.of(tester.element(find.byType(GroupDetailsScreen)));
  final row = find.widgetWithText(ListTile, l.groupMediaTitle);
  await tester.scrollUntilVisible(row, 120);
  await tester.ensureVisible(row);
  await tester.tap(row);
  await tester.pumpAndSettle();
  expect(find.byType(GroupMediaScreen), findsOneWidget);
  expect(tester.takeException(), isNull);
}

void main() {
  testWidgets(
    'real group entry uses exact empty continuation, blocked label and fresh source window before document dialog',
    (tester) async {
      final h = group_fixture.fixture();
      final launched = <Uri>[];
      final priorLauncher = ExternalLinks.launcher;
      ExternalLinks.launcher = (uri) async {
        launched.add(uri);
        return true;
      };
      addTearDown(() => ExternalLinks.launcher = priorLauncher);
      await h.services.store.writeLocale('ar');
      tester.view.physicalSize = const Size(320, 480);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      h.backend.on('GET', _path, (req) {
        final cursor = req.url.queryParameters['cursor'];
        expect(req.url.queryParameters['limit'], '30');
        if (cursor == null) return page([], next: _cursor);
        expect(cursor, _cursor);
        return page([doc(id: _blockedId, blocked: true), doc()]);
      });
      await details(tester, h);
      expect(h.backend.calls('GET', _path), isEmpty);
      await open(tester);
      final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
      expect(
        Directionality.of(tester.element(find.byType(GroupMediaScreen))),
        TextDirection.rtl,
      );
      expect(find.text(l.groupMediaWindowEmpty), findsOneWidget);
      expect(h.backend.calls('GET', _path), hasLength(1));
      await tester.tap(find.widgetWithText(OutlinedButton, l.ownListLoadMore));
      await tester.pumpAndSettle();
      expect(find.text(l.groupMediaBlocked), findsOneWidget);
      expect(find.text(l.messagesDocument), findsOneWidget);
      expect(h.backend.calls('GET', _path), hasLength(2));
      expect(find.byType(MessageDocumentCard), findsNothing);
      await tester.tap(find.widgetWithText(ListTile, l.messagesDocument));
      await tester.pumpAndSettle();
      expect(find.byType(MessageDocumentCard), findsOneWidget);
      expect(h.backend.calls('GET', _path), hasLength(3));
      expect(
        h.backend.calls('GET', _path).last.url.queryParameters['cursor'],
        _cursor,
      );
      expect(find.text(l.messagesDocumentOpen), findsOneWidget);
      expect(find.text(l.messagesDocumentExternalNote), findsOneWidget);
      expect(launched, isEmpty);
      await tester.tap(find.text(l.messagesDocumentOpen));
      await tester.pumpAndSettle();
      expect(launched, hasLength(1));
      expect(launched.single.host, 'storage.example.test');
      expect(h.backend.calls('GET', _path), hasLength(4));
      expect(
        h.backend.calls('GET', _path).last.url.queryParameters['cursor'],
        _cursor,
      );
      expect(h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
      await group_fixture.replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.byType(MessageDocumentCard), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('fresh receipt missing or expired prevents opening', (
    tester,
  ) async {
    final h = group_fixture.fixture();
    var calls = 0;
    h.backend.on(
      'GET',
      _path,
      (_) =>
          page(++calls == 1 ? [doc()] : [doc(expiry: '2020-01-01T00:00:00Z')]),
    );
    await details(tester, h);
    await open(tester);
    final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
    await tester.tap(find.widgetWithText(ListTile, l.messagesDocument));
    await tester.pumpAndSettle();
    expect(find.byType(MessageDocumentCard), findsNothing);
    expect(find.text(l.groupMediaUnavailable), findsOneWidget);
    expect(h.backend.calls('GET', _path), hasLength(2));
    expect(h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
  });

  testWidgets('direct details has no gallery control', (tester) async {
    final h = group_fixture.fixture();
    h.backend.on(
      'GET',
      group_fixture.groupRoute,
      (_) => group_fixture.view(type: 'DIRECT'),
    );
    await details(tester, h);
    final l = L10n.of(tester.element(find.byType(GroupDetailsScreen)));
    expect(find.text(l.groupMediaTitle), findsNothing);
    expect(h.backend.calls('GET', _path), isEmpty);
  });

  testWidgets('retired owner late gallery result is not adopted', (
    tester,
  ) async {
    final h = group_fixture.fixture();
    final held = Completer<Object?>();
    h.backend.on('GET', _path, (_) => held.future);
    await details(tester, h);
    final l = L10n.of(tester.element(find.byType(GroupDetailsScreen)));
    await tester.tap(find.widgetWithText(ListTile, l.groupMediaTitle));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(h.backend.calls('GET', _path), hasLength(1));
    await group_fixture.replaceOwner(h);
    held.complete(page([doc()]));
    await tester.pumpAndSettle();
    expect(find.text(l.messagesDocument), findsNothing);
    expect(find.byType(MessageDocumentCard), findsNothing);
    expect(tester.takeException(), isNull);
  });
  testWidgets(
    'invalid continuation requires an explicit fresh first page; transient retry keeps the cursor',
    (tester) async {
      final h = group_fixture.fixture();
      var phase = 0;
      h.backend.on('GET', _path, (req) {
        final cursor = req.url.queryParameters['cursor'];
        if (cursor == null) return page([], next: _cursor);
        expect(cursor, _cursor);
        phase++;
        return phase == 1
            ? FakeBackend.json({
                'error': {
                  'code': 'DEPENDENCY_UNAVAILABLE',
                  'message': 'Temporary',
                },
              }, 503)
            : FakeBackend.json({
                'error': {'code': 'INVALID_CURSOR', 'message': 'Reload'},
              }, 400);
      });
      await details(tester, h);
      await open(tester);
      final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
      for (var i = 0; i < 2; i++) {
        await tester.tap(
          find.widgetWithText(OutlinedButton, l.ownListLoadMore),
        );
        await tester.pumpAndSettle();
      }
      expect(h.backend.calls('GET', _path), hasLength(3));
      expect(
        find.widgetWithText(OutlinedButton, l.ownListLoadMore),
        findsNothing,
      );
      await tester.tap(find.widgetWithText(TextButton, l.groupMediaReload));
      await tester.pumpAndSettle();
      expect(h.backend.calls('GET', _path), hasLength(4));
      expect(
        h.backend.calls('GET', _path).last.url.queryParameters['cursor'],
        isNull,
      );
    },
  );

  testWidgets('denied continuation retires visible rows and never falls back', (
    tester,
  ) async {
    final h = group_fixture.fixture();
    h.backend.on(
      'GET',
      _path,
      (req) => req.url.queryParameters['cursor'] == null
          ? page([doc()], next: _cursor)
          : FakeBackend.json({
              'error': {
                'code': 'CONVERSATION_NOT_FOUND',
                'message': 'Unavailable',
              },
            }, 404),
    );
    await details(tester, h);
    await open(tester);
    final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
    expect(find.text(l.messagesDocument), findsOneWidget);
    await tester.tap(find.widgetWithText(OutlinedButton, l.ownListLoadMore));
    await tester.pumpAndSettle();
    expect(find.text(l.messagesDocument), findsNothing);
    expect(find.text(l.mediaUnavailable), findsOneWidget);
    expect(h.backend.calls('GET', _path), hasLength(2));
  });
  testWidgets(
    'ephemeral viewer uses the exact nonpersistent provider and evicts only its key on retirement',
    (tester) async {
      const url = 'https://storage.example.test/synthetic-image';
      const unrelated = 'https://storage.example.test/unrelated';
      final cache = PaintingBinding.instance.imageCache;
      final ownKey = NetworkImage(url);
      final unrelatedKey = NetworkImage(unrelated);
      final pending = Completer<ImageInfo>();
      final pendingUnrelated = Completer<ImageInfo>();
      cache.putIfAbsent(
        ownKey,
        () => OneFrameImageStreamCompleter(pending.future),
      );
      cache.putIfAbsent(
        unrelatedKey,
        () => OneFrameImageStreamCompleter(pendingUnrelated.future),
      );
      addTearDown(() => cache.evict(unrelatedKey));
      expect(cache.containsKey(ownKey), isTrue);
      await tester.pumpWidget(
        const MaterialApp(
          home: EphemeralMediaImage(url: url, fit: BoxFit.contain),
        ),
      );
      await tester.pump();
      expect(find.byType(CachedNetworkImage), findsNothing);
      expect(tester.widget<Image>(find.byType(Image)).image, ownKey);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(cache.containsKey(ownKey), isFalse);
      expect(cache.containsKey(unrelatedKey), isTrue);
    },
  );

  testWidgets(
    'exact gallery image selection mounts ephemeral viewer only after current projected page is re-read',
    (tester) async {
      final h = group_fixture.fixture();
      final image = {
        ...doc(),
        'kind': 'IMAGE',
        'attachments': [
          {
            ...document_fixture.asset(),
            'kind': 'IMAGE',
            'contentType': 'image/png',
            'renditions': [
              document_fixture.rendition(
                mime: 'image/png',
                url: 'https://storage.example.test/gallery-image',
              ),
            ],
          },
        ],
      };
      final key = const NetworkImage(
        'https://storage.example.test/gallery-image',
      );
      final cache = PaintingBinding.instance.imageCache;
      cache.putIfAbsent(
        key,
        () => OneFrameImageStreamCompleter(Completer<ImageInfo>().future),
      );
      addTearDown(() => cache.evict(key));
      h.backend.on('GET', _path, (_) => page([image]));
      await details(tester, h);
      await open(tester);
      final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
      expect(find.byType(EphemeralMediaImage), findsNothing);
      expect(h.backend.calls('GET', _path), hasLength(1));
      await tester.tap(find.widgetWithText(ListTile, l.groupMediaImage));
      await tester.pumpAndSettle();
      expect(
        tester
            .widget<MediaViewerScreen>(find.byType(MediaViewerScreen))
            .ephemeral,
        isTrue,
      );
      expect(find.byType(EphemeralMediaImage), findsOneWidget);
      expect(h.backend.calls('GET', _path), hasLength(2));
      await group_fixture.replaceOwner(h);
      await tester.pumpAndSettle();
      expect(find.byType(EphemeralMediaImage), findsNothing);
      expect(cache.containsKey(key), isFalse);
    },
  );
  testWidgets(
    'gallery video data-saver poster uses ephemeral provider without initializing playback',
    (tester) async {
      final h = TestHarness();
      await h.boot();
      await h.services.settings.setDataSaver(DataSaverMode.always);
      const poster = 'https://storage.example.test/synthetic-video-poster';
      const key = NetworkImage(poster);
      final cache = PaintingBinding.instance.imageCache;
      cache.putIfAbsent(
        key,
        () => OneFrameImageStreamCompleter(Completer<ImageInfo>().future),
      );
      addTearDown(() => cache.evict(key));
      final asset = MediaAsset.fromJson({
        'id': _docId,
        'kind': 'VIDEO',
        'status': 'READY',
        'renditions': [
          document_fixture.rendition(
            variant: 'POSTER',
            mime: 'image/png',
            url: poster,
          ),
          document_fixture.rendition(
            variant: 'HLS',
            mime: 'application/vnd.apple.mpegurl',
            url: 'https://storage.example.test/synthetic-playlist',
          ),
        ],
      });
      await pumpScreen(
        tester,
        h,
        Scaffold(body: AssetVideoPlayer(asset: asset, ephemeralPoster: true)),
      );
      await tester.pumpAndSettle();
      expect(find.byType(EphemeralMediaImage), findsOneWidget);
      expect(find.byType(CachedNetworkImage), findsNothing);
      final l = await english();
      expect(find.text(l.dataSaverTapToPlay), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(cache.containsKey(key), isFalse);
    },
  );
  testWidgets(
    'open document dialog retires at signed expiry timer and cannot hand off',
    (tester) async {
      final h = group_fixture.fixture();
      final launches = <Uri>[];
      final prior = ExternalLinks.launcher;
      ExternalLinks.launcher = (uri) async {
        launches.add(uri);
        return true;
      };
      addTearDown(() => ExternalLinks.launcher = prior);
      final expiry = DateTime.now()
          .toUtc()
          .add(const Duration(minutes: 5))
          .toIso8601String();
      h.backend.on('GET', _path, (_) => page([doc(expiry: expiry)]));
      await details(tester, h);
      await open(tester);
      final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
      await tester.tap(find.widgetWithText(ListTile, l.messagesDocument));
      await tester.pumpAndSettle();
      expect(find.byType(MessageDocumentCard), findsOneWidget);
      expect(find.text(l.messagesDocumentOpen), findsOneWidget);
      await tester.pump(const Duration(minutes: 6));
      await tester.pumpAndSettle();
      expect(find.byType(MessageDocumentCard), findsNothing);
      expect(find.text(l.messagesDocumentOpen), findsNothing);
      expect(find.text(l.mediaUnavailable), findsOneWidget);
      expect(launches, isEmpty);
      expect(h.backend.calls('GET', _path), hasLength(2));
      await tester.tap(find.text(l.actionClose));
      await tester.pumpAndSettle();
    },
  );
  for (final condition in ['removed', 'changed', 'denied', 'blocked']) {
    testWidgets(
      'explicit browser tap refuses $condition current document after dialog opened',
      (tester) async {
        final h = group_fixture.fixture();
        final launches = <Uri>[];
        final prior = ExternalLinks.launcher;
        ExternalLinks.launcher = (uri) async {
          launches.add(uri);
          return true;
        };
        addTearDown(() => ExternalLinks.launcher = prior);
        var reads = 0;
        h.backend.on('GET', _path, (_) {
          reads++;
          if (reads <= 2) return page([doc()]);
          return switch (condition) {
            'removed' => page([]),
            'changed' => page([
              {
                ...doc(),
                'attachments': [
                  {
                    ...document_fixture.asset(),
                    'id': '00000000-0000-4000-8000-000000000999',
                  },
                ],
              },
            ]),
            'blocked' => page([doc(blocked: true)]),
            _ => FakeBackend.json({
              'error': {
                'code': 'CONVERSATION_NOT_FOUND',
                'message': 'Unavailable',
              },
            }, 404),
          };
        });
        await details(tester, h);
        await open(tester);
        final l = L10n.of(tester.element(find.byType(GroupMediaScreen)));
        await tester.tap(find.widgetWithText(ListTile, l.messagesDocument));
        await tester.pumpAndSettle();
        expect(find.byType(MessageDocumentCard), findsOneWidget);
        expect(reads, 2);
        await tester.tap(find.text(l.messagesDocumentOpen));
        await tester.pumpAndSettle();
        expect(reads, 3);
        expect(find.byType(MessageDocumentCard), findsNothing);
        expect(launches, isEmpty);
        expect(h.backend.calls('GET', '/api/v1/media/*'), isEmpty);
        await tester.tap(find.text(l.actionClose));
        await tester.pumpAndSettle();
      },
    );
  }
}
