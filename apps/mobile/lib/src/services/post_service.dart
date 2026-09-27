import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/post.dart';

/// Posts: composing, reading, saving and sharing.
///
/// Reactions live in [ReactionService] rather than here, because the reaction endpoint is generic over
/// target type — a post, a comment and a message all react through the same route — and duplicating it
/// per target is how three slightly different reaction implementations appear.
class PostService {
  PostService(this._api);

  final NexoraApiClient _api;

  /// Publishes a post.
  ///
  /// The body is plain text: the server extracts mentions, hashtags and links itself, so no markup is
  /// sent and none comes back. That is deliberate and load-bearing — a mention is only rendered as a
  /// link if the server resolved it to an account the *viewer* may see, which a client cannot decide.
  ///
  /// [mediaAssetIds] must already be `READY` or at least uploaded; a stale or unknown id is dropped by
  /// the server rather than failing the post, so a caller should reconcile against the returned
  /// [Post.media] rather than assuming everything it sent was attached.
  /// [idempotencyKey] lets a retry be deduplicated server-side.
  ///
  /// Supplied by the outbox when it drains a post that was composed offline. Without it a retry after an
  /// ambiguous failure — the request arrived, the response was lost — would create a second post.
  Future<Post> create({
    required String body,
    String audience = 'PUBLIC',
    List<String>? mediaAssetIds,
    String? communityId,
    String? replySettings,
    bool? allowReshare,
    String? language,
    List<String>? customAudienceUserIds,
    Map<String, Object?>? poll,
    String? idempotencyKey,
    String? authorPageId,
  }) async {
    final json = await _api.post('/api/v1/posts', idempotencyKey: idempotencyKey, body: {
      'body': body,
      // A page post is always PUBLIC and the server refuses any other audience rather than reconciling
      // it, so the caller's audience is not sent when publishing as a page. Sending it would turn "post
      // as my page" into a validation failure whenever the composer's selector was not on Public.
      if (authorPageId == null) 'audience': audience,
      'authorPageId': ?authorPageId,
      if (mediaAssetIds != null && mediaAssetIds.isNotEmpty) 'mediaAssetIds': mediaAssetIds,
      'communityId': ?communityId,
      'replySettings': ?replySettings,
      'allowReshare': ?allowReshare,
      'language': ?language,
      if (customAudienceUserIds != null && customAudienceUserIds.isNotEmpty)
        'customAudienceUserIds': customAudienceUserIds,
      'poll': ?poll,
    });
    return Post.fromJson(json as Map<String, dynamic>);
  }

  Future<Post> byId(String postId) async {
    final json = await _api.get('/api/v1/posts/${Uri.encodeComponent(postId)}');
    return Post.fromJson(json as Map<String, dynamic>);
  }

  Future<Post> edit(String postId, {required String body}) async {
    final json = await _api.patch('/api/v1/posts/${Uri.encodeComponent(postId)}', body: {'body': body});
    return Post.fromJson(json as Map<String, dynamic>);
  }

  /// Narrows or widens who can see an existing post.
  ///
  /// Worth knowing what this does downstream: narrowing an audience after fan-out **removes** the post
  /// from followers' timelines, because a timeline is a candidate set and not an authorization decision.
  /// So the local list should drop it rather than assuming it stays put.
  Future<Post> changeAudience(String postId, String audience) async {
    final json = await _api.patch('/api/v1/posts/${Uri.encodeComponent(postId)}/audience',
        body: {'audience': audience});
    return Post.fromJson(json as Map<String, dynamic>);
  }

  Future<void> delete(String postId) =>
      _api.delete('/api/v1/posts/${Uri.encodeComponent(postId)}');

  /// The caller's own posts, newest first. Returns a bare array.
  Future<List<Post>> mine({DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/mine', before: before, limit: limit);

  /// The caller's posts still awaiting community approval.
  Future<List<Post>> minePending({int limit = 20}) =>
      _list('/api/v1/posts/mine/pending', limit: limit);

  /// Newest public posts — the honest signed-out discovery surface, not a ranked feed.
  Future<List<Post>> publicRecent({DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/public', before: before, limit: limit);

  /// One author's timeline, as this viewer may see it.
  Future<List<Post>> byAuthor(String authorId, {DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/by/${Uri.encodeComponent(authorId)}', before: before, limit: limit);

  /// Posts inside a community.
  Future<CursorPage<Post>> inCommunity(String communityId, {String? cursor, int limit = 20}) async {
    final json = await _api.get(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}',
      query: {'limit': limit, 'cursor': cursor},
    );
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Post.fromJson);
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// An author's posts that carry photos or video, newest first — the profile's Media tab.
  ///
  /// Cursor-paged (`PagePostView`), unlike [byAuthor]'s time-keyed list, and filtered by the same audience
  /// gate: the viewer only gets media posts they could already see on the Posts tab.
  Future<CursorPage<Post>> mediaByAuthor(String authorId, {String? cursor, int limit = 24}) =>
      _page('/api/v1/posts/by/${Uri.encodeComponent(authorId)}/media', cursor: cursor, limit: limit);

  /// Posts a person has been tagged in — the profile's Tagged tab. The server applies the person's own
  /// tag review, so a tag they have not approved does not appear here for anybody else.
  Future<CursorPage<Post>> taggedIn(String userId, {String? cursor, int limit = 20}) =>
      _page('/api/v1/posts/tagged/${Uri.encodeComponent(userId)}', cursor: cursor, limit: limit);

  Future<CursorPage<Post>> _page(String path, {String? cursor, required int limit}) async {
    final json = await _api.get(path, query: {'limit': limit, 'cursor': cursor});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Post.fromJson);
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// A page's own posts, newest first.
  ///
  /// Anonymous-readable, like a community's timeline: a page is a public presence and a shared link has to
  /// open. A draft, unpublished or deleted page answers 404 rather than an empty list, so an empty result
  /// here genuinely means the page has published nothing.
  Future<List<Post>> byPage(String pageId, {DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/page/${Uri.encodeComponent(pageId)}', before: before, limit: limit);

  /// The moderation queue for a community: posts held for approval.
  Future<List<Post>> communityPending(String communityId, {int limit = 30}) =>
      _list('/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending', limit: limit);

  Future<void> approveCommunityPost(String communityId, String postId) => _api.post(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending/${Uri.encodeComponent(postId)}/approve');

  Future<void> rejectCommunityPost(String communityId, String postId, {String? reason}) => _api.post(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending/${Uri.encodeComponent(postId)}/reject',
      body: reason == null ? null : {'reason': reason});

  // ---------------------------------------------------------------- bookmarks

  /// PUT, so saving twice converges instead of erroring — which matters because this is an optimistic
  /// control and a retry after a flaky connection is the normal case, not the exception.
  Future<void> bookmark(String postId, {String? collection}) => _api.put(
        '/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark',
        body: collection == null ? null : {'collection': collection},
      );

  Future<void> removeBookmark(String postId) =>
      _api.delete('/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark');

  // ------------------------------------------------------------------- shares

  /// Reposts, optionally as a quote when [comment] is given.
  Future<Post?> share(String postId, {String? comment}) async {
    final json = await _api.post('/api/v1/posts/${Uri.encodeComponent(postId)}/share',
        body: comment == null ? null : {'body': comment});
    return json is Map<String, dynamic> ? Post.fromJson(json) : null;
  }

  Future<void> removeShare(String postId) =>
      _api.delete('/api/v1/posts/${Uri.encodeComponent(postId)}/share');

  Future<List<Post>> _list(String path, {DateTime? before, int limit = 20}) async {
    final json = await _api.get(path, query: {
      'limit': limit,
      if (before != null) 'before': before.toUtc().toIso8601String(),
    });
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>().map(Post.fromJson).toList(growable: false);
  }
}
