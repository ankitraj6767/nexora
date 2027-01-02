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

/// HOME uses two deliberately separate continuation transports. Legacy clients
/// still receive timestamps; a ranked snapshot token is never parsed as one.
sealed class HomeFeedCursor {
  const HomeFeedCursor();
}

final class LegacyHomeCursor extends HomeFeedCursor {
  const LegacyHomeCursor(this.before);
  final DateTime before;
}

final class RankedHomeCursor extends HomeFeedCursor {
  const RankedHomeCursor(this.token);
  final String token;
}

enum RankedHomeContinuation { more, exhausted, retainedLimit }

class HomeFeedWindow {
  const HomeFeedWindow({
    required this.page,
    required this.cursor,
    this.rankedContinuation,
  });

  final FeedPage page;
  final HomeFeedCursor? cursor;
  final RankedHomeContinuation? rankedContinuation;

  factory HomeFeedWindow.legacy(FeedPage page) => HomeFeedWindow(
    page: page,
    cursor: page.nextCursor == null ? null : LegacyHomeCursor(page.nextCursor!),
  );

  factory HomeFeedWindow.ranked(
    Map<String, dynamic> raw, {
    required int limit,
  }) {
    final value = raw['continuation'];
    final state = switch (value) {
      'MORE' => RankedHomeContinuation.more,
      'EXHAUSTED' => RankedHomeContinuation.exhausted,
      'RETAINED_LIMIT' => RankedHomeContinuation.retainedLimit,
      _ => throw const FormatException('Unconfirmed ranked Home continuation'),
    };
    final token = raw['nextCursor'];
    if (!raw.containsKey('nextCursor') ||
        (state == RankedHomeContinuation.more
            ? token is! String || token.trim().isEmpty
            : token != null)) {
      throw const FormatException('Invalid ranked Home continuation');
    }
    final page = FeedPage.fromJson({
      ...raw,
      'nextCursor': null,
    }, expectedKind: 'HOME');
    final ids = page.items.map((post) => post.id).toSet();
    if (!page.metadataConfirmed ||
        page.items.length > limit ||
        ids.length != page.items.length) {
      throw const FormatException('Unconfirmed ranked Home page');
    }
    return HomeFeedWindow(
      page: page,
      cursor: token == null ? null : RankedHomeCursor(token as String),
      rankedContinuation: state,
    );
  }
}

// The additive chronological relationship and community feeds use a separate signed,
// opaque continuation. A token carries its exact tab kind and never
// participates in a legacy timestamp or ranked Home chain.
enum ChronologicalFeedKind { following, friends, communities }

final class ChronologicalFeedCursor {
  const ChronologicalFeedCursor(this.kind, this.token);
  final ChronologicalFeedKind kind;
  final String token;
}

class ChronologicalFeedWindow {
  const ChronologicalFeedWindow({required this.page, required this.cursor});

  final FeedPage page;
  final ChronologicalFeedCursor? cursor;

  factory ChronologicalFeedWindow.exact(
    Map<String, dynamic> raw, {
    required ChronologicalFeedKind kind,
    required int limit,
  }) {
    final token = raw['nextCursor'];
    if (!raw.containsKey('nextCursor') ||
        (token != null && (token is! String || token.trim().isEmpty))) {
      throw const FormatException('Invalid chronological feed continuation');
    }
    final page = FeedPage.fromJson({
      ...raw,
      'nextCursor': null,
    }, expectedKind: kind.name.toUpperCase());
    final ids = page.items.map((post) => post.id).toSet();
    final uuid = RegExp(
      r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
    );
    if (!page.metadataConfirmed ||
        page.rankingVersion != 0 ||
        (kind == ChronologicalFeedKind.communities &&
            page.followedSharePercent != 0) ||
        page.items.length > limit ||
        ids.length != page.items.length ||
        ids.any((id) => !uuid.hasMatch(id))) {
      throw const FormatException('Unconfirmed chronological feed page');
    }
    return ChronologicalFeedWindow(
      page: page,
      cursor: token == null
          ? null
          : ChronologicalFeedCursor(kind, token as String),
    );
  }
}
