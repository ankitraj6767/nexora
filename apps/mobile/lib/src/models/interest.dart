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

  factory InterestTopic.fromJson(Map<String, dynamic> json) => InterestTopic(
        id: json['id'] as String? ?? '',
        key: json['key'] as String? ?? '',
        category: json['category'] as String? ?? '',
        sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
        hashtags: (json['hashtags'] as List<dynamic>? ?? const []).whereType<String>().toList(growable: false),
      );
}

/// The caller's own interests — `GET/PUT /api/v1/users/me/interests`. Visible to nobody else.
class MyInterests {
  const MyInterests({required this.keys, required this.maxInterests});

  final Set<String> keys;

  /// The server's cap, so a picker can disable itself instead of being refused.
  final int maxInterests;

  factory MyInterests.fromJson(Map<String, dynamic> json) => MyInterests(
        keys: (json['interests'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map((row) => row['key'] as String? ?? '')
            .where((key) => key.isNotEmpty)
            .toSet(),
        maxInterests: (json['maxInterests'] as num?)?.toInt() ?? 30,
      );
}
