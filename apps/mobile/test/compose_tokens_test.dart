import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:nexora_mobile/src/features/messages/messages_screen.dart';
import 'package:nexora_mobile/src/models/conversation.dart';
import 'package:nexora_mobile/src/util/compose_tokens.dart';

TextEditingValue at(String text, [int? cursor]) =>
    TextEditingValue(text: text, selection: TextSelection.collapsed(offset: cursor ?? text.length));

void main() {
  group('activeComposeToken', () {
    test('finds a mention being typed at the end', () {
      final token = activeComposeToken(at('hello @rah'));
      expect(token?.kind, ComposeTokenKind.mention);
      expect(token?.query, 'rah');
      expect((token!.start, token.end), (6, 10));
    });

    test('finds a hashtag, including a non-Latin one', () {
      expect(activeComposeToken(at('#flut'))?.kind, ComposeTokenKind.hashtag);
      expect(activeComposeToken(at('नमस्ते #दिल्ली'))?.query, 'दिल्ली');
    });

    test('ignores an email address, a bare trigger and a finished word', () {
      expect(activeComposeToken(at('me@example')), isNull);
      expect(activeComposeToken(at('hi @')), isNull);
      expect(activeComposeToken(at('@rahul done', 4)), isNull, reason: 'cursor inside a longer word');
      expect(activeComposeToken(at('see @rahul.')), isNull, reason: 'trailing sentence punctuation');
    });

    test('works in the middle of text when the cursor ends the token', () {
      final token = activeComposeToken(at('hi @ra and more', 6));
      expect(token?.query, 'ra');
    });
  });

  group('applyComposeCompletion', () {
    test('replaces the token and adds one space', () {
      final value = at('hello @rah');
      final next = applyComposeCompletion(value, activeComposeToken(value)!, '@rahul');
      expect(next.text, 'hello @rahul ');
      expect(next.selection.baseOffset, next.text.length);
    });

    test('does not double an existing space mid-sentence', () {
      final value = at('hi @ra and more', 6);
      final next = applyComposeCompletion(value, activeComposeToken(value)!, '@rahul');
      expect(next.text, 'hi @rahul and more');
      expect(next.selection.baseOffset, 'hi @rahul '.length);
    });
  });

  group('filterInbox', () {
    Conversation conversation(String id, {String? title, String? handle, String? last}) =>
        Conversation.fromJson({
          'id': id,
          'type': title == null ? 'DIRECT' : 'GROUP',
          'title': ?title,
          'participants': [
            {'userId': 'u-me', 'handle': 'ankit', 'displayName': 'Ankit'},
            if (handle != null) {'userId': 'u-$handle', 'handle': handle, 'displayName': handle.toUpperCase()},
          ],
          if (last != null)
            'lastMessage': {'id': 'm-$id', 'body': last, 'senderId': 'u-x', 'sentAt': '2026-01-01T00:00:00Z'},
        });

    final inbox = [
      conversation('1', handle: 'priya', last: 'See you at the station'),
      conversation('2', title: 'Book club', last: 'Next month: Premchand'),
      conversation('3', handle: 'rahul'),
    ];

    test('matches a participant handle, with or without @, case-insensitively', () {
      expect(filterInbox(inbox, '@PRI', viewerId: 'u-me').map((c) => c.id), ['1']);
      expect(filterInbox(inbox, 'rahul', viewerId: 'u-me').map((c) => c.id), ['3']);
    });

    test('matches a group title and the last message', () {
      expect(filterInbox(inbox, 'book', viewerId: 'u-me').map((c) => c.id), ['2']);
      expect(filterInbox(inbox, 'station', viewerId: 'u-me').map((c) => c.id), ['1']);
    });

    test('does not match on the viewer themself, and an empty query is everything', () {
      expect(filterInbox(inbox, 'ankit', viewerId: 'u-me'), isEmpty);
      expect(filterInbox(inbox, '  ', viewerId: 'u-me'), hasLength(3));
    });
  });
}
