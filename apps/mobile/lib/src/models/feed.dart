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
    this.metadataConfirmed = false,
  });

  final String kind;
  final List<Post> items;
  final DateTime? nextCursor;
  final int followedSharePercent;
  final int rankingVersion;
  final bool metadataConfirmed;

  bool get hasMore => nextCursor != null;

  factory FeedPage.fromJson(
    Map<String, dynamic> json, {
    required String expectedKind,
  }) {
    final rawItems = json['items'];
    final rawCursor = json['nextCursor'];
    final kind = json['kind'];
    final followed = json['followedSharePercent'];
    final version = json['rankingVersion'];
    if (rawItems is! List || (kind != null && kind != expectedKind)) {
      throw const FormatException('Unconfirmed feed response');
    }
    final items = <Post>[];
    for (final row in rawItems) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty) {
        throw const FormatException('Invalid feed row');
      }
      items.add(Post.fromJson(row));
    }
    DateTime? cursor;
    if (rawCursor != null) {
      if (rawCursor is! String ||
          !rawCursor.endsWith('Z') ||
          (cursor = DateTime.tryParse(rawCursor)) == null) {
        throw const FormatException('Invalid feed continuation');
      }
    }
    final confirmed =
        kind == expectedKind &&
        followed is int &&
        followed >= 0 &&
        followed <= 100 &&
        version is int &&
        version >= 0;
    return FeedPage(
      kind: expectedKind,
      items: items,
      nextCursor: cursor,
      followedSharePercent: confirmed ? followed : 0,
      rankingVersion: confirmed ? version : 0,
      metadataConfirmed: confirmed,
    );
  }
}
