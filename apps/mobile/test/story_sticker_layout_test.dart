import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/stories/story_sticker_positioner.dart';
import 'package:nexora_mobile/src/models/story.dart';
import 'package:nexora_mobile/src/models/story_sticker_layout.dart';

import 'support/harness.dart';

void main() {
  group('StickerLayout', () {
    test('clamps each kind into its safe area, inside [0, 1]', () {
      for (final kind in ['MENTION', 'POLL']) {
        final area = StickerLayout.safeAreaFor(kind);
        expect(StickerLayout.clamp(kind, (x: -2, y: 5)), (x: area.minX, y: area.maxY));
        expect(StickerLayout.clamp(kind, (x: double.nan, y: 0.5)).x, closeTo((area.minX + area.maxX) / 2, 1e-9));
        expect(area.minX, greaterThanOrEqualTo(0));
        expect(area.maxX, lessThanOrEqualTo(1));
        expect(area.minY, greaterThanOrEqualTo(0));
        expect(area.maxY, lessThanOrEqualTo(1));
      }
      expect(StickerLayout.clamp('MENTION', (x: 0.123456, y: 0.5)), (x: 0.1235, y: 0.5));
    });

    test('defaults: mentions stack from the top above the poll band, the poll sits low', () {
      expect(StickerLayout.defaultPosition('MENTION', 0).y, closeTo(0.14, 1e-9));
      expect(StickerLayout.defaultPosition('MENTION', 30).y, lessThanOrEqualTo(0.55));
      expect(StickerLayout.defaultPosition('POLL', 0), (x: 0.5, y: 0.7));
    });

    test('nudges by a step, a large step, and stops at the safe area', () {
      const start = (x: 0.5, y: 0.5);
      expect(StickerLayout.nudge('MENTION', start, dx: 1), (x: 0.52, y: 0.5));
      expect(StickerLayout.nudge('MENTION', start, dy: -1, large: true), (x: 0.5, y: 0.4));
      final area = StickerLayout.safeAreaFor('POLL');
      expect(StickerLayout.nudge('POLL', (x: area.maxX, y: 0.5), dx: 1, large: true).x, area.maxX);
    });

    test('a drag moves by the frame fraction, clamped, and a zero-size frame does not move it', () {
      expect(StickerLayout.dragged('MENTION', (x: 0.5, y: 0.5), 20, -40, 200, 400), (x: 0.6, y: 0.4));
      expect(StickerLayout.dragged('MENTION', (x: 0.5, y: 0.5), 5000, 0, 200, 400).x,
          StickerLayout.safeAreaFor('MENTION').maxX);
      expect(StickerLayout.dragged('MENTION', (x: 0.5, y: 0.5), 20, 20, 0, 0), (x: 0.5, y: 0.5));
    });

    test('drafts carry the chosen position as positionX/positionY', () {
      final mention = StorySticker.mention(userId: 'u1', positionX: 0.3, positionY: 0.4).toJson();
      expect(mention['positionX'], 0.3);
      expect(mention['positionY'], 0.4);
      final poll = StorySticker.pollDraft(question: 'Q', options: ['A', 'B'], positionX: 0.45, positionY: 0.6);
      expect(poll.toJson(), containsPair('positionX', 0.45));
      expect(poll.toJson(), containsPair('positionY', 0.6));
      // Unchanged defaults for callers that do not place it.
      expect(StorySticker.pollDraft(question: 'Q', options: ['A', 'B']).positionY, 0.7);
    });
  });

  group('StickerPositionLayer', () {
    Future<List<(String, StickerPoint)>> pumpLayer(WidgetTester tester, StickerPoint start) async {
      final moves = <(String, StickerPoint)>[];
      final harness = TestHarness();
      await harness.boot();
      var position = start;
      await pumpScreen(
        tester,
        harness,
        Scaffold(
          body: Center(
            child: SizedBox(
              width: 200,
              height: 400,
              child: StatefulBuilder(
                builder: (context, setState) => StickerPositionLayer(
                  stickers: [
                    PlacedStorySticker(
                      key: StickerLayout.mentionKey('u1'),
                      kind: 'MENTION',
                      label: '@asha',
                      spokenName: '@asha',
                      position: position,
                    ),
                  ],
                  onMoved: (key, next) => setState(() {
                    position = next;
                    moves.add((key, next));
                  }),
                ),
              ),
            ),
          ),
        ),
      );
      return moves;
    }

    testWidgets('dragging a sticker moves it by the frame fraction', (tester) async {
      final moves = await pumpLayer(tester, (x: 0.5, y: 0.5));
      await tester.drag(find.text('@asha'), const Offset(40, -80));
      await tester.pumpAndSettle();
      expect(moves, isNotEmpty);
      expect(moves.last.$1, StickerLayout.mentionKey('u1'));
      expect(moves.last.$2.x, closeTo(0.7, 0.03));
      expect(moves.last.$2.y, closeTo(0.3, 0.03));
    });

    testWidgets('arrow keys nudge a focused sticker', (tester) async {
      final moves = await pumpLayer(tester, (x: 0.5, y: 0.5));
      await tester.tap(find.text('@asha'));
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
      await tester.pump();
      expect(moves.last.$2, (x: 0.52, y: 0.5));
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.pump();
      expect(moves.last.$2, (x: 0.52, y: 0.52));
    });

    testWidgets('the label says where the sticker is, and screen readers get move actions', (tester) async {
      final semantics = tester.ensureSemantics();
      await pumpLayer(tester, (x: 0.5, y: 0.25));
      final l10n = await english();
      final label = l10n.storyStickerMoveLabel('@asha', 50, 25);
      expect(find.bySemanticsLabel(label), findsOneWidget);
      final node = tester.getSemantics(find.bySemanticsLabel(label));
      final actions = node.getSemanticsData().customSemanticsActionIds ?? const <int>[];
      expect(actions, hasLength(4));
      semantics.dispose();
    });
  });
}
