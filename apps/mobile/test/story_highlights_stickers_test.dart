import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/models/message.dart';
import 'package:nexora_mobile/src/models/story.dart';

void main() {
  group('StoryStickerRules.pollIsValid', () {
    test('accepts a question with two to four distinct answers', () {
      expect(StoryStickerRules.pollIsValid('Tea or coffee?', ['Tea', 'Coffee']), isTrue);
      expect(StoryStickerRules.pollIsValid('Pick', ['A', 'B', 'C', 'D']), isTrue);
    });

    test('rejects blanks, the wrong count and duplicates', () {
      expect(StoryStickerRules.pollIsValid('  ', ['A', 'B']), isFalse);
      expect(StoryStickerRules.pollIsValid('Q', ['A', ' ']), isFalse);
      expect(StoryStickerRules.pollIsValid('Q', ['A']), isFalse);
      expect(StoryStickerRules.pollIsValid('Q', ['A', 'B', 'C', 'D', 'E']), isFalse);
      expect(StoryStickerRules.pollIsValid('Q', ['Yes', ' yes ']), isFalse);
    });

    test('counts length in code points, like the server', () {
      final thirty = '😀' * StoryStickerRules.pollOptionMax;
      expect(StoryStickerRules.pollIsValid('Q', [thirty, 'B']), isTrue);
      expect(StoryStickerRules.pollIsValid('Q', ['$thirty😀', 'B']), isFalse);
      expect(StoryStickerRules.pollIsValid('q' * (StoryStickerRules.pollQuestionMax + 1), ['A', 'B']), isFalse);
    });

    test('mentions stack from the top and stay above the poll band', () {
      expect(StoryStickerRules.mentionY(0), closeTo(0.12, 1e-9));
      expect(StoryStickerRules.mentionY(20), lessThanOrEqualTo(0.55));
    });
  });

  group('StorySticker', () {
    test('a mention draft sends only the account id', () {
      final json = StorySticker.mention(userId: 'u1', positionY: 0.2).toJson();
      expect(json['kind'], 'MENTION');
      expect(json['payload'], {'userId': 'u1'});
      expect(json.containsKey('positionX'), isTrue);
    });

    test('a poll draft is trimmed', () {
      final json = StorySticker.pollDraft(question: ' Q ', options: [' A', 'B ']).toJson();
      expect(json['payload'], {
        'question': 'Q',
        'options': ['A', 'B'],
      });
    });

    test('parses the server view, clamping positions and reading the tally', () {
      final sticker = StorySticker.fromJson({
        'id': 's1',
        'kind': 'POLL',
        'payload': {
          'question': 'Q',
          'options': ['A', 'B'],
        },
        'positionX': 1.4,
        'positionY': -0.2,
        'poll': {
          'options': ['A', 'B'],
          'counts': [1, 3],
          'totalVotes': 4,
          'viewerVote': 1,
          'canVote': false,
        },
      });
      expect(sticker.positionX, 1.0);
      expect(sticker.positionY, 0.0);
      expect(sticker.options, ['A', 'B']);
      expect(sticker.poll!.showsResults, isTrue);
      expect(sticker.poll!.percentFor(0), 25);
      expect(sticker.poll!.percentFor(1), 75);
      expect(sticker.poll!.percentFor(7), 0);
    });

    test('a tally the server withheld is not shown', () {
      final results = StoryPollResults.fromJson({
        'options': ['A', 'B'],
        'canVote': true,
      });
      expect(results.showsResults, isFalse);
      expect(results.percentFor(0), 0);
    });
  });

  group('HighlightOrder.move', () {
    test('moves one step either way', () {
      expect(HighlightOrder.move(['a', 'b', 'c'], 1, -1), ['b', 'a', 'c']);
      expect(HighlightOrder.move(['a', 'b', 'c'], 1, 1), ['a', 'c', 'b']);
    });

    test('out of range is a no-op and never mutates the input', () {
      final ids = ['a', 'b'];
      expect(HighlightOrder.move(ids, 0, -1), ['a', 'b']);
      expect(HighlightOrder.move(ids, 1, 1), ['a', 'b']);
      expect(HighlightOrder.move(ids, 5, -1), ['a', 'b']);
      expect(ids, ['a', 'b']);
    });
  });

  test('StoryHighlight reads the cover and owner-only audience', () {
    final highlight = StoryHighlight.fromJson({
      'id': 'h1',
      'ownerId': 'u1',
      'title': 'Trips',
      'position': 0,
      'storyCount': 3,
      'cover': {'storyId': 's1', 'kind': 'TEXT', 'background': '#6360E8'},
    });
    expect(highlight.coverStoryId, 's1');
    expect(highlight.coverKind, 'TEXT');
    expect(highlight.audience, isNull);
  });

  test('a STORY_REPLY message carries its story reference', () {
    final message = Message.fromJson({
      'id': 'm1',
      'kind': 'STORY_REPLY',
      'body': 'Nice',
      'storyId': 's1',
      'sentAt': '2026-01-01T00:00:00Z',
    });
    expect(message.isStoryReply, isTrue);
    expect(message.storyId, 's1');
  });
}
