import 'post.dart';

/// One page of a feed — the API's `FeedController.FeedResponse`.
///
/// `nextCursor == null` is the only end-of-feed signal. A short page is not the end: the privacy gate
/// drops candidates during hydration, so a page can be shorter than the requested limit and still
/// have more behind it. The cursor is a timestamp passed back as `before`.
class FeedPage {
  const FeedPage({
    required this.kind,
    required this.items,
    this.nextCursor,
    required this.followedSharePercent,
    required this.rankingVersion,
  });

  final String kind;
  final List<Post> items;
  final DateTime? nextCursor;
  final int followedSharePercent;
  final int rankingVersion;

  bool get hasMore => nextCursor != null;

  factory FeedPage.fromJson(Map<String, dynamic> json) {
    final rawItems = (json['items'] as List<dynamic>? ?? const []);
    return FeedPage(
      kind: json['kind'] as String? ?? 'HOME',
      items: rawItems
          .whereType<Map<String, dynamic>>()
          .map(Post.fromJson)
          .toList(growable: false),
      nextCursor: json['nextCursor'] is String && (json['nextCursor'] as String).isNotEmpty
          ? DateTime.tryParse(json['nextCursor'] as String)
          : null,
      followedSharePercent: (json['followedSharePercent'] as num?)?.toInt() ?? 0,
      rankingVersion: (json['rankingVersion'] as num?)?.toInt() ?? 0,
    );
  }
}
