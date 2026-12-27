final _interestId = RegExp(
  r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
);
final _interestKey = RegExp(r'^[a-z0-9][a-z0-9_-]{0,63}$');
final _utc = RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$');
bool _validInterestKey(Object? value) =>
    value is String && _interestKey.firstMatch(value)?.end == value.length;
bool _validInterestId(Object? value) =>
    value is String && _interestId.firstMatch(value)?.end == value.length;
bool _instant(Object? raw) {
  if (raw is! String || _utc.firstMatch(raw)?.end != raw.length) return false;
  final value = DateTime.tryParse(raw);
  return value != null &&
      value.isUtc &&
      value.toIso8601String().substring(0, 19) == raw.substring(0, 19);
}

/// One topic an account may choose — `GET /api/v1/interests`.
///
/// The vocabulary carries no display names: the client localises by [key] (see `interestLabel`). [hashtags]
/// is what choosing it adds to the feed's interest signal, which is worth showing because it is the honest
/// answer to "what does picking this do?".
class InterestTopic {
  const InterestTopic({
    required this.id,
    required this.key,
    required this.category,
    required this.sortOrder,
    required this.hashtags,
  });

  final String id;
  final String key;
  final String category;
  final int sortOrder;
  final List<String> hashtags;

  static List<InterestTopic> exactList(Object? raw) {
    if (raw is! List) {
      throw const FormatException('Unconfirmed interest vocabulary');
    }
    final result = <InterestTopic>[], ids = <String>{}, keys = <String>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          !_validInterestId(row['id']) ||
          !_validInterestKey(row['key']) ||
          !_validInterestKey(row['category']) ||
          row['sortOrder'] is! int ||
          (row['sortOrder'] as int) < 0 ||
          row['hashtags'] is! List<dynamic> ||
          !ids.add(row['id'] as String) ||
          !keys.add(row['key'] as String)) {
        throw const FormatException('Invalid interest vocabulary');
      }
      final tags = row['hashtags'] as List<dynamic>;
      String? last;
      for (final tag in tags) {
        if (tag is! String ||
            tag.isEmpty ||
            tag.length > 128 ||
            tag.contains(RegExp(r'[\s\x00-\x1f\x7f#]')) ||
            (last != null && last.compareTo(tag) >= 0)) {
          throw const FormatException('Invalid interest hashtags');
        }
        last = tag;
      }
      final topic = InterestTopic.fromJson(row);
      if (result.isNotEmpty) {
        final prior = result.last;
        if (prior.sortOrder > topic.sortOrder ||
            (prior.sortOrder == topic.sortOrder &&
                prior.key.compareTo(topic.key) >= 0)) {
          throw const FormatException('Invalid interest vocabulary order');
        }
      }
      result.add(topic);
    }
    return List.unmodifiable(result);
  }

  factory InterestTopic.fromJson(Map<String, dynamic> json) => InterestTopic(
    id: json['id'] as String? ?? '',
    key: json['key'] as String? ?? '',
    category: json['category'] as String? ?? '',
    sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
    hashtags: (json['hashtags'] as List<dynamic>? ?? const [])
        .whereType<String>()
        .toList(growable: false),
  );
}

/// The caller's own interests — `GET/PUT /api/v1/users/me/interests`. Visible to nobody else.
class MyInterests {
  const MyInterests({required this.keys, required this.maxInterests});

  final Set<String> keys;

  /// The server's cap, so a picker can disable itself instead of being refused.
  final int maxInterests;

  static MyInterests exact(Object? raw, List<InterestTopic> vocabulary) {
    if (raw is! Map<String, dynamic> ||
        raw['interests'] is! List<dynamic> ||
        raw['maxInterests'] is! int ||
        (raw['maxInterests'] as int) < 1 ||
        (raw['maxInterests'] as int) > 60) {
      throw const FormatException('Unconfirmed own interests');
    }
    final byKey = {
      for (final (index, topic) in vocabulary.indexed)
        topic.key: (index, topic),
    };
    final keys = <String>{};
    var last = -1;
    for (final row in raw['interests'] as List<dynamic>) {
      if (row is! Map<String, dynamic> ||
          !_validInterestKey(row['key']) ||
          !_validInterestId(row['topicId']) ||
          !_instant(row['chosenAt'])) {
        throw const FormatException('Invalid own interest');
      }
      final key = row['key'] as String, match = byKey[key];
      if (match == null ||
          match.$1 <= last ||
          match.$2.id != row['topicId'] ||
          match.$2.category != row['category'] ||
          !keys.add(key)) {
        // An old/unknown key is not silently dropped before whole replacement.
        throw const FormatException('Interest choices and vocabulary disagree');
      }
      last = match.$1;
    }
    return MyInterests(
      keys: Set.unmodifiable(keys),
      maxInterests: raw['maxInterests'] as int,
    );
  }

  factory MyInterests.fromJson(Map<String, dynamic> json) => MyInterests(
    keys: (json['interests'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map((row) => row['key'] as String? ?? '')
        .where((key) => key.isNotEmpty)
        .toSet(),
    maxInterests: (json['maxInterests'] as num?)?.toInt() ?? 30,
  );
}
