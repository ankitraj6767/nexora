import '../core/api_client.dart';
import '../models/comment.dart';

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
  }) async {
    final json = await _api.get(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/comments',
      query: {'limit': limit, 'after': after, 'sort': sort.wire},
    );
    return _decode(json);
  }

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

  /// [idempotencyKey] is set by the outbox when a comment written offline is retried. The server honours
  /// `Idempotency-Key` on every authenticated mutating route (IdempotencyInterceptor has no allow-list), so
  /// a replay after a lost response returns the first comment instead of posting a second one.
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

  Future<void> delete(String commentId) =>
      _api.delete('/api/v1/comments/${Uri.encodeComponent(commentId)}');

  /// Hides a comment from everybody but its author. The author still sees their own text, which is what
  /// makes this different from deletion and why it does not need to be announced.
  Future<void> hide(String commentId) =>
      _api.post('/api/v1/comments/${Uri.encodeComponent(commentId)}/hide');

  /// Publishes a comment that was held for review.
  Future<void> approve(String commentId) =>
      _api.post('/api/v1/comments/${Uri.encodeComponent(commentId)}/approve');

  /// The caller's own comment controls, e.g. which words are filtered.
  Future<Map<String, dynamic>> controls() async {
    final json = await _api.get('/api/v1/comments/controls');
    return json is Map<String, dynamic> ? json : <String, dynamic>{};
  }

  Future<Map<String, dynamic>> updateControls(Map<String, Object?> changes) async {
    final json = await _api.patch('/api/v1/comments/controls', body: changes);
    return json is Map<String, dynamic> ? json : <String, dynamic>{};
  }

  static List<Comment> _decode(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>().map(Comment.fromJson).toList();
  }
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
      final parsed = (json as List<dynamic>)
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
  }) =>
      _api.put(
        '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}',
        body: {'reactionType': reactionType},
      );

  Future<void> unreact({required String targetType, required String targetId}) => _api.delete(
      '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}');

  Future<ReactionSummary> summary({required String targetType, required String targetId}) async {
    final json = await _api.get(
        '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}');
    return ReactionSummary.fromJson(json as Map<String, dynamic>);
  }

  /// Who reacted, as user ids, optionally narrowed to one reaction [type].
  ///
  /// The server answers **ids only** (`List<UUID>`) and the filter parameter is `type`. Both matter: the
  /// ids are hydrated through `GET /users/summaries`, which withholds anybody the viewer may not see, so the
  /// reactions sheet can never become a directory of accounts the privacy gate would otherwise hide.
  Future<List<String>> actorIds({
    required String targetType,
    required String targetId,
    String? type,
  }) async {
    final json = await _api.get(
      '/api/v1/reactions/${Uri.encodeComponent(targetType)}/${Uri.encodeComponent(targetId)}/actors',
      query: {'type': type},
    );
    final items = json is List ? json : const <dynamic>[];
    return items.whereType<String>().where((id) => id.isNotEmpty).toList(growable: false);
  }
}
