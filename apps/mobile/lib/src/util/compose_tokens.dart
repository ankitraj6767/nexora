import 'package:flutter/widgets.dart';

/// What the person is typing at the cursor, when it is a mention or a hashtag.
enum ComposeTokenKind { mention, hashtag }

/// An `@name` or `#tag` being typed, with where it sits in the text.
class ComposeToken {
  const ComposeToken({required this.kind, required this.query, required this.start, required this.end});

  final ComposeTokenKind kind;

  /// The text after the trigger character — what the suggest endpoint is asked about.
  final String query;

  /// Offsets of the whole token *including* the trigger, so a completion replaces all of it.
  final int start;
  final int end;

  @override
  bool operator ==(Object other) =>
      other is ComposeToken &&
      other.kind == kind &&
      other.query == query &&
      other.start == start &&
      other.end == end;

  @override
  int get hashCode => Object.hash(kind, query, start, end);
}

/// Characters a handle or a hashtag may contain. Handles are `[a-z0-9._]`; hashtags additionally allow any
/// letter, so a Hindi hashtag is completed like an English one.
final _tokenChar = RegExp(r'[\p{L}\p{M}\p{N}_.]', unicode: true);

/// The token under a collapsed cursor, or null.
///
/// Only a token that *starts* a word counts — `me@example.com` is an email, not a mention of `example` —
/// and only while the cursor is at its end, so moving the cursor back into finished text does not reopen
/// suggestions over it. [minQuery] characters are required after the trigger: one letter matches half the
/// directory and spends a rate-limited request on a list nobody reads.
ComposeToken? activeComposeToken(TextEditingValue value, {int minQuery = 1}) {
  final selection = value.selection;
  if (!selection.isValid || !selection.isCollapsed) return null;
  final text = value.text;
  final cursor = selection.baseOffset;
  if (cursor <= 0 || cursor > text.length) return null;

  // The token must end at the cursor: the next character, if any, has to be a boundary.
  if (cursor < text.length && _tokenChar.hasMatch(text[cursor])) return null;

  var index = cursor - 1;
  while (index >= 0 && _tokenChar.hasMatch(text[index])) {
    index--;
  }
  if (index < 0) return null;
  final trigger = text[index];
  final kind = switch (trigger) {
    '@' => ComposeTokenKind.mention,
    '#' => ComposeTokenKind.hashtag,
    _ => null,
  };
  if (kind == null) return null;
  // Start of text or after whitespace/opening punctuation only.
  if (index > 0 && !RegExp(r'[\s(\[{"“]').hasMatch(text[index - 1])) return null;

  var query = text.substring(index + 1, cursor);
  // A trailing dot is sentence punctuation, not part of a handle.
  if (query.endsWith('.')) return null;
  if (kind == ComposeTokenKind.hashtag) query = query.replaceAll('.', '');
  if (query.characters.length < minQuery) return null;
  return ComposeToken(kind: kind, query: query, start: index, end: cursor);
}

/// Replaces [token] with the completed [value] (`@handle` or `#tag`, trigger included) plus one space, and
/// puts the cursor after the space so typing simply continues.
TextEditingValue applyComposeCompletion(TextEditingValue current, ComposeToken token, String value) {
  final text = current.text;
  final after = text.substring(token.end);
  // Reuse an existing space rather than doubling it when completing in the middle of a sentence.
  final needsSpace = after.isEmpty || !after.startsWith(' ');
  final insertion = needsSpace ? '$value ' : value;
  final next = text.replaceRange(token.start, token.end, insertion);
  final cursor = token.start + insertion.length + (needsSpace ? 0 : 1);
  return TextEditingValue(
    text: next,
    selection: TextSelection.collapsed(offset: cursor.clamp(0, next.length)),
  );
}
