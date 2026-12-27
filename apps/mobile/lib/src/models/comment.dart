import 'media.dart';

/// One comment — the API's `CommentView`, including its nested replies.
///
/// The server returns replies inline to a bounded depth rather than requiring a call per level, so this
/// is a tree and not a flat list. [depth] is the server's own value; the client renders indentation from
/// it rather than from its own recursion count, because the two disagree as soon as a thread is loaded
/// from a reply rather than from the root.
///
/// [pendingReview] is the field that matters most and is easiest to skip. A comment held for review is
/// **created and labelled**, not dropped — its author must see it, and must see that it is not yet
/// public, or they will write it again. Rendering it identically to a published comment is a quiet lie
/// in the other direction.
class Comment {
  Comment({
    required this.id,
    required this.postId,
    required this.authorId,
    required this.authorHandle,
    required this.authorDisplayName,
    required this.body,
    required this.createdAt,
    this.editedAt,
    this.parentCommentId,
    required this.depth,
    required this.reactionCount,
    this.viewerReaction,
    required this.replyCount,
    required this.replies,
    required this.isOwn,
    required this.canReply,
    required this.canModerate,
    required this.pendingReview,
    required this.pinned,
    required this.state,
    this.collapsed = false,
    this.bodyWithheld = false,
    this.gif,
    this.gifUnavailable = false,
    this.timestampsConfirmed = false,
  });

  final String id;
  final String postId;
  final String authorId;
  final String authorHandle;
  final String authorDisplayName;
  final String body;
  final DateTime createdAt;
  final DateTime? editedAt;
  final String? parentCommentId;
  final int depth;
  int reactionCount;
  String? viewerReaction;
  final int replyCount;
  final List<Comment> replies;
  final bool isOwn;

  /// Whether this viewer may reply *to this comment*. False at maximum depth, and false when the post's
  /// reply settings exclude them — a distinction the client does not need to make, because the server
  /// has already made it.
  final bool canReply;

  /// Whether this viewer may hide or remove it: the post's author, or a community moderator.
  final bool canModerate;
  final bool pendingReview;
  final bool pinned;

  /// `PUBLISHED` | `HELD` | `HIDDEN` | `DELETED`. Every row of the post author's approval queue is `HELD`,
  /// whatever held it — the author's controls, a restricted commenter, or interaction limits; the reason is not
  /// sent, and to the commenter a restricted or limited hold reads as `PUBLISHED`.
  final String state;

  /// True when the body matches one of the viewer's muted keywords. Never true for the viewer's own comment.
  final bool collapsed;

  /// True when [collapsed] and the server withheld the body (the thread was read without `showMuted`). [body]
  /// is then empty, and the tile must render the collapsed row rather than an empty comment.
  final bool bodyWithheld;

  /// Present only if the current projection includes a validated, playable
  /// sanitized GIF. Never preserve an unauthorized or malformed asset ID/URL.
  final CommentGif? gif;
  final bool gifUnavailable;
  final bool timestampsConfirmed;

  String get authorTitle =>
      authorDisplayName.isNotEmpty ? authorDisplayName : '@$authorHandle';

  bool get isHidden => state == 'HIDDEN';

  factory Comment.fromJson(
    Map<String, dynamic> json, {
    bool showMuted = false,
  }) {
    final collapsed = json['collapsed'] == true;
    final created = _date(json['createdAt']), edited = _date(json['editedAt']);
    final timestampsConfirmed =
        created != null &&
        (json['editedAt'] == null ||
            (edited != null && !edited.isBefore(created)));
    final bodyWithheld = collapsed && json['body'] == null;
    final state = json['state'];
    final mayReadGif =
        !bodyWithheld &&
        (!collapsed || showMuted) &&
        json['body'] is String &&
        (state == 'PUBLISHED' ||
            (state == 'HELD' &&
                (json['isOwn'] == true || json['canModerate'] == true)));
    final flag = json['gifUnavailable'];
    final rawGif = json['gif'];
    final gif = mayReadGif && (flag == null || flag == false)
        ? CommentGif.fromJson(rawGif)
        : null;
    return Comment(
      id: json['id'] as String,
      postId: json['postId'] as String? ?? '',
      authorId: json['authorId'] as String? ?? '',
      authorHandle: json['authorHandle'] as String? ?? '',
      authorDisplayName: json['authorDisplayName'] as String? ?? '',
      body: json['body'] as String? ?? '',
      createdAt: created ?? DateTime.now(),
      editedAt: edited,
      timestampsConfirmed: timestampsConfirmed,
      parentCommentId: json['parentCommentId'] as String?,
      depth: (json['depth'] as num?)?.toInt() ?? 0,
      reactionCount: (json['reactionCount'] as num?)?.toInt() ?? 0,
      viewerReaction: json['viewerReaction'] as String?,
      replyCount: (json['replyCount'] as num?)?.toInt() ?? 0,
      replies: (json['replies'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map((row) => Comment.fromJson(row, showMuted: showMuted))
          .toList(),
      isOwn: json['isOwn'] as bool? ?? false,
      canReply: json['canReply'] as bool? ?? false,
      canModerate: json['canModerate'] as bool? ?? false,
      pendingReview: json['pendingReview'] as bool? ?? false,
      pinned: json['pinned'] as bool? ?? false,
      state: json['state'] as String? ?? 'PUBLISHED',
      collapsed: json['collapsed'] as bool? ?? false,
      bodyWithheld: bodyWithheld,
      gif: gif,
      gifUnavailable:
          mayReadGif &&
          (gif == null && (rawGif != null || (flag != null && flag != false))),
    );
  }

  /// Apply only an already-verified own edit receipt. The edit route does
  /// not return a complete nested thread. Preserve known replies only when
  /// the moderation state stayed unchanged; the subsequent thread read is
  /// authoritative.
  Comment withVerifiedEdit(Comment edited) => Comment(
    id: edited.id,
    postId: edited.postId,
    authorId: edited.authorId,
    authorHandle: edited.authorHandle,
    authorDisplayName: edited.authorDisplayName,
    body: edited.body,
    createdAt: edited.createdAt,
    editedAt: edited.editedAt,
    timestampsConfirmed: edited.timestampsConfirmed,
    parentCommentId: edited.parentCommentId,
    depth: edited.depth,
    reactionCount: edited.reactionCount,
    viewerReaction: edited.viewerReaction,
    replyCount: edited.replyCount,
    replies: state == edited.state ? replies : const [],
    isOwn: edited.isOwn,
    canReply: edited.canReply,
    canModerate: edited.canModerate,
    pendingReview: edited.pendingReview,
    pinned: edited.pinned,
    state: edited.state,
    collapsed: edited.collapsed,
    bodyWithheld: edited.bodyWithheld,
    gif: edited.gif,
    gifUnavailable: edited.gifUnavailable,
  );

  /// This comment or one of its replies, by id.
  Comment? find(String commentId) {
    if (id == commentId) return this;
    for (final reply in replies) {
      final found = reply.find(commentId);
      if (found != null) return found;
    }
    return null;
  }
}

/// The narrow authorized GIF rendition contract. A legacy flattened static
/// image is not an animated GIF, and unspecified expiry is not permission to
/// keep a signed URL indefinitely.
class CommentGif {
  const CommentGif._({
    required this.id,
    required this.original,
    this.thumbnail,
    this.altText,
    this.aspectRatio = 1,
  });

  final String id;
  final Rendition original;
  final Rendition? thumbnail;
  final String? altText;
  final double aspectRatio;

  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  static CommentGif? fromJson(Object? raw, {DateTime? now}) {
    if (raw is! Map<String, dynamic> ||
        raw['kind'] != 'GIF' ||
        raw['status'] != 'READY' ||
        raw['contentType'] != 'image/gif' ||
        raw['id'] is! String ||
        !_uuid.hasMatch(raw['id'] as String) ||
        raw['renditions'] is! List) {
      return null;
    }
    final at = now ?? DateTime.now();
    Rendition? original, thumbnail;
    var seenOriginal = false, seenThumbnail = false;
    for (final entry in raw['renditions'] as List) {
      if (entry is! Map<String, dynamic>) continue;
      if (entry['variant'] == 'ORIGINAL') {
        if (seenOriginal) return null;
        seenOriginal = true;
        original = _rendition(entry, const {'image/gif'}, at);
      } else if (entry['variant'] == 'THUMB') {
        if (seenThumbnail) return null;
        seenThumbnail = true;
        thumbnail = _rendition(entry, const {'image/png', 'image/jpeg'}, at);
      }
    }
    if (original == null) return null;
    final width = raw['width'], height = raw['height'];
    final ratio = width is int && width > 0 && height is int && height > 0
        ? width / height
        : 1.0;
    return CommentGif._(
      id: raw['id'] as String,
      original: original,
      thumbnail: thumbnail,
      altText: raw['altText'] is String ? raw['altText'] as String : null,
      aspectRatio: ratio.clamp(0.5, 2.0).toDouble(),
    );
  }

  static Rendition? _rendition(
    Map<String, dynamic> raw,
    Set<String> allowed,
    DateTime now,
  ) {
    final url = raw['url'];
    final expiry = raw['expiresAt'];
    if (url is! String ||
        raw['contentType'] is! String ||
        !allowed.contains(raw['contentType']) ||
        expiry is! String ||
        !expiry.endsWith('Z') ||
        RegExp(r'\s').hasMatch(url)) {
      return null;
    }
    final uri = Uri.tryParse(url);
    final expiresAt = DateTime.tryParse(expiry);
    if (uri == null ||
        !{'http', 'https'}.contains(uri.scheme) ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.hasFragment ||
        expiresAt == null ||
        !expiresAt.isAfter(now)) {
      return null;
    }
    return Rendition(
      variant: raw['variant'] as String,
      url: url,
      expiresAt: expiresAt,
      contentType: raw['contentType'] as String,
    );
  }

  Rendition? renditionAt(DateTime now, {required bool animate}) {
    final rendition = animate ? original : thumbnail;
    return rendition?.expiresAt?.isAfter(now) == true ? rendition : null;
  }
}

/// How a comment thread is ordered. The server accepts these as the `sort` parameter.
enum CommentSort {
  relevant('RELEVANT', 'Most relevant'),
  newest('NEWEST', 'Newest'),
  oldest('OLDEST', 'Oldest'),
  mostLiked('MOST_LIKED', 'Most liked');

  const CommentSort(this.wire, this.label);

  final String wire;
  final String label;
}

/// One reaction type, from `GET /meta/reaction-types`.
///
/// Fetched rather than hardcoded because the set is configurable server-side (brief §16). A client that
/// hardcodes six buttons breaks the moment a seventh is added — and worse, silently fails to render an
/// existing reaction it does not recognise, so a post shows a count of 5 with 4 visible reactions.
class ReactionType {
  const ReactionType({
    required this.key,
    required this.iconKey,
    required this.sortOrder,
  });

  final String key;
  final String iconKey;
  final int sortOrder;

  factory ReactionType.fromJson(Map<String, dynamic> json) => ReactionType(
    key: json['key'] as String,
    iconKey: json['iconKey'] as String? ?? json['key'] as String,
    sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
  );
}

/// One row of the paged "who reacted" list, `GET /reactions/{type}/{id}/actors/page`.
///
/// Ids only by design: the person is hydrated through `GET /users/summaries`, which withholds anybody the
/// viewer may not see.
class ReactionActor {
  const ReactionActor({
    required this.userId,
    required this.reactionType,
    this.reactedAt,
  });

  final String userId;
  final String reactionType;
  final DateTime? reactedAt;

  factory ReactionActor.fromJson(Map<String, dynamic> json) => ReactionActor(
    userId: json['userId'] as String? ?? '',
    reactionType: json['reactionType'] as String? ?? '',
    reactedAt: _date(json['reactedAt']),
  );
}

/// A reaction summary for one target, from `GET /reactions/{type}/{id}`.
class ReactionSummary {
  const ReactionSummary({
    required this.total,
    required this.byType,
    this.viewerReaction,
  });

  final int total;
  final Map<String, int> byType;
  final String? viewerReaction;

  factory ReactionSummary.fromJson(Map<String, dynamic> json) {
    final counts = <String, int>{};
    // `breakdown` is the contract's name (ReactionStateResponse); the other two are accepted so an older
    // server, or a test fixture written against one, still parses.
    final raw = json['breakdown'] ?? json['counts'] ?? json['byType'];
    if (raw is Map<String, dynamic>) {
      raw.forEach((key, value) {
        final count = (value as num?)?.toInt();
        if (count != null) counts[key] = count;
      });
    } else if (raw is List<dynamic>) {
      for (final entry in raw.whereType<Map<String, dynamic>>()) {
        final key =
            entry['reactionType'] as String? ?? entry['type'] as String?;
        final count = (entry['count'] as num?)?.toInt();
        if (key != null && count != null) counts[key] = count;
      }
    }
    return ReactionSummary(
      total:
          (json['total'] as num?)?.toInt() ??
          counts.values.fold<int>(0, (sum, value) => sum + value),
      byType: counts,
      viewerReaction:
          json['ownReaction'] as String? ?? json['viewerReaction'] as String?,
    );
  }
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
