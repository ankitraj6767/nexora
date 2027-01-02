import 'package:flutter/foundation.dart';

/// Account-wide comment controls (not the separate privacy catalogue).
class CommentControls {
  CommentControls({
    required this.whoCanComment,
    required this.holdForReviewFrom,
    required Iterable<String> blockedKeywords,
  }) : blockedKeywords = List.unmodifiable(blockedKeywords);

  static const levels = [
    'EVERYONE',
    'FOLLOWERS',
    'FRIENDS',
    'FRIENDS_OF_FRIENDS',
    'CLOSE_FRIENDS',
    'NO_ONE',
  ];
  static const maxKeywords = 100;
  final String whoCanComment, holdForReviewFrom;
  final List<String> blockedKeywords;

  /// Java Character.isWhitespace (String.strip), not JavaScript/Dart trim.
  /// In particular NBSP, figure space, narrow NBSP and BOM are not stripped.
  static final _stripPattern = RegExp(
    r'^[\u0009-\u000D\u001C-\u0020\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]+|[\u0009-\u000D\u001C-\u0020\u1680\u2000-\u2006\u2008-\u200A\u2028\u2029\u205F\u3000]+$',
  );
  static String strip(String value) => value.replaceAll(_stripPattern, '');
  static final _ascii = RegExp(r'^[\x00-\x7F]*$');
  static String _comparable(String word) =>
      _ascii.hasMatch(word) ? word.toLowerCase() : word;

  /// Stable rows, with no splitting on embedded whitespace. Deduplicate only
  /// when known identical under the server's normalization. The conservative
  /// preflight bound prevents silent server truncation even for unfamiliar
  /// Unicode case mappings.
  static List<String> requestedKeywords(Iterable<String> words) => [
    ...{
      for (final word in words.map(strip))
        if (word.isNotEmpty) _comparable(word),
    },
  ];

  static bool validPatch(Map<String, Object> changes) =>
      changes.isNotEmpty &&
      changes.entries.every((entry) {
        final value = entry.value;
        return switch (entry.key) {
          'whoCanComment' || 'holdForReviewFrom' => levels.contains(value),
          'blockedKeywords' =>
            value is List<String> &&
                value.length <= maxKeywords &&
                value.every((word) => word.isNotEmpty && strip(word) == word) &&
                value.toSet().length == value.length,
          _ => false,
        };
      });

  static CommentControls? checked(Object? value) {
    if (value is! Map<String, dynamic>) return null;
    final who = value['whoCanComment'];
    final hold = value['holdForReviewFrom'];
    final words = value['blockedKeywords'];
    if (who is! String ||
        !levels.contains(who) ||
        hold is! String ||
        !levels.contains(hold) ||
        words is! List ||
        words.length > maxKeywords ||
        !words.every(
          (word) =>
              word is String &&
              word.isNotEmpty &&
              strip(word) == word &&
              word.toLowerCase() == word,
        ) ||
        words.toSet().length != words.length) {
      return null;
    }
    return CommentControls(
      whoCanComment: who,
      holdForReviewFrom: hold,
      blockedKeywords: words.cast<String>(),
    );
  }

  Map<String, Object> get fields => {
    'whoCanComment': whoCanComment,
    'holdForReviewFrom': holdForReviewFrom,
    'blockedKeywords': blockedKeywords,
  };

  bool matches(Map<String, Object> selected) => selected.entries.every((entry) {
    final actual = fields[entry.key];
    final desired = entry.value;
    return actual is List<String> && desired is List<String>
        ? listEquals(actual, desired)
        : actual == desired;
  });

  Map<String, Object> changesFrom(CommentControls baseline) => {
    for (final entry in fields.entries)
      if (!baseline.matches({entry.key: entry.value})) entry.key: entry.value,
  };
}
