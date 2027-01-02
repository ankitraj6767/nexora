import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/comment.dart';
import '../models/comment_controls.dart';
import '../models/app_config.dart';
import '../models/cursor_page.dart';

/// Comments and replies.
///
/// The list endpoint returns a **tree**: replies arrive nested to a bounded depth rather than needing a
/// call per level. Pagination is on the top-level comments only, keyed by `after` — note that this is
/// the one list in the app that pages *forwards* rather than backwards, because a comment thread reads
/// oldest-relevant-first while a feed reads newest-first.
class CommentService {
  CommentService(this._api);

  final NexoraApiClient _api;

  Future<List<Comment>> forPost(
    String postId, {
    String? after,
    int limit = 20,
    CommentSort sort = CommentSort.relevant,
    bool showMuted = false,
  }) async {
    final json = await _api.get(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/comments',
      query: {
        'limit': limit,
        'after': after,
        'sort': sort.wire,
        // Only sent when asked for: the server withholds the body of a comment collapsed by the viewer's
        // muted words unless it is, so a plain read never carries the words somebody chose not to see.
        if (showMuted) 'showMuted': true,
      },
    );
    return _decode(json, showMuted: showMuted);
  }

  /// One page of a thread in [sort] order, paged by the server's opaque cursor.
  ///
  /// The body stays a bare array (clients in the field parse it as one), so the next page's cursor travels in
  /// the `X-Next-Cursor` response header, and is sent back as `cursor`. An absent header is the end of the
  /// thread; a short page is not, because withheld comments are dropped rather than replaced. Never combined with
  /// `after`, which the server refuses alongside `sort`.
  Future<CursorPage<Comment>> threadPage(
    String postId, {
    CommentSort sort = CommentSort.relevant,
    String? cursor,
    int limit = 20,
    bool showMuted = false,
    bool fresh = false,
  }) async {
    String? next;
    var complete = false;
    final path = Uri(
      pathSegments: ['', 'api', 'v1', 'posts', postId, 'comments'],
      queryParameters: {
        'limit': '$limit',
        'sort': sort.wire,
        'cursor': ?cursor,
        if (showMuted) 'showMuted': 'true',
      },
    ).toString();
    final raw = await _api.readExactSession(
      path,
      fresh: fresh,
      onHeaders: (headers) {
        // HTTP header names are case-insensitive. Reject ambiguous duplicate
        // spellings rather than losing a legitimate continuation or guessing one.
        final normalized = <String, String>{};
        var duplicate = false;
        for (final entry in headers.entries) {
          final name = entry.key.toLowerCase();
          if (normalized.containsKey(name)) duplicate = true;
          normalized[name] = entry.value;
        }
        complete =
            !duplicate &&
            (fresh
                ? _freshWholeJson(normalized)
                : _wholeModerationJson(normalized));
        next = normalized['x-next-cursor'];
      },
    );
    if (!complete ||
        raw is! List ||
        raw.length > limit ||
        (next != null &&
            (next!.isEmpty || next!.contains(',') || next == cursor))) {
      throw _threadPageUnconfirmed();
    }
    final seen = <String>{};
    bool valid(Object? row, [int depth = 0]) {
      if (depth > 32 ||
          row is! Map<String, dynamic> ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty ||
          !seen.add(row['id'] as String) ||
          row['postId'] != postId ||
          row['replies'] is! List) {
        return false;
      }
      for (final reply in row['replies'] as List) {
        if (!valid(reply, depth + 1)) return false;
      }
      return true;
    }

    if (!raw.every(valid)) throw _threadPageUnconfirmed();
    try {
      return CursorPage(
        items: raw
            .cast<Map<String, dynamic>>()
            .map((row) => Comment.fromJson(row, showMuted: showMuted))
            .toList(growable: false),
        nextCursor: next,
      );
    } catch (_) {
      throw _threadPageUnconfirmed();
    }
  }

  static ApiException _threadPageUnconfirmed() => ApiException(
    status: 409,
    code: 'COMMENT_PAGE_UNCONFIRMED',
    message: 'Could not confirm this page of comments. Try reading it again.',
  );

  /// Comments held for review on the caller's own post.
  ///
  /// Separate from the main thread because a held comment is invisible to everybody else, so showing it
  /// inline would misrepresent what readers see. The author still needs to be able to approve it.
  Future<List<Comment>> heldFor(String postId, {int limit = 30}) async {
    final json = await _api.get(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/comments/held',
      query: {'limit': limit},
    );
    return _decode(json);
  }

  /// Generic create for older callers. The generic idempotency response cache is
  /// not a durable atomic create-once guarantee, so unknown outcomes must not replay.
  Future<Comment> create(
    String postId, {
    required String body,
    String? parentCommentId,
    String? idempotencyKey,
  }) async {
    final json = await _api.post(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/comments',
      idempotencyKey: idempotencyKey,
      body: {'body': body, 'parentCommentId': ?parentCommentId},
    );
    return Comment.fromJson(json as Map<String, dynamic>);
  }

  /// New GIF writes are default-off. A cached startup flag, an unknown
  /// response or a previous session cannot authorize an upload or a create.
  Future<AppConfig?> currentGifConfig() async {
    if (!_api.hasSession) return null;
    final epoch = _api.credentialEpoch;
    try {
      var complete = false;
      final raw = await _api.readExactSession(
        '/api/v1/meta/config',
        fresh: true,
        onHeaders: (headers) => complete = _freshWholeJson(headers),
      );
      if (!complete ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          raw is! Map<String, dynamic> ||
          raw['capabilities'] is! Map<String, dynamic> ||
          (raw['capabilities'] as Map<String, dynamic>)['gifComments'] !=
              true) {
        return null;
      }
      return AppConfig.fromJson(raw);
    } catch (_) {
      return null;
    }
  }

  /// GET media/{id} is the owner's own live asset read, not a public
  /// rendition lookup. The server still atomically checks unclaimed status
  /// during creation; the client cannot infer that from a READY view alone.
  Future<CommentGif?> readOwnReadyGif(String assetId) async {
    if (!_api.hasSession || !_commentId.hasMatch(assetId)) return null;
    final epoch = _api.credentialEpoch;
    try {
      var complete = false;
      final raw = await _api.readExactSession(
        '/api/v1/media/${Uri.encodeComponent(assetId)}',
        fresh: true,
        onHeaders: (headers) => complete = _freshWholeJson(headers),
      );
      if (!complete ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          raw is! Map<String, dynamic> ||
          raw['id'] != assetId) {
        return null;
      }
      return CommentGif.fromJson(raw);
    } catch (_) {
      return null;
    }
  }

  static bool _freshWholeJson(Map<String, String> headers) =>
      _wholeModerationJson(headers) &&
      (headers['age'] == null || headers['age'] == '0') &&
      !headers.containsKey('warning');

  /// A one-attempt, session-bound comment creation receipt. A reply's parent
  /// must match the requested current thread; an unexpected clamp is review-only.
  Future<Comment> createExact(
    String postId, {
    required String body,
    String? parentCommentId,
    required String owner,
    required String idempotencyKey,
    String? gifMediaId,
  }) async {
    if (gifMediaId != null) {
      final epoch = _api.credentialEpoch;
      if (!_api.hasSession ||
          await currentGifConfig() == null ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          await readOwnReadyGif(gifMediaId) == null ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch) {
        // No create was dispatched. Callers can retain the draft, but must
        // not confuse this with a transport/503 response after dispatch.
        throw const CommentGifPreflightUnavailable();
      }
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/comments',
      expectedStatus: 201,
      idempotencyKey: idempotencyKey,
      body: {
        'body': body,
        'parentCommentId': ?parentCommentId,
        'gifMediaId': ?gifMediaId,
      },
      onHeaders: (headers) {
        final type = headers['content-type'];
        complete =
            !headers.containsKey('content-range') &&
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json';
      },
    );
    final expected = body.trim().replaceAll(RegExp(r'\n{3,}'), '\n\n');
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_commentId.hasMatch(raw['id'] as String) ||
        raw['postId'] != postId ||
        raw['authorId'] != owner ||
        raw['isOwn'] != true ||
        raw['body'] != expected ||
        raw['parentCommentId'] != parentCommentId ||
        raw['collapsed'] != false ||
        raw['depth'] is! int ||
        (raw['depth'] as int) < 0 ||
        (parentCommentId == null ? raw['depth'] != 0 : raw['depth'] == 0) ||
        !const ['PUBLISHED', 'HELD'].contains(raw['state']) ||
        raw['pendingReview'] is! bool ||
        raw['pendingReview'] != (raw['state'] == 'HELD') ||
        raw['createdAt'] is! String ||
        DateTime.tryParse(raw['createdAt'] as String) == null) {
      throw _commentUnconfirmed();
    }
    try {
      final parsed = Comment.fromJson(raw);
      if (parsed.gifUnavailable ||
          parsed.gif?.id != gifMediaId ||
          (gifMediaId == null && raw['gif'] != null)) {
        throw _commentUnconfirmed();
      }
      return parsed;
    } catch (_) {
      throw _commentUnconfirmed();
    }
  }

  static final _commentId = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );
  static ApiException _commentUnconfirmed() => ApiException(
    status: 409,
    code: 'COMMENT_CREATE_UNCONFIRMED',
    message:
        'The comment could not be confirmed. Review the thread before trying again.',
  );

  /// The native edit window is server-configured. Never infer an editable
  /// window from fallback constants or a missing/contradictory config.
  Future<CommentEditPolicy?> currentEditPolicy() async {
    final epoch = _api.credentialEpoch;
    if (!_api.hasSession) return null;
    try {
      var complete = false;
      final raw = await _api.readExactSession(
        '/api/v1/meta/config',
        fresh: true,
        onHeaders: (headers) => complete = _freshWholeJson(headers),
      );
      if (!complete ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          raw is! Map<String, dynamic> ||
          raw['commentEditWindowSeconds'] is! int ||
          raw['commentBodyMaxChars'] is! int ||
          (raw['commentEditWindowSeconds'] as int) <= 0 ||
          (raw['commentBodyMaxChars'] as int) <= 0) {
        return null;
      }
      return CommentEditPolicy(
        raw['commentEditWindowSeconds'] as int,
        raw['commentBodyMaxChars'] as int,
      );
    } catch (_) {
      return null;
    }
  }

  /// Compare the current exact selected thread projection before presenting
  /// or sending an edit. The server has no conditional revision field;
  /// this is a fresh observed preflight, not a concurrent lost-update lock.
  static bool sameEditableComment(
    Comment before,
    Comment current,
    String owner,
  ) =>
      before.id == current.id &&
      before.postId == current.postId &&
      before.parentCommentId == current.parentCommentId &&
      before.depth == current.depth &&
      before.authorId == owner &&
      current.authorId == owner &&
      before.isOwn &&
      current.isOwn &&
      before.timestampsConfirmed &&
      current.timestampsConfirmed &&
      before.createdAt == current.createdAt &&
      before.editedAt == current.editedAt &&
      before.body == current.body &&
      before.state == current.state &&
      before.pendingReview == current.pendingReview &&
      !before.bodyWithheld &&
      !current.bodyWithheld &&
      !before.gifUnavailable &&
      !current.gifUnavailable &&
      before.gif?.id == current.gif?.id;

  /// One native PATCH200, body only. A GIF is immutable; never attach,
  /// substitute, remove or infer safety-hidden media on this route.
  Future<Comment> editExact(
    Comment selected, {
    required String body,
    required String owner,
    required bool Function() scopeCurrent,
  }) async {
    final epoch = _api.credentialEpoch;
    final policy = await currentEditPolicy();
    final expected = body.trim().replaceAll(RegExp(r'\n{3,}'), '\n\n');
    if (!_api.hasSession ||
        epoch != _api.credentialEpoch ||
        !scopeCurrent() ||
        !_commentId.hasMatch(selected.id) ||
        !_commentId.hasMatch(selected.postId) ||
        policy == null ||
        !policy.allows(selected, owner, DateTime.now()) ||
        expected.isEmpty ||
        expected.runes.length > policy.maxChars ||
        expected == selected.body) {
      throw const CommentEditPreflightUnavailable();
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/comments/${Uri.encodeComponent(selected.id)}',
      body: {'body': body},
      onHeaders: (h) => complete = _wholeModerationJson(h),
    );
    if (!complete ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        !scopeCurrent() ||
        raw is! Map<String, dynamic> ||
        raw['id'] != selected.id ||
        raw['postId'] != selected.postId ||
        raw['parentCommentId'] != selected.parentCommentId ||
        raw['authorId'] != owner ||
        raw['depth'] != selected.depth ||
        raw['replyCount'] is! int ||
        (raw['replyCount'] as int) < 0 ||
        raw['reactionCount'] is! int ||
        (raw['reactionCount'] as int) < 0 ||
        (raw['viewerReaction'] != null && raw['viewerReaction'] is! String) ||
        raw['canReply'] is! bool ||
        raw['canModerate'] is! bool ||
        raw['pinned'] is! bool ||
        raw['replies'] is! List ||
        raw['isOwn'] != true ||
        raw['body'] != expected ||
        raw['collapsed'] != false ||
        raw['pendingReview'] is! bool ||
        !const ['PUBLISHED', 'HELD'].contains(raw['state']) ||
        raw['pendingReview'] != (raw['state'] == 'HELD')) {
      throw _editUnconfirmed();
    }
    try {
      final edited = Comment.fromJson(raw);
      if (!edited.timestampsConfirmed ||
          edited.createdAt != selected.createdAt ||
          edited.editedAt == null ||
          (selected.editedAt != null &&
              edited.editedAt!.isBefore(selected.editedAt!)) ||
          edited.gifUnavailable ||
          edited.gif?.id != selected.gif?.id ||
          (selected.gif == null && raw['gif'] != null)) {
        throw _editUnconfirmed();
      }
      return edited;
    } catch (_) {
      throw _editUnconfirmed();
    }
  }

  static ApiException _editUnconfirmed() => ApiException(
    status: 409,
    code: 'COMMENT_EDIT_UNCONFIRMED',
    message:
        'The comment edit could not be confirmed. Read the current thread before editing again.',
  );

  Future<void> delete(String commentId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/comments/${Uri.encodeComponent(commentId)}',
      requireEmptyBody: true,
    )) {
      throw _moderationUnconfirmed();
    }
  }

  /// The currently published moderation row can be hidden. A no-content
  /// receipt is not a claim that a held row changed terminal state.
  Future<void> hide(String commentId) async {
    if (!await _api.postExactSessionNoContent(
      '/api/v1/comments/${Uri.encodeComponent(commentId)}/hide',
    )) {
      throw _moderationUnconfirmed();
    }
  }

  /// Held approval is an exact published current post-author projection.
  Future<Comment> approve(Comment selected) async {
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/comments/${Uri.encodeComponent(selected.id)}/approve',
      expectedStatus: 200,
      onHeaders: (headers) => complete = _wholeModerationJson(headers),
    );
    if (!_sameModerationComment(raw, selected, complete) ||
        raw is! Map<String, dynamic> ||
        raw['body'] != selected.body ||
        raw['state'] != 'PUBLISHED' ||
        raw['pendingReview'] != false) {
      throw _moderationUnconfirmed();
    }
    return _parseModeration(raw);
  }

  /// The exact desired pinned state is returned, not an inferred toggle.
  Future<Comment> pin(Comment selected, {required bool pinned}) async {
    var complete = false;
    final raw = await _api.putExactSession(
      '/api/v1/comments/${Uri.encodeComponent(selected.id)}/pin',
      body: {'pinned': pinned},
      onHeaders: (headers) => complete = _wholeModerationJson(headers),
    );
    if (!_sameModerationComment(raw, selected, complete) ||
        raw is! Map<String, dynamic> ||
        raw['pinned'] != pinned ||
        (pinned &&
            (raw['state'] != 'PUBLISHED' || raw['pendingReview'] != false))) {
      throw _moderationUnconfirmed();
    }
    return _parseModeration(raw);
  }

  static bool _sameModerationComment(
    Object? raw,
    Comment selected,
    bool complete,
  ) =>
      complete &&
      raw is Map<String, dynamic> &&
      raw['id'] == selected.id &&
      raw['postId'] == selected.postId &&
      raw['authorId'] == selected.authorId &&
      raw['canModerate'] == true;

  static bool _wholeModerationJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return !headers.containsKey('content-range') &&
        type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json';
  }

  static Comment _parseModeration(Map<String, dynamic> raw) {
    try {
      return Comment.fromJson(raw);
    } catch (_) {
      throw _moderationUnconfirmed();
    }
  }

  static ApiException _moderationUnconfirmed() => ApiException(
    status: 409,
    code: 'COMMENT_MODERATION_UNCONFIRMED',
    message: 'Could not confirm the comment moderation action.',
  );

  /// Whole current own native receipt. No refresh or replay on this lane.
  Future<CommentControls> controlsExact() async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/comments/controls',
      fresh: true,
      onHeaders: (headers) => complete = _freshWholeJson(headers),
    );
    final receipt = complete ? CommentControls.checked(raw) : null;
    if (receipt == null) throw _controlsUnconfirmed();
    return receipt;
  }

  Future<CommentControls> updateControlsExact(
    Map<String, Object> changes,
  ) async {
    if (!CommentControls.validPatch(changes)) {
      throw _controlsUnconfirmed();
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/comments/controls',
      body: changes,
      onHeaders: (headers) => complete = _freshWholeJson(headers),
    );
    final receipt = complete ? CommentControls.checked(raw) : null;
    if (receipt == null) throw _controlsUnconfirmed();
    return receipt;
  }

  static ApiException _controlsUnconfirmed() => ApiException(
    status: 409,
    code: 'COMMENT_CONTROLS_UNCONFIRMED',
    message: 'Current comment controls could not be confirmed.',
  );

  /// The caller's own comment controls, e.g. which words are filtered.
  Future<Map<String, dynamic>> controls() async {
    final json = await _api.get('/api/v1/comments/controls');
    return json is Map<String, dynamic> ? json : <String, dynamic>{};
  }

  Future<Map<String, dynamic>> updateControls(
    Map<String, Object?> changes,
  ) async {
    final json = await _api.patch('/api/v1/comments/controls', body: changes);
    return json is Map<String, dynamic> ? json : <String, dynamic>{};
  }

  static List<Comment> _decode(Object? json, {bool showMuted = false}) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map((row) => Comment.fromJson(row, showMuted: showMuted))
        .toList();
  }
}

class CommentEditPolicy {
  const CommentEditPolicy(this.windowSeconds, this.maxChars);
  final int windowSeconds, maxChars;
  bool allows(Comment row, String owner, DateTime now) =>
      row.isOwn &&
      row.authorId == owner &&
      row.timestampsConfirmed &&
      !row.bodyWithheld &&
      !row.gifUnavailable &&
      const ['PUBLISHED', 'HELD'].contains(row.state) &&
      row.pendingReview == (row.state == 'HELD') &&
      !now.isBefore(row.createdAt) &&
      now.isBefore(row.createdAt.add(Duration(seconds: windowSeconds)));
}

class CommentEditPreflightUnavailable implements Exception {
  const CommentEditPreflightUnavailable();
}

/// Local pre-dispatch refusal. No attempt reached the comment create route;
/// a server/proxy error after dispatch must never be mapped to this type.
class CommentGifPreflightUnavailable implements Exception {
  const CommentGifPreflightUnavailable();
}

/// Reactions, over any target type.
///
/// One service for posts, comments and messages because the server exposes one generic route. The
/// available types come from the server too ([types]) rather than being hardcoded, so a deployment that
/// configures a seventh reaction gets it without an app release — and, more importantly, a client never
/// fails to render a reaction it did not anticipate.
class ReactionService {
  ReactionService(this._api);

  final NexoraApiClient _api;

  List<ReactionType>? _cachedTypes;

  /// The configured reaction types, sorted. Cached for the process lifetime: it is a small, rarely
  /// changing catalogue and every post card needs it.
  Future<List<ReactionType>> types() async {
    final cached = _cachedTypes;
    if (cached != null) return cached;
    try {
      final json = await _api.get('/api/v1/meta/reaction-types');
      final parsed =
          (json as List<dynamic>)
              .whereType<Map<String, dynamic>>()
              .map(ReactionType.fromJson)
              .toList()
            ..sort((a, b) => a.sortOrder.compareTo(b.sortOrder));
      _cachedTypes = parsed;
      return parsed;
    } catch (_) {
      // A reaction bar that falls back to Like alone still works. Failing the whole card would be worse.
      return const [ReactionType(key: 'LIKE', iconKey: 'LIKE', sortOrder: 0)];
    }
  }

  /// Sets the caller's reaction. Idempotent (PUT), so a retry converges rather than duplicating, and
  /// changing type *moves* the reaction rather than adding a second one.
  Future<void> react({
    required String targetType,
    required String targetId,
    required String reactionType,
  }) => _api.put(
    '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}',
    body: {'reactionType': reactionType},
  );

  Future<void> unreact({
    required String targetType,
    required String targetId,
  }) => _api.delete(
    '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}',
  );

  /// Both desired-state actions return the exact current reaction summary.
  /// This is one session-bound request; no redirect, token refresh or generic replay.
  Future<ReactionSummary> setReactionExact({
    required String targetType,
    required String targetId,
    required String? reactionType,
  }) async {
    final path =
        '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}';
    var complete = false;
    void headers(Map<String, String> values) =>
        complete = _wholeReactionJson(values);
    final raw = reactionType == null
        ? await _api.deleteExactSessionJson(path, onHeaders: headers)
        : await _api.putExactSession(
            path,
            body: {'reactionType': reactionType},
            onHeaders: headers,
          );
    final summary = _parseExactReaction(raw, complete);
    if (summary.viewerReaction != reactionType) throw _reactionUnconfirmed();
    return summary;
  }

  Future<ReactionSummary> summaryExact({
    required String targetType,
    required String targetId,
  }) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}',
      onHeaders: (headers) => complete = _wholeReactionJson(headers),
    );
    return _parseExactReaction(raw, complete);
  }

  static bool _wholeReactionJson(Map<String, String> headers) {
    final content = headers['content-type'];
    return !headers.containsKey('content-range') &&
        content != null &&
        !content.contains(',') &&
        content.split(';').first.trim().toLowerCase() == 'application/json';
  }

  static ReactionSummary _parseExactReaction(Object? raw, bool complete) {
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['total'] is! int ||
        (raw['total'] as int) < 0 ||
        raw['breakdown'] is! Map<String, dynamic>) {
      throw _reactionUnconfirmed();
    }
    final counts = <String, int>{};
    for (final entry in (raw['breakdown'] as Map<String, dynamic>).entries) {
      if (entry.key.isEmpty ||
          entry.value is! int ||
          (entry.value as int) <= 0) {
        throw _reactionUnconfirmed();
      }
      counts[entry.key] = entry.value as int;
    }
    final own = raw['ownReaction'];
    if ((own != null && (own is! String || !counts.containsKey(own))) ||
        counts.values.fold<int>(0, (n, v) => n + v) != raw['total']) {
      throw _reactionUnconfirmed();
    }
    return ReactionSummary(
      total: raw['total'] as int,
      byType: counts,
      viewerReaction: own as String?,
    );
  }

  static ApiException _reactionUnconfirmed() => ApiException(
    status: 409,
    code: 'REACTION_UNCONFIRMED',
    message: 'The reaction outcome could not be confirmed.',
  );

  Future<ReactionSummary> summary({
    required String targetType,
    required String targetId,
  }) async {
    final json = await _api.get(
      '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}',
    );
    return ReactionSummary.fromJson(json as Map<String, dynamic>);
  }

  /// Who reacted, one keyset page at a time, newest first, optionally narrowed to one reaction [type].
  ///
  /// `{items: [{userId, reactionType, reactedAt}], nextCursor, totalCount}`. `totalCount` is filled on the
  /// first page only (it is a count query) and null after, so [CursorPage.merge] keeps the first one. The
  /// cursor is signed and bound to the viewer and the filter, so it is only ever replayed with the same [type].
  Future<CursorPage<ReactionActor>> actorsPage({
    required String targetType,
    required String targetId,
    String? type,
    String? cursor,
    int? limit,
  }) async {
    final json = await _api.get(
      '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}/actors/page',
      query: {'type': type, 'cursor': cursor, 'limit': limit},
    );
    final page = CursorPage.fromJson(
      json as Map<String, dynamic>,
      ReactionActor.fromJson,
    );
    return CursorPage(
      items: page.items
          .where((actor) => actor.userId.isNotEmpty)
          .toList(growable: false),
      nextCursor: page.nextCursor,
      totalCount: page.totalCount,
    );
  }
}
