import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/features/home/post_card.dart';
import 'package:nexora_mobile/src/features/media/captions_sheet.dart';
import 'package:nexora_mobile/src/models/post.dart';
import 'package:nexora_mobile/src/models/media.dart';
import 'package:nexora_mobile/src/util/caption_language.dart';
import 'package:video_player/video_player.dart';

import 'support/harness.dart';

const _video = MediaAsset(id: 'v-1', kind: 'VIDEO', status: 'READY', renditions: []);

Map<String, Object?> _track(String language, String label, {String? url}) => {
      'language': language,
      'label': label,
      'captionAssetId': 'cap-$language',
      'url': url,
      'expiresAt': url == null ? null : '2030-01-01T00:00:00Z',
      'createdAt': '2026-01-01T00:00:00Z',
    };

const _vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello there\n';

void main() {
  group('caption model', () {
    test('MediaView.captions parses, and is empty when absent or malformed', () {
      final asset = MediaAsset.fromJson({
        'id': 'v-1',
        'kind': 'VIDEO',
        'status': 'READY',
        'renditions': [],
        'captions': [
          {'language': 'en', 'label': 'English', 'url': 'https://cdn.test/en.vtt', 'expiresAt': '2030-01-01T00:00:00Z'},
          {'language': 'pt-BR', 'label': null, 'url': 'https://cdn.test/pt.vtt'},
          {'language': 'es'}, // no URL: unplayable, dropped
          'nonsense',
        ],
      });
      expect(asset.captions.map((c) => c.language), ['en', 'pt-BR']);
      expect(asset.captions.first.label, 'English');
      expect(asset.captions.first.expiresAt, DateTime.utc(2030));
      // A missing label falls back to the tag rather than an empty menu row.
      expect(asset.captions.last.label, 'pt-BR');

      final old = MediaAsset.fromJson({'id': 'v-2', 'kind': 'VIDEO', 'status': 'READY'});
      expect(old.captions, isEmpty);
    });

    test('REJECTED is terminal, like FAILED', () {
      final asset = MediaAsset.fromJson({'id': 'c', 'kind': 'CAPTION', 'status': 'REJECTED'});
      expect(asset.hasFailed, isTrue);
      expect(asset.isPending, isFalse);
    });

    test('owner track view parses a not-yet-playable track', () {
      final track = CaptionTrack.fromJson(_track('en', 'English'));
      expect(track.captionAssetId, 'cap-en');
      expect(track.isPlayable, isFalse);
      expect(CaptionTrack.fromJson(_track('en', 'English', url: 'https://x/en.vtt')).isPlayable, isTrue);
    });
  });

  group('caption validation mirrors CaptionService', () {
    test('language tags are canonicalised or refused', () {
      expect(canonicalCaptionLanguage('en'), 'en');
      expect(canonicalCaptionLanguage(' EN-gb '), 'en-GB');
      expect(canonicalCaptionLanguage('pt_br'), 'pt-BR');
      expect(canonicalCaptionLanguage('zh-hant-tw'), 'zh-Hant-TW');
      expect(canonicalCaptionLanguage('es-419'), 'es-419');
      expect(canonicalCaptionLanguage('sl-rozaj'), 'sl-rozaj');
      expect(canonicalCaptionLanguage('zh-yue-HK'), 'yue-HK');
      for (final bad in ['', 'e', 'english', 'en-x-private', 'de-u-co-phonebk', 'en--GB', 'en-GB-', '12']) {
        expect(canonicalCaptionLanguage(bad), isNull, reason: bad);
      }
      expect(canonicalCaptionLanguage('en-${'a' * 40}'), isNull);
    });

    test('labels are 1–80 code points with no quotes or control characters', () {
      expect(captionLabelProblem('English'), isNull);
      expect(captionLabelProblem('Español (CC)'), isNull);
      expect(captionLabelProblem('   '), CaptionLabelProblem.required);
      expect(captionLabelProblem('a' * 81), CaptionLabelProblem.tooLong);
      expect(captionLabelProblem('😀' * 80), isNull, reason: 'counted in code points, not UTF-16 units');
      expect(captionLabelProblem('Say "hi"'), CaptionLabelProblem.invalidCharacters);
      expect(captionLabelProblem('tab\there'), CaptionLabelProblem.invalidCharacters);
    });
  });

  test('a track is read from its signed URL without the session token, and parses as WebVTT', () async {
    final harness = TestHarness();
    harness.backend.on('GET', '/captions/en.vtt', (_) => http.Response(_vtt, 200));
    await harness.boot();

    final text = await harness.services.media.captionText('https://cdn.test/captions/en.vtt?exp=1&sig=abc');
    final request = harness.backend.calls('GET', '/captions/en.vtt').single;
    expect(request.headers.keys.map((k) => k.toLowerCase()), isNot(contains('authorization')));
    expect(request.url.queryParameters['sig'], 'abc');

    final captions = WebVTTCaptionFile(text).captions;
    expect(captions.single.text, 'Hello there');
    expect(captions.single.end, const Duration(seconds: 2));
  });

  group('post menu', () {
    Post post({required bool isOwn, required String kind}) => Post.fromJson({
          'id': 'p1',
          'authorId': isOwn ? 'u-me' : 'u-priya',
          'authorHandle': isOwn ? 'ankit' : 'priya',
          'authorDisplayName': isOwn ? 'Ankit Raj' : 'Priya',
          'body': 'Clip',
          'audience': 'PUBLIC',
          'createdAt': DateTime.now().toUtc().toIso8601String(),
          'isOwn': isOwn,
          'canReply': true,
          'media': [
            // READY: a processing tile animates, and pumpAndSettle would never settle.
            {'id': 'v-1', 'kind': kind, 'status': 'READY', 'renditions': []},
          ],
        });

    Future<void> openMenu(WidgetTester tester, TestHarness harness, Post post) async {
      await pumpScreen(tester, harness, Scaffold(body: SingleChildScrollView(child: PostCard(post: post))));
      await tester.tap(find.byIcon(Icons.more_horiz));
      await tester.pumpAndSettle();
    }

    testWidgets("offers Captions on the author's own video post and opens the sheet", (tester) async {
      final harness = TestHarness();
      harness.backend.on('GET', '/api/v1/media/v-1/captions', (_) => const <Object?>[]);
      await harness.boot();
      final l10n = await english();
      await openMenu(tester, harness, post(isOwn: true, kind: 'VIDEO'));
      await tester.ensureVisible(find.byKey(const Key('post-menu-captions')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('post-menu-captions')));
      await tester.pumpAndSettle();
      expect(find.text(l10n.captionsSheetTitle), findsOneWidget);
      expect(find.text(l10n.captionsEmpty), findsOneWidget);
      expect(harness.backend.calls('GET', '/api/v1/media/v-1/captions'), hasLength(1));
    });

    testWidgets("does not offer Captions on someone else's video or on a photo post", (tester) async {
      final harness = TestHarness();
      await harness.boot();
      await openMenu(tester, harness, post(isOwn: false, kind: 'VIDEO'));
      expect(find.byKey(const Key('post-menu-captions')), findsNothing);
      Navigator.of(tester.element(find.byType(ListTile).first)).pop();
      await tester.pumpAndSettle();
      await openMenu(tester, harness, post(isOwn: true, kind: 'IMAGE'));
      expect(find.byKey(const Key('post-menu-captions')), findsNothing);
    });
  });

  group('captions sheet', () {
    TestHarness scripted() {
      final harness = TestHarness();
      final tracks = <Map<String, Object?>>[_track('en', 'English', url: 'https://cdn.test/en.vtt')];
      harness.backend
        ..on('GET', '/api/v1/media/v-1/captions', (_) => tracks)
        ..on('POST', '/api/v1/media/tickets', (_) => {
              'assetId': 'cap-new',
              'ticketId': 't-1',
              'url': 'https://storage.test/uploads/cap-new',
              'method': 'PUT',
              'headers': {'Content-Type': 'text/vtt'},
              'expiresAt': '2030-01-01T00:00:00Z',
            })
        ..on('PUT', '/uploads/cap-new', (_) => http.Response('', 200))
        ..on('POST', '/api/v1/media/cap-new/complete', (_) => {
              'id': 'cap-new',
              'kind': 'CAPTION',
              'status': 'READY',
              'contentType': 'text/vtt',
              'renditions': [],
              'captions': [],
            })
        ..on('POST', '/api/v1/media/v-1/captions', (request) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          return _track(body['language'] as String, body['label'] as String);
        })
        ..on('DELETE', '/api/v1/media/v-1/captions/*', (_) => http.Response('', 204));
      return harness;
    }

    Future<void> tapVisible(WidgetTester tester, Finder finder) async {
      await tester.ensureVisible(finder);
      await tester.pumpAndSettle();
      await tester.tap(finder);
      await tester.pumpAndSettle();
    }

    testWidgets('lists tracks, uploads a .vtt as text/vtt and attaches it, and removes one', (tester) async {
      final harness = scripted();
      await harness.boot();
      final l10n = await english();
      final bytes = Uint8List.fromList(utf8.encode(_vtt));
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: CaptionsSheet(
            videos: const [_video],
            pickFile: () async => PickedCaptionFile(name: 'subs.PT.vtt', bytes: bytes),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('English'), findsOneWidget);
      expect(find.byKey(const Key('caption-track-en')), findsOneWidget);

      // Refused locally, before any upload: nothing chosen, bad tag, quoted label.
      await tapVisible(tester, find.byKey(const Key('captions-add')));
      expect(find.text(l10n.captionsFileRequired), findsOneWidget);
      await tapVisible(tester, find.byKey(const Key('captions-choose-file')));
      expect(find.text('subs.PT.vtt'), findsOneWidget);
      await tester.enterText(find.byKey(const Key('captions-language')), 'en-x-mine');
      await tester.enterText(find.byKey(const Key('captions-label')), 'Say "hi"');
      await tapVisible(tester, find.byKey(const Key('captions-add')));
      expect(find.text(l10n.captionsLanguageInvalid), findsOneWidget);
      expect(find.text(l10n.captionsLabelInvalid), findsOneWidget);
      expect(harness.backend.calls('POST', '/api/v1/media/tickets'), isEmpty);

      await tester.enterText(find.byKey(const Key('captions-language')), 'pt_br');
      await tester.enterText(find.byKey(const Key('captions-label')), 'Português');
      await tapVisible(tester, find.byKey(const Key('captions-add')));

      final ticket = jsonDecode(harness.backend.calls('POST', '/api/v1/media/tickets').single.body) as Map;
      expect(ticket, {'contentType': 'text/vtt', 'byteSize': bytes.length});
      final put = harness.backend.calls('PUT', '/uploads/cap-new').single;
      expect(put.headers.keys.map((k) => k.toLowerCase()), isNot(contains('authorization')));
      expect(put.bodyBytes, bytes);
      expect(harness.backend.calls('POST', '/api/v1/media/cap-new/complete'), hasLength(1));
      final attach = jsonDecode(harness.backend.calls('POST', '/api/v1/media/v-1/captions').single.body) as Map;
      // Canonicalised the way the server would, so the tag shown is the tag stored.
      expect(attach, {'captionAssetId': 'cap-new', 'language': 'pt-BR', 'label': 'Português'});
      expect(find.text(l10n.captionsAdded), findsOneWidget);
      expect(find.byKey(const Key('caption-track-pt-BR')), findsOneWidget);
      // Attached but the returned view has no URL yet: shown as pending, not as playable.
      expect(find.text(l10n.captionsTrackPending('pt-BR')), findsOneWidget);

      // Snackbars queue; clear the "added" one so the next can be asserted.
      tester.state<ScaffoldMessengerState>(find.byType(ScaffoldMessenger)).removeCurrentSnackBar();
      await tester.pumpAndSettle();
      await tapVisible(tester, find.byKey(const Key('caption-remove-en')));
      expect(find.text(l10n.captionsRemoveTitle), findsOneWidget);
      await tester.tap(find.widgetWithText(TextButton, l10n.actionRemove));
      await tester.pumpAndSettle();
      expect(harness.backend.calls('DELETE', '/api/v1/media/v-1/captions/en'), hasLength(1));
      expect(find.byKey(const Key('caption-track-en')), findsNothing);
      expect(find.text(l10n.captionsRemoved), findsOneWidget);
    });

    testWidgets('refuses a file that is not .vtt, and shows the server refusal when attaching', (tester) async {
      final harness = scripted();
      harness.backend.on(
        'POST',
        '/api/v1/media/v-1/captions',
        (_) => FakeBackend.json({
          'error': {'code': 'VALIDATION_FAILED', 'message': 'A video can have up to 30 caption languages.'},
        }, 400),
      );
      await harness.boot();
      final l10n = await english();
      var name = 'notes.srt';
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: CaptionsSheet(
            videos: const [_video],
            pickFile: () async => PickedCaptionFile(name: name, bytes: Uint8List.fromList(utf8.encode(_vtt))),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tapVisible(tester, find.byKey(const Key('captions-choose-file')));
      expect(find.text(l10n.captionsFileNotVtt), findsOneWidget);
      expect(find.text(l10n.captionsFileNone), findsOneWidget);

      name = 'subs.vtt';
      await tapVisible(tester, find.byKey(const Key('captions-choose-file')));
      await tester.enterText(find.byKey(const Key('captions-language')), 'es');
      await tester.enterText(find.byKey(const Key('captions-label')), 'Español');
      await tapVisible(tester, find.byKey(const Key('captions-add')));
      expect(find.text('A video can have up to 30 caption languages.'), findsOneWidget);
      expect(find.byKey(const Key('caption-track-es')), findsNothing);

      // A retry reuses the uploaded caption asset instead of uploading the file again.
      await tapVisible(tester, find.byKey(const Key('captions-add')));
      expect(harness.backend.calls('POST', '/api/v1/media/tickets'), hasLength(1));
      expect(harness.backend.calls('POST', '/api/v1/media/v-1/captions'), hasLength(2));
    });
  });
}
