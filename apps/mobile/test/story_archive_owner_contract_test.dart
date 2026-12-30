import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:nexora_mobile/src/core/api_exception.dart';
import 'package:nexora_mobile/src/core/token_store.dart';
import 'package:nexora_mobile/src/features/stories/story_archive_screen.dart';

import 'support/harness.dart';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';
const highlightId = '33333333-3333-4333-8333-333333333333';
const archive = '/api/v1/stories/archive';
const highlights = '/api/v1/stories/users/u-me/highlights';
const detail = '/api/v1/stories/highlights/$highlightId';
const add = '$detail/stories';

Map<String, Object?> story(String id, String time, {String owner = 'u-me'}) => {
  'id': id,
  'authorId': owner,
  'kind': 'TEXT',
  'textBody': 'Synthetic archive',
  'createdAt': time,
  'expiresAt': '2026-12-03T00:00:00Z',
  'archivedAt': '2026-12-03T00:00:00Z',
};
Map<String, Object?> highlight({
  String owner = 'u-me',
  String id = highlightId,
  int count = 1,
  String title = 'Private old highlight',
}) => {
  'id': id,
  'ownerId': owner,
  'title': title,
  'position': 0,
  'storyCount': count,
  'audience': 'FOLLOWERS',
};
final archived = [
  story(first, '2026-12-01T00:00:00Z'),
  story(second, '2026-12-02T00:00:00Z'),
];

TestHarness fixture() {
  final h = TestHarness();
  h.backend
    ..on(
      'GET',
      archive,
      (r) => r.headers['Authorization'] == 'Bearer access'
          ? {'items': archived, 'nextCursor': null}
          : {'items': <Object>[], 'nextCursor': null},
    )
    ..on('GET', highlights, (_) => [highlight()])
    ..on(
      'GET',
      '/api/v1/stories/users/replacement-archive-owner/highlights',
      (_) => <Object>[],
    );
  return h;
}

Future<void> open(WidgetTester tester, TestHarness h) async {
  await h.boot();
  await pumpScreen(tester, h, const StoryArchiveScreen());
  await tester.pumpAndSettle();
}

Future<void> select(WidgetTester tester) async {
  final l10n = await english();
  for (final time in ['2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z']) {
    final date = DateFormat.yMMMd('en').format(DateTime.parse(time).toLocal());
    await tester.tap(find.bySemanticsLabel(l10n.storyArchiveStoryLabel(date)));
    await tester.pumpAndSettle();
  }
  expect(find.text(l10n.storyArchiveSelected(2)), findsOneWidget);
  await tester.tap(find.text(l10n.storyArchiveAddToHighlight));
  await tester.pumpAndSettle();
  expect(find.text('Private old highlight'), findsOneWidget);
}

Future<void> replace(TestHarness h) async {
  await h.services.api.setTokens(
    const TokenPair(
      accessToken: 'replacement-archive',
      refreshToken: 'replacement-archive-r',
    ),
  );
  h.backend.on(
    'GET',
    '/api/v1/users/me',
    (_) => {...viewerProfile, 'userId': 'replacement-archive-owner'},
  );
  await h.services.session.refreshProfile();
}

void main() {
  testWidgets(
    'empty archive page with opaque continuation keeps Load more until actual end',
    (tester) async {
      final h = fixture();
      const next = 'opaque+archive/cursor';
      h.backend.on('GET', archive, (request) {
        final cursor = request.url.queryParameters['cursor'];
        if (cursor == null) {
          return {'items': <Object>[], 'nextCursor': next};
        }
        expect(cursor, next);
        return {
          'items': [archived.first],
          'nextCursor': null,
        };
      });
      await open(tester, h);
      final l = await english();
      expect(find.text(l.storyArchiveEmptyTitle), findsNothing);
      expect(find.text(l.storyArchiveLoadMore), findsOneWidget);
      await tester.tap(find.text(l.storyArchiveLoadMore));
      await tester.pumpAndSettle();
      final date = DateFormat.yMMMd(
        'en',
      ).format(DateTime.parse('2026-12-01T00:00:00Z').toLocal());
      expect(
        find.bySemanticsLabel(l.storyArchiveStoryLabel(date)),
        findsOneWidget,
      );
      expect(find.text(l.storyArchiveLoadMore), findsNothing);
      expect(h.backend.calls('GET', archive), hasLength(2));
    },
  );

  testWidgets(
    'single selected archived story opens its existing viewer route; multi-selection retains highlight action',
    (tester) async {
      final h = fixture();
      await open(tester, h);
      final l = await english();
      final firstDate = DateFormat.yMMMd(
        'en',
      ).format(DateTime.parse('2026-12-01T00:00:00Z').toLocal());
      final secondDate = DateFormat.yMMMd(
        'en',
      ).format(DateTime.parse('2026-12-02T00:00:00Z').toLocal());
      final firstTile = find.bySemanticsLabel(
        l.storyArchiveStoryLabel(firstDate),
      );
      final secondTile = find.bySemanticsLabel(
        l.storyArchiveStoryLabel(secondDate),
      );
      expect(find.text(l.storyArchiveViewStory), findsNothing);
      await tester.tap(firstTile);
      await tester.pumpAndSettle();
      expect(find.text(l.storyArchiveViewStory), findsOneWidget);
      await tester.tap(secondTile);
      await tester.pumpAndSettle();
      expect(find.text(l.storyArchiveViewStory), findsNothing);
      expect(find.text(l.storyArchiveAddToHighlight), findsOneWidget);
      await tester.tap(secondTile);
      await tester.pumpAndSettle();
      await tester.tap(find.text(l.storyArchiveViewStory));
      await tester.pumpAndSettle();
      expect(find.text('route:/stories/view/$first'), findsOneWidget);
      expect(h.backend.calls('POST', add), isEmpty);
    },
  );

  testWidgets(
    'multi-add stops before second old selected story after credential replacement',
    (tester) async {
      final h = fixture();
      final held = Completer<Object?>();
      h.backend.on('POST', add, (_) => held.future);
      await open(tester, h);
      await select(tester);
      await tester.tap(find.text('Private old highlight'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      final requests = h.backend.calls('POST', add);
      expect(requests, hasLength(1));
      expect(jsonDecode(requests.single.body), {'storyId': first});
      await replace(h);
      await tester.pumpAndSettle();
      held.complete(FakeBackend.json(highlight(count: 2)));
      await tester.pumpAndSettle();
      final l10n = await english();
      expect(h.backend.calls('POST', add), hasLength(1));
      expect(h.backend.calls('GET', detail), isEmpty);
      expect(find.text(l10n.storyArchiveSelected(2)), findsNothing);
      expect(find.text('Private old highlight'), findsNothing);
    },
  );

  testWidgets(
    'old private highlight chooser and selection disappear on owner retirement',
    (tester) async {
      final h = fixture();
      await open(tester, h);
      await select(tester);
      await replace(h);
      await tester.pumpAndSettle();
      expect(find.text('Private old highlight'), findsNothing);
      expect(h.backend.calls('POST', add), isEmpty);
    },
  );

  testWidgets(
    'same-owner explicit multi-add confirms each exact 200 then reads actual membership in original order',
    (tester) async {
      final h = fixture();
      final added = <String>[];
      h.backend
        ..on('POST', add, (request) {
          added.add((jsonDecode(request.body) as Map)['storyId'] as String);
          return highlight(count: added.length);
        })
        ..on(
          'GET',
          detail,
          (_) => {'highlight': highlight(count: 2), 'stories': archived},
        );
      await open(tester, h);
      await select(tester);
      await tester.tap(find.text('Private old highlight'));
      await tester.pumpAndSettle();
      final l10n = await english();
      expect(added, [first, second]);
      expect(h.backend.calls('GET', detail), hasLength(1));
      expect(find.text(l10n.storyArchiveSelected(2)), findsNothing);
    },
  );

  test(
    'archive exact cursor distinguishes empty intermediate page from malformed or terminal response',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      for (final invalid in [
        {'items': []},
        {'items': [], 'nextCursor': 42},
        <Object>[],
      ]) {
        h.backend.on('GET', archive, (_) => invalid);
        await expectLater(
          h.services.stories.archivePage(),
          throwsFormatException,
        );
      }
      h.backend.on(
        'GET',
        archive,
        (_) => {'items': [], 'nextCursor': 'opaque-next'},
      );
      final page = await h.services.stories.archivePage();
      expect(page.items, isEmpty);
      expect(page.hasMore, isTrue);
      h.backend.on('GET', archive, (request) {
        expect(request.url.queryParameters['cursor'], 'opaque-next');
        return {'items': [], 'nextCursor': null};
      });
      expect(
        (await h.services.stories.archivePage(cursor: page.nextCursor)).hasMore,
        isFalse,
      );
    },
  );

  test(
    'native highlight mutation receipts have exact status, expected owner, ID and order',
    () async {
      final h = fixture();
      addTearDown(h.services.dispose);
      await h.boot();
      final service = h.services.stories;
      for (final invalid in [
        FakeBackend.json(highlight(title: 'New', count: 2), 200),
        FakeBackend.json(
          highlight(owner: 'other', title: 'New', count: 2),
          201,
        ),
        FakeBackend.json(highlight(title: 'Wrong', count: 2), 201),
      ]) {
        h.backend.on('POST', '/api/v1/stories/highlights', (_) => invalid);
        await expectLater(
          service.createHighlight(
            owner: 'u-me',
            title: 'New',
            storyIds: [first, second],
          ),
          throwsA(isA<ApiException>()),
        );
      }
      h.backend.on(
        'POST',
        '/api/v1/stories/highlights',
        (_) => FakeBackend.json(highlight(title: 'New', count: 2), 201),
      );
      expect(
        (await service.createHighlight(
          owner: 'u-me',
          title: 'New',
          storyIds: [first, second],
        )).id,
        highlightId,
      );
      h.backend.on(
        'PATCH',
        detail,
        (_) => highlight(id: second, title: 'Rename'),
      );
      await expectLater(
        service.updateHighlight(highlightId, owner: 'u-me', title: 'Rename'),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'PUT',
        '/api/v1/stories/highlights/order',
        (_) => [highlight(id: second), highlight()],
      );
      await expectLater(
        service.reorderHighlights([highlightId, second], owner: 'u-me'),
        throwsA(isA<ApiException>()),
      );
      h.backend.on(
        'PUT',
        '/api/v1/stories/highlights/order',
        (_) => [
          highlight(),
          {...highlight(id: second), 'position': 1},
        ],
      );
      expect(
        (await service.reorderHighlights([
          highlightId,
          second,
        ], owner: 'u-me')).map((h) => h.id),
        [highlightId, second],
      );
      h.backend.on(
        'GET',
        detail,
        (_) => {
          'highlight': highlight(),
          'stories': [story(first, '2026-12-01T00:00:00Z', owner: 'other')],
        },
      );
      await expectLater(
        service.ownHighlight(highlightId, owner: 'u-me'),
        throwsA(isA<ApiException>()),
      );
      h.backend.on('DELETE', detail, (_) => FakeBackend.json({}, 200));
      await expectLater(
        service.deleteHighlight(highlightId),
        throwsA(isA<ApiException>()),
      );
    },
  );
}
