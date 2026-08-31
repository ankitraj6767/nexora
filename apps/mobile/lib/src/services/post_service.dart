import '../core/api_client.dart';
import '../models/post.dart';

/// Posts: composing, reading and reacting.
class PostService {
  PostService(this._api);

  final NexoraApiClient _api;

  /// Publishes a text post. The server extracts mentions, hashtags and links itself, so the body is
  /// plain text — no markup is sent and none comes back.
  Future<Post> create({required String body, String audience = 'PUBLIC'}) async {
    final json = await _api.post('/api/v1/posts', body: {'body': body, 'audience': audience});
    return Post.fromJson(json as Map<String, dynamic>);
  }

  /// The caller's own posts, newest first. Returns a bare array.
  Future<List<Post>> mine({DateTime? before, int limit = 20}) => _list('/api/v1/posts/mine', before, limit);

  /// Newest public posts — the honest signed-out discovery surface, not a ranked feed.
  Future<List<Post>> publicRecent({DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/public', before, limit);

  Future<List<Post>> _list(String path, DateTime? before, int limit) async {
    final query = <String>['limit=$limit'];
    if (before != null) {
      query.add('before=${Uri.encodeQueryComponent(before.toUtc().toIso8601String())}');
    }
    final json = await _api.get('$path?${query.join('&')}');
    return (json as List<dynamic>)
        .whereType<Map<String, dynamic>>()
        .map(Post.fromJson)
        .toList(growable: false);
  }

  /// Sets the caller's reaction. Idempotent (PUT), so a retry converges rather than duplicating.
  Future<void> react(String postId, String reactionType) async {
    await _api.put('/api/v1/reactions/POST/${Uri.encodeComponent(postId)}',
        body: {'reactionType': reactionType});
  }

  /// Removes the caller's reaction. Also idempotent.
  Future<void> unreact(String postId) async {
    await _api.delete('/api/v1/reactions/POST/${Uri.encodeComponent(postId)}');
  }

  Future<void> delete(String postId) async {
    await _api.delete('/api/v1/posts/${Uri.encodeComponent(postId)}');
  }
}
