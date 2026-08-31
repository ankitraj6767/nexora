/// One page of a cursor-paginated list — the shape most list endpoints return:
/// `{ items, nextCursor, totalCount, empty }`.
///
/// Generic because eleven endpoints share it exactly and writing eleven identical envelopes is how the
/// pagination rule ends up implemented eleven slightly different ways.
///
/// **`nextCursor == null` is the only end-of-list signal.** A short page is not the end: the privacy
/// gate drops candidates during hydration, so a page can be shorter than the requested limit and still
/// have more behind it. Treating a short page as the end is the bug this type exists to prevent, and it
/// is invisible in testing because it only bites once somebody has enough blocked or private content
/// for a page to be trimmed.
class CursorPage<T> {
  const CursorPage({
    required this.items,
    this.nextCursor,
    this.totalCount,
  });

  final List<T> items;
  final String? nextCursor;

  /// Present on some endpoints, absent on others. Never used to decide whether to load more — that is
  /// [hasMore]'s job — because a total computed under one viewer's gate does not describe another's.
  final int? totalCount;

  bool get hasMore => nextCursor != null && nextCursor!.isNotEmpty;

  bool get isEmpty => items.isEmpty;

  static CursorPage<T> fromJson<T>(
    Map<String, dynamic> json,
    T Function(Map<String, dynamic>) item,
  ) {
    final cursor = json['nextCursor'];
    return CursorPage<T>(
      items: (json['items'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(item)
          .toList(growable: false),
      nextCursor: cursor is String && cursor.isNotEmpty ? cursor : null,
      totalCount: (json['totalCount'] as num?)?.toInt(),
    );
  }

  /// For the endpoints that return a bare JSON array rather than an envelope.
  ///
  /// Such a list has no cursor, so [hasMore] is false and the caller paginates by passing the last
  /// item's own timestamp as `before` — which is what `GET /conversations`, `GET /notifications` and
  /// `GET /comments` do.
  static CursorPage<T> fromArray<T>(
    Object? json,
    T Function(Map<String, dynamic>) item,
  ) {
    return CursorPage<T>(
      items: (json as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(item)
          .toList(growable: false),
    );
  }

  CursorPage<T> merge(CursorPage<T> next) => CursorPage<T>(
        items: [...items, ...next.items],
        nextCursor: next.nextCursor,
        totalCount: next.totalCount ?? totalCount,
      );
}
