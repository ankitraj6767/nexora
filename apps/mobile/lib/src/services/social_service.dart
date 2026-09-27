import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/settings.dart';
import '../models/user_summary.dart';

/// The social graph: following, friendship, and the four controls that limit somebody's reach.
///
/// The four are distinct and the difference is worth stating, because a UI that merges them removes a
/// user's ability to pick the mild option:
///
///  - **mute** — you stop seeing them; they cannot tell.
///  - **restrict** — their comments on your posts become visible only to them.
///  - **block** — bidirectional erasure. Each is a `404` to the other, and it *destroys the follow
///    edges in both directions*. Unblocking does not restore them; unblocking is not undo.
///  - **unfriend** — ends a mutual friendship, leaving any follow relationship alone.
class SocialService {
  SocialService(this._api);

  final NexoraApiClient _api;

  // ---------------------------------------------------------------- following

  /// Follows an account. For an account that requires approval this creates a pending request rather
  /// than a follow, which is why the caller should reload the relationship rather than assuming.
  Future<void> follow(String targetId) =>
      _api.post('/api/v1/graph/follows/${Uri.encodeComponent(targetId)}');

  Future<void> unfollow(String targetId) =>
      _api.delete('/api/v1/graph/follows/${Uri.encodeComponent(targetId)}');

  Future<List<UserSummary>> followers(String targetId, {String? cursor, int limit = 30}) =>
      _people('/api/v1/graph/followers/${Uri.encodeComponent(targetId)}', cursor, limit);

  Future<List<UserSummary>> following(String targetId, {String? cursor, int limit = 30}) =>
      _people('/api/v1/graph/following/${Uri.encodeComponent(targetId)}', cursor, limit);

  Future<List<UserSummary>> friends(String targetId, {String? cursor, int limit = 30}) =>
      _people('/api/v1/graph/friends/${Uri.encodeComponent(targetId)}', cursor, limit);

  /// Follower, following and friend counts for one account, subject to that account's privacy.
  ///
  /// A hidden list is **absent, never zero**, so a null count renders as "hidden" rather than "0".
  Future<Map<String, int?>> counts(String targetId) async {
    final json = await _api.get('/api/v1/graph/counts/${Uri.encodeComponent(targetId)}');
    if (json is! Map<String, dynamic>) return const {};
    return {
      'followers': (json['followerCount'] as num?)?.toInt(),
      'following': (json['followingCount'] as num?)?.toInt(),
      'friends': (json['friendCount'] as num?)?.toInt(),
    };
  }

  Future<Relationship> relationship(String targetId) async {
    final json = await _api.get('/api/v1/graph/relationship/${Uri.encodeComponent(targetId)}');
    return Relationship.fromJson(json as Map<String, dynamic>);
  }

  // ---------------------------------------------------------- follow requests

  Future<List<FollowRequest>> followRequests({int limit = 30}) async {
    final json = await _api.get('/api/v1/graph/follow-requests', query: {'limit': limit});
    return _array(json).map(FollowRequest.fromJson).toList(growable: false);
  }

  Future<int> followRequestCount() => _count('/api/v1/graph/follow-requests/count');

  Future<void> approveFollowRequest(String followId) =>
      _api.post('/api/v1/graph/follow-requests/${Uri.encodeComponent(followId)}/approve');

  Future<void> denyFollowRequest(String followId) =>
      _api.delete('/api/v1/graph/follow-requests/${Uri.encodeComponent(followId)}');

  // ---------------------------------------------------------- friend requests

  /// Sends a friend request.
  ///
  /// A reciprocal send auto-accepts: if they had already asked you, asking them back creates the
  /// friendship immediately rather than a second pending request. So the caller reloads rather than
  /// assuming a pending state.
  Future<void> sendFriendRequest(String targetId, {String? note}) => _api.post(
        '/api/v1/graph/friend-requests/${Uri.encodeComponent(targetId)}',
        body: note == null ? null : {'note': note},
      );

  Future<List<FriendRequest>> incomingFriendRequests({int limit = 30}) async {
    final json = await _api.get('/api/v1/graph/friend-requests/incoming', query: {'limit': limit});
    return _array(json).map(FriendRequest.fromJson).toList(growable: false);
  }

  Future<List<FriendRequest>> outgoingFriendRequests({int limit = 30}) async {
    final json = await _api.get('/api/v1/graph/friend-requests/outgoing', query: {'limit': limit});
    return _array(json).map(FriendRequest.fromJson).toList(growable: false);
  }

  Future<int> incomingFriendRequestCount() =>
      _count('/api/v1/graph/friend-requests/incoming/count');

  Future<void> acceptFriendRequest(String requestId) =>
      _api.post('/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}/accept');

  /// Declines a request. Note there is a cooldown before the sender may ask again, and the server
  /// reports hitting it with the same error code as a settings refusal — so the client shows the
  /// server's message rather than inferring which of the two happened.
  Future<void> declineFriendRequest(String requestId) =>
      _api.post('/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}/decline');

  /// Cancels a request this account sent.
  Future<void> cancelFriendRequest(String requestId) =>
      _api.delete('/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}');

  Future<void> unfriend(String targetId) =>
      _api.delete('/api/v1/graph/friends/${Uri.encodeComponent(targetId)}');

  // ----------------------------------------------------------- close friends

  Future<void> addCloseFriend(String targetId) =>
      _api.post('/api/v1/graph/close-friends/${Uri.encodeComponent(targetId)}');

  Future<void> removeCloseFriend(String targetId) =>
      _api.delete('/api/v1/graph/close-friends/${Uri.encodeComponent(targetId)}');

  // ------------------------------------------------------------------ limits

  Future<void> mute(String targetId) =>
      _api.post('/api/v1/graph/mutes/${Uri.encodeComponent(targetId)}');

  Future<void> unmute(String targetId) =>
      _api.delete('/api/v1/graph/mutes/${Uri.encodeComponent(targetId)}');

  Future<void> restrict(String targetId) =>
      _api.post('/api/v1/graph/restrictions/${Uri.encodeComponent(targetId)}');

  Future<void> unrestrict(String targetId) =>
      _api.delete('/api/v1/graph/restrictions/${Uri.encodeComponent(targetId)}');

  /// Blocks an account. Destructive to the follow graph in both directions and **not reversible by
  /// unblocking**, so any UI calling this must confirm first and say so.
  Future<void> block(String targetId) =>
      _api.post('/api/v1/graph/blocks/${Uri.encodeComponent(targetId)}');

  Future<void> unblock(String targetId) =>
      _api.delete('/api/v1/graph/blocks/${Uri.encodeComponent(targetId)}');

  Future<List<BlockedAccount>> blocks({String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/graph/blocks', query: {'limit': limit, 'cursor': cursor});
    return _array(json).map(BlockedAccount.fromJson).toList(growable: false);
  }

  // ---------------------------------------------------------------- internals

  Future<List<UserSummary>> _people(String path, String? cursor, int limit) async {
    final json = await _api.get(path, query: {'limit': limit, 'cursor': cursor});
    return _array(json).map(UserSummary.fromJson).toList(growable: false);
  }

  Future<int> _count(String path) async {
    try {
      final json = await _api.get(path);
      if (json is Map<String, dynamic>) {
        return (json['count'] as num?)?.toInt() ?? (json['pending'] as num?)?.toInt() ?? 0;
      }
      if (json is num) return json.toInt();
    } catch (_) {
      // A badge is not worth failing a screen over.
    }
    return 0;
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}

/// Profiles: reading one, editing your own, and batch-hydrating ids into names.
class ProfileService {
  ProfileService(this._api, [this._store]);

  final NexoraApiClient _api;

  /// Where recently viewed profiles are kept for offline reading. Optional so a unit test can build the
  /// service without a store.
  final LocalStore? _store;

  /// A profile by handle. The route also accepts a user id, which is what deep links from
  /// notifications use.
  Future<Map<String, dynamic>> byHandle(String handle) async {
    final json = await _api.get('/api/v1/users/${Uri.encodeComponent(handle)}');
    return json as Map<String, dynamic>;
  }

  /// [byHandle], falling back to the small on-device LRU when the network is unreachable.
  ///
  /// Only a *transport* failure falls back. A 404 or 403 means the server answered — the account is gone,
  /// or now blocks the viewer — and showing yesterday's copy would contradict it, so that entry is evicted
  /// instead. `fromCache` lets the screen say it is showing a saved copy rather than pass it off as live.
  Future<({Map<String, dynamic> json, bool fromCache})> byHandleCached(String handle) async {
    final store = _store;
    try {
      final json = await byHandle(handle);
      if (store != null && json['isSelf'] != true) {
        // Written under the key it was opened with *and* the user id, so a deep link by id and a tap on a
        // handle both find it.
        store.writeCachedProfile(handle, json).ignore();
        final id = json['userId'];
        if (id is String && id != handle) store.writeCachedProfile(id, json).ignore();
      }
      return (json: json, fromCache: false);
    } on ApiException catch (error) {
      if (store != null && error.isNetwork) {
        final cached = await store.readCachedProfile(handle);
        if (cached != null) return (json: cached, fromCache: true);
      }
      if (store != null && (error.status == 404 || error.status == 403)) {
        await store.forgetCachedProfile(handle);
      }
      rethrow;
    }
  }

  /// Writes the caller's own profile. [avatarMediaId] is an asset uploaded through the media pipeline;
  /// the server checks it is the caller's own image before adopting it.
  Future<Map<String, dynamic>> updateOwn({
    String? avatarMediaId,
    String? bio,
    String? pronouns,
    String? locationText,
    String? websiteUrl,
    String? workplace,
    String? education,
  }) async {
    final json = await _api.patch('/api/v1/users/me/profile', body: {
      'avatarMediaId': ?avatarMediaId,
      'bio': ?bio,
      'pronouns': ?pronouns,
      'locationText': ?locationText,
      'websiteUrl': ?websiteUrl,
      'workplace': ?workplace,
      'education': ?education,
    });
    return json as Map<String, dynamic>;
  }

  /// Resolves up to 100 user ids to display names in one call.
  ///
  /// **Ids the viewer may not see are absent from the answer**, so this returns a map rather than a
  /// list: a positional match against the request would silently shift every name by one as soon as a
  /// single id was withheld. Over-100 requests are refused by the server rather than truncated, so they
  /// are chunked here.
  Future<Map<String, UserSummary>> summaries(Iterable<String> userIds) async {
    final unique = userIds.where((id) => id.isNotEmpty).toSet().toList(growable: false);
    if (unique.isEmpty) return const {};

    final result = <String, UserSummary>{};
    for (var start = 0; start < unique.length; start += 100) {
      final chunk = unique.sublist(start, (start + 100).clamp(0, unique.length));
      try {
        final json = await _api.get('/api/v1/users/summaries', query: {'ids': chunk});
        result.addAll(UserSummary.indexById(json));
      } catch (_) {
        // A chunk that fails leaves those ids unresolved, which the UI already renders as unavailable.
        // Failing the whole hydration would blank names that were fetched successfully.
      }
    }
    return result;
  }

  /// Whether a handle is free, for the onboarding picker.
  Future<bool> handleAvailable(String handle) async {
    final json = await _api.get('/api/v1/auth/handle-available', query: {'handle': handle});
    if (json is Map<String, dynamic>) return json['available'] as bool? ?? false;
    return false;
  }
}
