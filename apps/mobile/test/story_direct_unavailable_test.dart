import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/stories/story_viewer_screen.dart';

import 'support/harness.dart';

const _id = '11111111-1111-4111-8111-111111111111';
const _view = '/api/v1/stories/$_id';
const _highlight = '/api/v1/stories/highlights/$_id';
const _rawMessage =
    'Synthetic wire reason that the neutral screen should not expose';

Object _error(String code, int status) => FakeBackend.json({
  'error': {'code': code, 'message': _rawMessage},
}, status);

void main() {
  for (final (status, code) in [
    (404, 'STORY_NOT_FOUND'),
    (410, 'STORY_EXPIRED'),
  ]) {
    testWidgets('exact direct-story $status is the same neutral terminal view', (
      tester,
    ) async {
      final harness = TestHarness();
      harness.backend.on('GET', _view, (_) => _error(code, status));
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        const StoryViewerScreen.single(storyId: _id),
      );
      await tester.pumpAndSettle();

      expect(find.text(l10n.storyUnavailableTitle), findsOneWidget);
      expect(find.text(l10n.storyUnavailableBody), findsOneWidget);
      expect(find.text(l10n.actionRetry), findsNothing);
      expect(find.text(_rawMessage), findsNothing);
      expect(harness.backend.calls('GET', _view), hasLength(1));
      expect(harness.backend.calls('GET', _highlight), isEmpty);
      expect(
        harness.backend.calls('POST', '/api/v1/stories/$_id/views'),
        isEmpty,
      );
      // This route never starts playback; closing it must still dispose safely.
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(tester.takeException(), isNull);
    });
  }

  for (final (status, code) in [
    (410, 'UNRELATED_GONE'),
    (503, 'STORY_EXPIRED'),
  ]) {
    testWidgets(
      'an unconfirmed $status/$code retains ordinary explicit retry',
      (tester) async {
        final harness = TestHarness();
        var reads = 0;
        harness.backend.on('GET', _view, (_) {
          return reads++ == 0
              ? _error(code, status)
              : _error('STORY_NOT_FOUND', 404);
        });
        await harness.boot();
        final l10n = await english();
        const screen = StoryViewerScreen.single(storyId: _id);
        await pumpScreen(tester, harness, screen);
        await tester.pumpAndSettle();

        expect(find.text(l10n.storyUnavailableTitle), findsNothing);
        expect(find.text(l10n.actionRetry), findsOneWidget);
        expect(harness.backend.calls('GET', _view), hasLength(1));
        await tester.tap(find.text(l10n.actionRetry));
        await tester.pumpAndSettle();
        expect(harness.backend.calls('GET', _view), hasLength(2));
        expect(find.text(l10n.storyUnavailableTitle), findsOneWidget);
      },
    );
  }

  testWidgets('highlight failures do not use the direct-story expiry rule', (
    tester,
  ) async {
    final harness = TestHarness();
    harness.backend.on('GET', _highlight, (_) => _error('STORY_EXPIRED', 410));
    await harness.boot();
    final l10n = await english();
    await pumpScreen(
      tester,
      harness,
      const StoryViewerScreen.highlight(highlightId: _id),
    );
    await tester.pumpAndSettle();

    expect(find.text(l10n.storyUnavailableTitle), findsNothing);
    expect(find.text(l10n.actionRetry), findsOneWidget);
    expect(harness.backend.calls('GET', _highlight), hasLength(1));
    expect(harness.backend.calls('GET', _view), isEmpty);
  });

  testWidgets(
    'a readable own archived story still opens from an exact response',
    (tester) async {
      final harness = TestHarness();
      harness.backend.on(
        'GET',
        _view,
        (_) => {
          'id': _id,
          'authorId': viewerProfile['userId'],
          'kind': 'TEXT',
          'textBody': 'Author’s own story',
          'createdAt': '2020-01-01T12:00:00Z',
          'expiresAt': '2020-01-02T12:00:00Z',
          'archivedAt': '2020-01-02T12:00:00Z',
        },
      );
      await harness.boot();
      final l10n = await english();
      await pumpScreen(
        tester,
        harness,
        const StoryViewerScreen.single(storyId: _id),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 40));
      expect(find.text('Author’s own story'), findsOneWidget);
      expect(find.text(l10n.storyUnavailableTitle), findsNothing);
      expect(harness.backend.calls('GET', _view), hasLength(1));
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
