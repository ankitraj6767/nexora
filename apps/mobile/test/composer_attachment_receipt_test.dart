import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/home/composer_screen.dart';
import 'package:nexora_mobile/src/features/home/home_shell.dart';

import 'support/harness.dart';

const _one = 'ee37812f-d217-46d6-a699-000000000001';
const _two = 'ee37812f-d217-46d6-a699-000000000002';
const _other = 'ee37812f-d217-46d6-a699-000000000003';
const _postId = 'ee37812f-d217-46d6-a699-000000000004';
const _post = '/api/v1/posts';
const _body = 'Fictional photos for a private test';
const _posted = 'Posted.';
const _notAll = 'Posted. Not all attachments were confirmed.';
const _processing = 'Posted. Media is still processing.';
const _unavailable = 'Attachment status couldn’t be verified.';

Map<String, Object?> _asset(String id, [String? status = 'READY']) => {
  'id': id,
  'kind': 'IMAGE',
  'status': ?status,
  'contentType': 'image/jpeg',
  'renditions': [],
  'captions': [],
};

Map<String, Object?> _receipt(
  List<Object?> media, {
  String owner = 'u-me',
  bool includeMedia = true,
}) => {
  'id': _postId,
  'authorId': owner,
  'isOwn': true,
  'state': 'PUBLISHED',
  'pendingApproval': false,
  'audience': 'PRIVATE',
  'kind': 'GALLERY',
  'body': _body,
  if (includeMedia) 'media': media,
};

Future<TestHarness> _ready(
  WidgetTester tester,
  FutureOr<Object?> Function(http.Request) receipt,
) async {
  final h = TestHarness(
    storage: {
      'nx_access_token': 'fictional-compose-access',
      'nx_refresh_token': 'fictional-compose-refresh',
      'nx_composer_draft': jsonEncode({'viewerId': 'u-me', 'data': {
        'body': _body,
        'audience': 'PRIVATE',
        'attachments': [
          {'assetId': _one, 'contentType': 'image/jpeg', 'name': 'one.jpg'},
          {'assetId': _two, 'contentType': 'image/jpeg', 'name': 'two.jpg'},
        ],
      }}),
    },
  );
  h.backend
    ..on('GET', '/api/v1/media/$_one', (_) => _asset(_one))
    ..on('GET', '/api/v1/media/$_two', (_) => _asset(_two))
    ..on('POST', _post, receipt);
  await bootApp(tester, h);
  GoRouter.of(tester.element(find.byType(HomeShell))).push<String>('/compose');
  await tester.pumpAndSettle();
  expect(find.byType(ComposerScreen), findsOneWidget);
  expect(find.text('one.jpg'), findsOneWidget);
  expect(find.text('two.jpg'), findsOneWidget);
  // Let the fixture setup snackbar expire before exercising the submit UI.
  await tester.pump(const Duration(seconds: 5));
  await tester.pumpAndSettle();
  return h;
}

Future<void> _postOnce(WidgetTester tester) async {
  final words = await english();
  await tester.tap(find.widgetWithText(FilledButton, words.actionPost));
  await tester.pump();
}

void _ordinaryTraffic(TestHarness h) {
  final called = h.backend.calls('POST', _post);
  expect(called, hasLength(1));
  expect(jsonDecode(called.single.body), {
    'body': _body,
    'audience': 'PRIVATE',
    'mediaAssetIds': [_one, _two],
    'replySettings': 'EVERYONE',
  });
  expect(h.backend.calls('GET', '/api/v1/media/$_one'), hasLength(1));
  expect(h.backend.calls('GET', '/api/v1/media/$_two'), hasLength(1));
  expect(h.backend.calls('GET', '/api/v1/posts/$_postId'), isEmpty);
  expect(h.backend.calls('DELETE', '/api/v1/media/*'), isEmpty);
}

void main() {
  for (final (name, response, shown) in [
    ('one omitted', FakeBackend.json(_receipt([_asset(_one)]), 201), _notAll),
    ('all omitted', FakeBackend.json(_receipt([]), 201), _notAll),
    (
      'complete processing',
      FakeBackend.json(
        _receipt([_asset(_one), _asset(_two, 'PROCESSING')]),
        201,
      ),
      _processing,
    ),
    (
      'confirmed ready',
      FakeBackend.json(_receipt([_asset(_one), _asset(_two)]), 201),
      _posted,
    ),
    (
      'no typed array',
      FakeBackend.json(_receipt([], includeMedia: false), 201),
      _unavailable,
    ),
    (
      'malformed status does not become pending',
      FakeBackend.json(_receipt([_asset(_one), _asset(_two, null)]), 201),
      _unavailable,
    ),
    (
      'different purported asset',
      FakeBackend.json(_receipt([_asset(_one), _asset(_other)]), 201),
      _unavailable,
    ),
    (
      'duplicate purported asset',
      FakeBackend.json(_receipt([_asset(_one), _asset(_one)]), 201),
      _unavailable,
    ),
    (
      'different purported post owner',
      FakeBackend.json(_receipt([_asset(_one)], owner: 'fictional-other'), 201),
      _unavailable,
    ),
    (
      'different success status',
      FakeBackend.json(_receipt([_asset(_one)]), 202),
      _unavailable,
    ),
    (
      'native terminal processing error not pending',
      FakeBackend.json(_receipt([_asset(_one), _asset(_two, 'FAILED')]), 201),
      _unavailable,
    ),
  ]) {
    testWidgets('current ordinary compose receipt: $name', (tester) async {
      final h = await _ready(tester, (_) => response);
      await _postOnce(tester);
      await tester.pumpAndSettle();
      final unconfirmed = name == 'different purported post owner' || name == 'different success status';
      if (unconfirmed) {
        expect(find.byType(ComposerScreen), findsOneWidget);
        expect(find.text((await english()).composerPublishUnconfirmed), findsOneWidget);
        expect(find.text(_body), findsOneWidget);
        expect(h.services.outbox.entries, isEmpty);
      } else {
        expect(find.byType(ComposerScreen), findsNothing);
        expect(find.text(shown), findsOneWidget);
      }
      for (final other in [_posted, _notAll, _processing, _unavailable]) {
        if (other != shown) expect(find.text(other), findsNothing);
      }
      _ordinaryTraffic(h);
    });
  }

  testWidgets('ordinary credential renewal retires pending attachment text', (
    tester,
  ) async {
    final pending = Completer<http.Response>();
    final h = await _ready(tester, (_) => pending.future);
    await _postOnce(tester);
    expect(h.backend.calls('POST', _post), hasLength(1));
    await h.services.api.setTokens(
      const TokenPair(
        accessToken: 'fictional-new-access',
        refreshToken: 'fictional-new-refresh',
      ),
    );
    pending.complete(FakeBackend.json(_receipt([_asset(_one)]), 201));
    await tester.pumpAndSettle();
    expect(find.text(_notAll), findsNothing);
    expect(find.text(_processing), findsNothing);
    _ordinaryTraffic(h);
  });
}
