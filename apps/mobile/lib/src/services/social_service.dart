import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/cursor_page.dart';
import '../models/handle.dart';
import '../models/interest.dart';
import '../models/own_lists.dart';
import '../models/profile.dart';
import '../util/profile_link_rules.dart';
import '../models/safety.dart';
import '../models/settings.dart';
import '../models/user_summary.dart';

/// The social graph: following, friendship, and the four controls that limit somebody's reach.
///
/// The four are distinct and the difference is worth stating, because a UI that merges them removes a
/// user's ability to pick the mild option:
///
///  - **mute** — you stop seeing them; they cannot tell.
///  - **restrict** — their new comments on your posts wait for your approval but look posted to them; they
///    are not told.
///  - **block** — bidirectional erasure. Each is a `404` to the other, and it *destroys the follow
///    edges in both directions*. Unblocking does not restore them; unblocking is not undo.
///  - **unfriend** — ends a mutual friendship, leaving any follow relationship alone.
class SocialService {
  SocialService(this._api, [this._profileStore]);

  final NexoraApiClient _api;
  final LocalStore? _profileStore;

  // ---------------------------------------------------------------- following

  /// Only an exact native FollowResponse authorizes rendering an active
  /// follow or pending request. A normal 2xx or a lost receipt is not success.
  Future<FollowOutcome> follow(String targetId) async {
    var complete = false;
    final json = await _api.postExactSession(
      '/api/v1/graph/follows/${Uri.encodeComponent(targetId)}',
      expectedStatus: 200,
      onHeaders: (headers) => complete = _wholeFollowRequestJson(headers),
    );
    if (!complete || json is! Map<String, dynamic>) throw _followUnconfirmed();
    final following = json['following'];
    final pending = json['pending'];
    if (following is! bool || pending is! bool || following == pending) {
      throw _followUnconfirmed();
    }
    return following ? FollowOutcome.following : FollowOutcome.pending;
  }

  /// Both active and pending outgoing edges use the same exact 204 delete.
  Future<void> unfollow(String targetId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/graph/follows/${Uri.encodeComponent(targetId)}',
    )) {
      throw _followUnconfirmed();
    }
  }

  static ApiException _followUnconfirmed() => ApiException(
    status: 409,
    code: 'FOLLOW_OUTCOME_UNCONFIRMED',
    message:
        'The follow outcome could not be confirmed. Refresh the profile before retrying.',
  );

  /// An account's followers, newest edge first. [targetId] is a user id — the graph routes take nothing
  /// else. A private list is `403 FOLLOWERS_LIST_PRIVATE`, never an empty array. Pass the last row's
  /// [GraphMember.cursor] as [after] for the next page; an empty page is the end, a short one is not.
  Future<List<GraphMember>> followers(
    String targetId, {
    GraphCursor? after,
    int limit = 30,
  }) => _members(
    '/api/v1/graph/followers/${Uri.encodeComponent(targetId)}',
    after,
    limit,
  );

  /// The accounts [targetId] follows. Same paging as [followers]; `403 FOLLOWING_LIST_PRIVATE` when hidden.
  Future<List<GraphMember>> following(
    String targetId, {
    GraphCursor? after,
    int limit = 30,
  }) => _members(
    '/api/v1/graph/following/${Uri.encodeComponent(targetId)}',
    after,
    limit,
  );

  /// [targetId]'s friends. Rows are `{userId, since}` only — no names — so a caller hydrates them through
  /// `ProfileService.summaries`. `403 FRIENDS_LIST_PRIVATE` when hidden.
  Future<List<GraphMember>> friends(
    String targetId, {
    GraphCursor? after,
    int limit = 30,
  }) => _members(
    '/api/v1/graph/friends/${Uri.encodeComponent(targetId)}',
    after,
    limit,
  );

  /// Current graph list's actual legacy keyset, not an invented signed
  /// cursor. Raw returned rows advance even if later summary hydration
  /// withholds every identity. A bare empty array has no next key to use.
  Future<List<ExactGraphKey>> graphRowsExact(
    String targetId, {
    required String kind,
    ExactGraphKey? after,
    int limit = 30,
  }) async {
    if (!_ownListId.hasMatch(targetId) ||
        !const {'followers', 'following', 'friends'}.contains(kind) ||
        limit < 1 ||
        limit > 100 ||
        (after != null &&
            (!_ownListId.hasMatch(after.beforeId) ||
                _graphInstantKey(after.before) == null))) {
      throw const FormatException('Invalid graph list request');
    }
    var whole = false;
    final uri = Uri(
      path: '/api/v1/graph/$kind/${Uri.encodeComponent(targetId)}',
      queryParameters: {
        'limit': '$limit',
        'before': ?after?.before,
        'beforeId': ?after?.beforeId,
      },
    );
    final raw = await _api.readExactSession(
      uri.toString(),
      fresh: true,
      onHeaders: (h) => whole = _wholeFollowRequestJson(h),
    );
    if (!whole || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed graph list');
    }
    final rows = <ExactGraphKey>[], ids = <String>{};
    ExactGraphKey? prior = after;
    for (final row in raw) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid graph row');
      }
      final id = row['userId'], since = row['since'];
      if (id is! String ||
          !_ownListId.hasMatch(id) ||
          !ids.add(id) ||
          since is! String ||
          _graphInstantKey(since) == null ||
          (kind != 'friends' &&
              (row['handle'] is! String ||
                  !_ownListHandle.hasMatch(row['handle'] as String) ||
                  (row['displayName'] != null &&
                      row['displayName'] is! String)))) {
        throw const FormatException('Invalid graph row');
      }
      if (prior != null) {
        final order = _graphInstantKey(
          since,
        )!.compareTo(_graphInstantKey(prior.before)!);
        if (order > 0 ||
            (order == 0 &&
                id.toLowerCase().compareTo(prior.beforeId.toLowerCase()) >=
                    0)) {
          throw const FormatException('Invalid graph continuation order');
        }
      }
      prior = (before: since, beforeId: id);
      rows.add(prior);
    }
    return List.unmodifiable(rows);
  }

  static String? _graphInstantKey(String raw) {
    if (!RegExp(
      r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$',
    ).hasMatch(raw)) {
      return null;
    }
    final date = DateTime.tryParse(raw);
    if (date == null ||
        !date.isUtc ||
        date.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
      return null;
    }
    final dot = raw.indexOf('.');
    final fraction = dot < 0 ? '' : raw.substring(dot + 1, raw.length - 1);
    return raw.substring(0, 19) + fraction.padRight(9, '0');
  }

  /// Follower, following and friend counts for one account, subject to that account's privacy.
  ///
  /// A hidden list is **absent, never zero**, so a null count renders as "hidden" rather than "0".
  Future<Map<String, int?>> counts(String targetId) async {
    final json = await _api.get(
      '/api/v1/graph/counts/${Uri.encodeComponent(targetId)}',
    );
    if (json is! Map<String, dynamic>) return const {};
    return {
      'followers': (json['followerCount'] as num?)?.toInt(),
      'following': (json['followingCount'] as num?)?.toInt(),
      'friends': (json['friendCount'] as num?)?.toInt(),
    };
  }

  /// The current viewer's own outgoing follow standing for an authorized
  /// selected target. A missing/malformed boolean is not a negative answer.
  Future<FollowOutcome?> ownFollowStandingExact(String targetId) async {
    final session = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        _api.hasSession &&
        session == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() || !_ownListId.hasMatch(targetId)) {
      throw const FormatException('Follow standing unavailable');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/graph/relationship/${Uri.encodeComponent(targetId)}',
      fresh: true,
      onHeaders: (h) => whole = _wholeFollowRequestJson(h),
    );
    if (!current() ||
        !whole ||
        raw is! Map<String, dynamic> ||
        raw['following'] is! bool ||
        raw['followPending'] is! bool ||
        (raw['following'] == true && raw['followPending'] == true)) {
      throw const FormatException('Unconfirmed follow standing');
    }
    return raw['following'] == true
        ? FollowOutcome.following
        : raw['followPending'] == true
        ? FollowOutcome.pending
        : null;
  }

  Future<Relationship> relationship(String targetId) async {
    final json = await _api.get(
      '/api/v1/graph/relationship/${Uri.encodeComponent(targetId)}',
    );
    return Relationship.fromJson(json as Map<String, dynamic>);
  }

  // ---------------------------------------------------------- follow requests

  Future<List<FollowRequest>> followRequests({int limit = 30}) async {
    final json = await _api.get(
      '/api/v1/graph/follow-requests',
      query: {'limit': limit},
    );
    return _array(json).map(FollowRequest.fromJson).toList(growable: false);
  }

  /// One authorized first window of the current caller's pending follows.
  /// This producer has no stable tied-timestamp continuation contract.
  Future<List<FollowRequest>?> readOwnFollowRequests(String actor) async {
    const limit = 30;
    try {
      var whole = false;
      final body = await _api.readExactSession(
        '/api/v1/graph/follow-requests?limit=$limit',
        onHeaders: (headers) => whole = _wholeFollowRequestJson(headers),
      );
      if (!whole) return null;
      return _parseOwnFollowRequests(body, actor, limit: limit);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  Future<CursorPage<FollowRequest>> readOwnPendingFollowRequestPage(
    String actor, {
    String? cursor,
    bool Function()? scopeCurrent,
  }) async {
    const limit = 30;
    final epoch = _api.credentialEpoch, session = _api.sessionGeneration;
    void requireCurrent() {
      if (actor.isEmpty ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          session != _api.sessionGeneration ||
          scopeCurrent?.call() == false) {
        throw const FormatException('Follow request scope retired');
      }
    }

    requireCurrent();
    if (cursor != null && cursor.trim().isEmpty) {
      throw const FormatException('Invalid follow request continuation');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var whole = false;
    final payload = await _api.readExactSession(
      '/api/v1/graph/follow-requests/page?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeFollowRequestJson(headers),
    );
    requireCurrent();
    if (!whole ||
        payload is! Map<String, dynamic> ||
        !payload.containsKey('nextCursor') ||
        !payload.containsKey('totalCount') ||
        payload['totalCount'] != null) {
      throw const FormatException('Unconfirmed follow request page');
    }
    final rows = _parseOwnFollowRequests(
      payload['items'],
      actor,
      limit: limit,
      signed: true,
    );
    final next = payload['nextCursor'];
    if (rows == null ||
        payload['empty'] is! bool ||
        payload['empty'] != rows.isEmpty ||
        (next != null &&
            (next is! String || next.trim().isEmpty || next == cursor))) {
      throw const FormatException('Invalid follow request page');
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  static bool signedFollowRequestOlder(
    FollowRequest previous,
    FollowRequest row,
  ) {
    final before = previous.createdAt, after = row.createdAt;
    return before != null &&
        after != null &&
        (after.isBefore(before) ||
            (after == before && row.followId.compareTo(previous.followId) < 0));
  }

  static List<FollowRequest>? _parseOwnFollowRequests(
    Object? body,
    String actor, {
    required int limit,
    bool signed = false,
  }) {
    if (body is! List || body.length > limit) return null;
    final requestIds = <String>{};
    final users = <String>{};
    final rows = <FollowRequest>[];
    DateTime? previous;
    for (final row in body) {
      if (row is! Map<String, dynamic>) return null;
      final id = row['followId'];
      final user = row['userId'];
      final requested = _ownListTimestamp(row['requestedAt']);
      if (id is! String ||
          !_ownListId.hasMatch(id) ||
          !requestIds.add(id) ||
          user is! String ||
          !_ownListId.hasMatch(user) ||
          user == actor ||
          !users.add(user) ||
          requested == null ||
          (previous != null && requested.isAfter(previous))) {
        return null;
      }
      // Native rows do not carry any display identity. Never accept an
      // inline alias or apply a positional match to later summary reads.
      final request = FollowRequest(
        followId: id,
        userId: user,
        createdAt: requested,
      );
      if (signed &&
          rows.isNotEmpty &&
          !signedFollowRequestOlder(rows.last, request)) {
        return null;
      }
      rows.add(request);
      previous = requested;
    }
    return List.unmodifiable(rows);
  }

  static bool _wholeFollowRequestJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json' &&
        !headers.containsKey('content-range') &&
        !headers.containsKey('x-next-cursor');
  }

  Future<int> followRequestCount() =>
      _count('/api/v1/graph/follow-requests/count');

  Future<void> approveFollowRequest(String followId) => _confirmRequestPost(
    '/api/v1/graph/follow-requests/${Uri.encodeComponent(followId)}/approve',
  );

  Future<void> denyFollowRequest(String followId) => _confirmRequestDelete(
    '/api/v1/graph/follow-requests/${Uri.encodeComponent(followId)}',
  );

  // ---------------------------------------------------------- friend requests

  /// Sends a friend request.
  ///
  /// A reciprocal send auto-accepts: if they had already asked you, asking them back creates the
  /// friendship immediately rather than a second pending request. So the caller reloads rather than
  /// assuming a pending state.
  Future<FriendRequestOutcome> sendFriendRequest(
    String targetId, {
    String? note,
  }) async {
    var complete = false;
    final json = await _api.postExactSession(
      '/api/v1/graph/friend-requests/${Uri.encodeComponent(targetId)}',
      expectedStatus: 201,
      body: note == null ? null : {'message': note},
      onHeaders: (headers) => complete = _wholeFollowRequestJson(headers),
    );
    if (!complete ||
        json is! Map<String, dynamic> ||
        json['requestId'] is! String ||
        !_ownListId.hasMatch(json['requestId'] as String)) {
      throw _graphRequestUnconfirmed();
    }
    return switch (json['state']) {
      'PENDING' => FriendRequestOutcome.pending,
      'ACCEPTED' => FriendRequestOutcome.accepted,
      _ => throw _graphRequestUnconfirmed(),
    };
  }

  /// One exact caller-owned window. Identities are deliberately hydrated
  /// separately; never use names or aliases included in an unexpected row.
  Future<List<FriendRequest>?> readOwnFriendRequests(
    String actor, {
    required bool incoming,
  }) async {
    const limit = 30;
    try {
      var whole = false;
      final direction = incoming ? 'incoming' : 'outgoing';
      final payload = await _api.readExactSession(
        '/api/v1/graph/friend-requests/$direction?limit=$limit',
        onHeaders: (headers) => whole = _wholeFollowRequestJson(headers),
      );
      if (!whole) return null;
      return _parseOwnFriendRequests(payload, actor, limit: limit);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  /// The additive pending incoming queue uses an opaque, caller-bound
  /// continuation. A rejected or unavailable page never falls back to the
  /// old timestamp array. The caller retains the exact current UI scope.
  Future<CursorPage<FriendRequest>> readOwnIncomingFriendRequestPage(
    String actor, {
    String? cursor,
    bool Function()? scopeCurrent,
  }) => _readOwnSignedFriendRequestPage(
    actor,
    incoming: true,
    cursor: cursor,
    scopeCurrent: scopeCurrent,
  );

  Future<CursorPage<FriendRequest>> readOwnOutgoingFriendRequestPage(
    String actor, {
    String? cursor,
    bool Function()? scopeCurrent,
  }) => _readOwnSignedFriendRequestPage(
    actor,
    incoming: false,
    cursor: cursor,
    scopeCurrent: scopeCurrent,
  );

  Future<CursorPage<FriendRequest>> _readOwnSignedFriendRequestPage(
    String actor, {
    required bool incoming,
    String? cursor,
    bool Function()? scopeCurrent,
  }) async {
    const limit = 30;
    final epoch = _api.credentialEpoch, session = _api.sessionGeneration;
    void requireCurrent() {
      if (actor.isEmpty ||
          !_api.hasSession ||
          epoch != _api.credentialEpoch ||
          session != _api.sessionGeneration ||
          scopeCurrent?.call() == false) {
        throw const FormatException('Friend request scope retired');
      }
    }

    requireCurrent();
    if (cursor != null && cursor.trim().isEmpty) {
      throw const FormatException('Invalid friend request continuation');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var whole = false;
    final payload = await _api.readExactSession(
      '/api/v1/graph/friend-requests/${incoming ? 'incoming' : 'outgoing'}/page?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeFollowRequestJson(headers),
    );
    requireCurrent();
    if (!whole ||
        payload is! Map<String, dynamic> ||
        !payload.containsKey('nextCursor') ||
        !payload.containsKey('totalCount') ||
        payload['totalCount'] != null) {
      throw const FormatException('Unconfirmed friend request page');
    }
    final rows = _parseOwnFriendRequests(
      payload['items'],
      actor,
      limit: limit,
      signed: true,
    );
    final next = payload['nextCursor'];
    if (rows == null ||
        payload['empty'] is! bool ||
        payload['empty'] != rows.isEmpty ||
        (next != null &&
            (next is! String || next.trim().isEmpty || next == cursor))) {
      throw const FormatException('Invalid friend request page');
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  /// The native keyset is (createdAt DESC, requestId DESC), not a locally
  /// manufactured cursor. Both timestamps here came from verified rows.
  static bool signedFriendRequestOlder(
    FriendRequest previous,
    FriendRequest row,
  ) {
    final before = previous.createdAt, after = row.createdAt;
    return before != null &&
        after != null &&
        (after.isBefore(before) ||
            (after == before &&
                row.requestId.compareTo(previous.requestId) < 0));
  }

  static List<FriendRequest>? _parseOwnFriendRequests(
    Object? payload,
    String actor, {
    required int limit,
    bool signed = false,
  }) {
    if (payload is! List || payload.length > limit) return null;
    final ids = <String>{};
    final users = <String>{};
    final rows = <FriendRequest>[];
    DateTime? previous;
    for (final row in payload) {
      if (row is! Map<String, dynamic>) return null;
      final id = row['requestId'];
      final user = row['userId'];
      final created = _ownListTimestamp(row['createdAt']);
      final message = row['message'];
      if (id is! String ||
          !_ownListId.hasMatch(id) ||
          !ids.add(id) ||
          user is! String ||
          !_ownListId.hasMatch(user) ||
          user == actor ||
          !users.add(user) ||
          created == null ||
          (previous != null && created.isAfter(previous)) ||
          (message != null && (message is! String || message.length > 300))) {
        return null;
      }
      final request = FriendRequest(
        requestId: id,
        userId: user,
        createdAt: created,
        note: message as String?,
      );
      if (signed &&
          rows.isNotEmpty &&
          !signedFriendRequestOlder(rows.last, request)) {
        return null;
      }
      rows.add(request);
      previous = created;
    }
    return List.unmodifiable(rows);
  }

  Future<int> incomingFriendRequestCount() =>
      _count('/api/v1/graph/friend-requests/incoming/count');

  Future<void> acceptFriendRequest(String requestId) => _confirmRequestPost(
    '/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}/accept',
  );

  Future<void> declineFriendRequest(String requestId) => _confirmRequestPost(
    '/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}/decline',
  );

  Future<void> cancelFriendRequest(String requestId) => _confirmRequestDelete(
    '/api/v1/graph/friend-requests/${Uri.encodeComponent(requestId)}',
  );

  Future<void> _confirmRequestPost(String path) async {
    final epoch = _api.credentialEpoch;
    if (!_api.hasSession) throw _graphRequestUnconfirmed();
    await _api.postExactSession(path, expectedStatus: 204);
    if (!_api.hasSession || epoch != _api.credentialEpoch) {
      throw _graphRequestUnconfirmed();
    }
  }

  Future<void> _confirmRequestDelete(String path) async {
    if (!await _api.deleteExactSessionNoContent(path)) {
      throw _graphRequestUnconfirmed();
    }
  }

  static ApiException _graphRequestUnconfirmed() => ApiException(
    status: 409,
    code: 'GRAPH_REQUEST_OUTCOME_UNCONFIRMED',
    message:
        'The request outcome could not be confirmed. Refresh your requests before retrying.',
  );

  Future<void> unfriend(String targetId) =>
      _api.delete('/api/v1/graph/friends/${Uri.encodeComponent(targetId)}');

  // ----------------------------------------------------------- close friends

  Future<void> addCloseFriend(String targetId) =>
      _api.post('/api/v1/graph/close-friends/${Uri.encodeComponent(targetId)}');

  Future<void> removeCloseFriend(String targetId) => _api.delete(
    '/api/v1/graph/close-friends/${Uri.encodeComponent(targetId)}',
  );

  // ------------------------------------------------------------- own lists

  /// The caller's own active account mutes, newest first, each with its scope and expiry. Keyword mutes are
  /// [mutedKeywords]. Own list only: the endpoint takes no account id. Pass [OwnListPage.next] as [after].
  Future<OwnListPage> mutedAccounts({
    GraphCursor? after,
    int limit = ownListPageSize,
  }) => _ownList('/api/v1/graph/mutes', after, limit);

  /// The accounts the caller has restricted — the only surface anywhere that names them.
  Future<OwnListPage> restrictedAccounts({
    GraphCursor? after,
    int limit = ownListPageSize,
  }) => _ownList('/api/v1/graph/restrictions', after, limit);

  /// The caller's close friends: the audience of a close-friends post.
  Future<OwnListPage> closeFriends({
    GraphCursor? after,
    int limit = ownListPageSize,
  }) => _ownList('/api/v1/graph/close-friends', after, limit);

  /// An exact private Close Friends page. A partial or invalid page is not an empty/last page.
  Future<OwnListPage?> readOwnCloseFriends({GraphCursor? after}) =>
      _readExactOwnList('/api/v1/graph/close-friends', after: after);

  /// Caller-owned active account mutes, with authoritative identity masking, scope and expiry.
  Future<OwnListPage?> readOwnMutedAccounts({GraphCursor? after}) =>
      _readExactOwnList('/api/v1/graph/mutes', after: after, muted: true);

  Future<OwnListPage?> _readExactOwnList(
    String path, {
    GraphCursor? after,
    bool muted = false,
  }) async {
    final uri = Uri(
      path: path,
      queryParameters: {
        'limit': ownListPageSize.toString(),
        if (after != null) 'before': after.before.toUtc().toIso8601String(),
        if (after != null) 'beforeId': after.beforeId,
      },
    );
    try {
      var complete = false;
      final payload = await _api.readExactSession(
        uri.toString(),
        onHeaders: (headers) {
          final type = headers['content-type'];
          complete =
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() ==
                  'application/json' &&
              !headers.containsKey('content-range') &&
              !headers.containsKey('x-next-cursor');
        },
      );
      if (!complete || payload is! List || payload.length > ownListPageSize) {
        return null;
      }

      final seen = <String>{};
      final rows = <OwnListEntry>[];
      var boundary = after;
      for (final item in payload) {
        if (item is! Map<String, dynamic>) return null;
        final id = item['userId'];
        final handle = item['handle'];
        final name = item['displayName'];
        final since = _ownListTimestamp(item['since']);
        if (id is! String ||
            !_ownListId.hasMatch(id) ||
            !seen.add(id) ||
            since == null ||
            (handle != null &&
                (handle is! String || !_ownListHandle.hasMatch(handle))) ||
            (name != null && (name is! String || handle == null))) {
          return null;
        }
        // PostgreSQL keyset uses newest (instant, UUID) first; a row cannot be
        // at or ahead of the supplied cursor, including tied timestamps.
        if (boundary != null &&
            (since.isAfter(boundary.before) ||
                (since.isAtSameMomentAs(boundary.before) &&
                    id.compareTo(boundary.beforeId) >= 0))) {
          return null;
        }
        final scope = muted
            ? switch (item['scope']) {
                'ALL' => MuteScope.all,
                'FEED' => MuteScope.feed,
                'NOTIFICATIONS' => MuteScope.notifications,
                _ => null,
              }
            : null;
        final rawExpiry = muted ? item['expiresAt'] : null;
        final expiry = _ownListTimestamp(rawExpiry);
        // Jackson omits null fields. An omitted expiry is genuinely open-ended,
        // while a present malformed timestamp is not evidence of a permanent mute.
        if (muted &&
            (scope == null ||
                (rawExpiry != null &&
                    (expiry == null || !expiry.isAfter(since))))) {
          return null;
        }
        rows.add(
          OwnListEntry(
            userId: id,
            handle: handle as String?,
            displayName: name as String?,
            since: since,
            scope: scope,
            expiresAt: expiry,
          ),
        );
        boundary = GraphCursor(before: since, beforeId: id);
      }
      return OwnListPage.of(List.unmodifiable(rows), ownListPageSize);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static final _ownListId = RegExp(
    r'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );
  static final _ownListHandle = RegExp(r'^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$');
  static final _ownListUtc = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?Z$',
  );

  static DateTime? _ownListTimestamp(Object? raw) {
    if (raw is! String) return null;
    final parsed = _ownListUtc.firstMatch(raw);
    if (parsed == null) return null;
    final fraction = parsed.group(1) ?? '';
    // The native row is read from PostgreSQL's microsecond timestamp. Never
    // silently truncate true extra precision when returning that row as a cursor.
    if (fraction.length > 6 &&
        fraction.substring(6).contains(RegExp(r'[1-9]'))) {
      return null;
    }
    final date = DateTime.tryParse(raw);
    return date != null &&
            date.toIso8601String().substring(0, 19) == raw.substring(0, 19)
        ? date
        : null;
  }

  /// One page of any of the three, by kind.
  Future<OwnListPage> ownList(
    OwnListKind kind, {
    GraphCursor? after,
    int limit = ownListPageSize,
  }) => switch (kind) {
    OwnListKind.muted => mutedAccounts(after: after, limit: limit),
    OwnListKind.restricted => restrictedAccounts(after: after, limit: limit),
    OwnListKind.closeFriends => closeFriends(after: after, limit: limit),
  };

  /// The page size the own lists are read in; the server caps them at 100.
  static const ownListPageSize = 50;

  // ------------------------------------------------------------------ limits

  Future<void> mute(String targetId) async {
    if (!await _api.postExactSessionNoContent(
      '/api/v1/graph/mutes/${Uri.encodeComponent(targetId)}',
    )) {
      throw _graphActionUnconfirmed();
    }
  }

  Future<void> unmute(String targetId) =>
      _api.delete('/api/v1/graph/mutes/${Uri.encodeComponent(targetId)}');

  /// Restricts an account: their new comments on the caller's posts are held for review (and read as published
  /// to them), their messages go to requests, and they stop seeing the caller's presence. Idempotent.
  ///
  /// There is no read of this state — `RelationshipResponse` omits it on purpose, because an API that reported
  /// a restriction would turn a de-escalation tool into a notification — so a UI offers restrict and
  /// unrestrict as two explicit actions rather than a toggle.
  Future<void> restrict(String targetId) =>
      _api.post('/api/v1/graph/restrictions/${Uri.encodeComponent(targetId)}');

  /// Lifts a restriction. Idempotent: lifting one that was never set is a no-op.
  Future<void> unrestrict(String targetId) => _api.delete(
    '/api/v1/graph/restrictions/${Uri.encodeComponent(targetId)}',
  );

  // ---------------------------------------------------------- muted keywords

  /// The caller's muted words, phrases and hashtags, newest first.
  Future<List<MutedKeyword>?> mutedKeywords() async {
    try {
      var completeJson = false;
      final result = await _api.readExactSession(
        '/api/v1/graph/muted-keywords',
        onHeaders: (headers) {
          final type = headers['content-type'];
          completeJson =
              !headers.containsKey('content-range') &&
              !headers.containsKey('x-next-cursor') &&
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() == 'application/json';
        },
      );
      if (!completeJson || result is! List) return null;
      final words = <MutedKeyword>[];
      final seen = <String>{};
      for (final row in result) {
        if (row is! Map<String, dynamic>) return null;
        final keyword = row['keyword'];
        final wire = row['scope'];
        final created = _mutedKeywordInstant(row['createdAt']);
        final rawExpiry = row['expiresAt'];
        final expiry = _mutedKeywordInstant(rawExpiry);
        if (keyword is! String ||
            keyword.trim().isEmpty ||
            !seen.add(keyword) ||
            wire is! String ||
            !MuteScope.values.any((value) => value.wire == wire) ||
            created == null ||
            (rawExpiry != null &&
                (expiry == null || !expiry.isAfter(created)))) {
          return null;
        }
        words.add(
          MutedKeyword(
            keyword: keyword,
            scope: MuteScope.fromWire(wire),
            createdAt: created,
            expiresAt: expiry,
          ),
        );
      }
      return List.unmodifiable(words);
    } on FormatException {
      return null;
    }
  }

  static final _mutedKeywordUtc = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );

  static DateTime? _mutedKeywordInstant(Object? raw) {
    if (raw is! String || !_mutedKeywordUtc.hasMatch(raw)) return null;
    final parsed = DateTime.tryParse(raw);
    return parsed != null &&
            parsed.toIso8601String().substring(0, 19) == raw.substring(0, 19)
        ? parsed
        : null;
  }

  /// Mutes [keyword] (a word, phrase or `#hashtag`); re-muting replaces its scope and expiry. [days] null is
  /// open-ended. Refused with `VALIDATION_FAILED` on field `keyword` — `REQUIRED`, `TOO_LONG` or `TOO_MANY`
  /// (the per-account cap) — which the caller shows.
  Future<MutedKeyword> muteKeyword(
    String keyword, {
    MuteScope scope = MuteScope.all,
    int? days,
  }) async {
    final json = await _api.post(
      '/api/v1/graph/muted-keywords',
      body: {'keyword': keyword, 'scope': scope.wire, 'days': ?days},
    );
    return MutedKeyword.fromJson(json as Map<String, dynamic>);
  }

  /// Unmutes a keyword. A query parameter, because a phrase or hashtag is awkward in a path.
  Future<bool> unmuteKeyword(String keyword) async {
    try {
      return await _api.deleteExactSessionNoContent(
        '/api/v1/graph/muted-keywords',
        query: {'keyword': keyword},
        requireEmptyBody: true,
      );
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------- interaction limits

  /// Reads the signed-in account's complete native limits view. Null is not OFF.
  Future<InteractionLimits?> interactionLimits() async {
    try {
      var completeJson = false;
      final result = await _api.readExactSession(
        '/api/v1/users/me/interaction-limits',
        fresh: true,
        onHeaders: (headers) {
          final type = headers['content-type'];
          completeJson =
              !headers.containsKey('content-range') &&
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() == 'application/json';
        },
      );
      return completeJson ? _parseInteractionLimits(result) : null;
    } on FormatException {
      return null;
    }
  }

  static InteractionLimits? _parseInteractionLimits(Object? result) {
    if (result is! Map<String, dynamic>) return null;
    final active = result['active'];
    final nonFollowers = result['nonFollowers'];
    final recentFollowers = result['recentFollowers'];
    final wire = result['surfaces'];
    if (active is! bool ||
        nonFollowers is! bool ||
        recentFollowers is! bool ||
        wire is! List) {
      return null;
    }
    if (!active) {
      // The native OFF tuple includes its false flags and empty list. Null
      // timestamps may be omitted by Jackson; absence of other keys is not OFF.
      return wire.isEmpty &&
              !nonFollowers &&
              !recentFollowers &&
              result['enabledAt'] == null &&
              result['expiresAt'] == null
          ? InteractionLimits.off
          : null;
    }

    final enabled = _interactionLimitInstant(result['enabledAt']);
    final expiry = _interactionLimitInstant(result['expiresAt']);
    if (enabled == null ||
        expiry == null ||
        !expiry.isAfter(enabled) ||
        wire.isEmpty ||
        (!nonFollowers && !recentFollowers)) {
      return null;
    }
    final surfaces = <InteractionSurface>{};
    for (final value in wire) {
      final item = value is String ? InteractionSurface.fromWire(value) : null;
      if (item == null || !surfaces.add(item)) return null;
    }
    return InteractionLimits(
      active: true,
      enabledAt: enabled,
      expiresAt: expiry,
      surfaces: surfaces,
      nonFollowers: nonFollowers,
      recentFollowers: recentFollowers,
    );
  }

  static final _interactionLimitUtc = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );

  static DateTime? _interactionLimitInstant(Object? value) {
    if (value is! String || !_interactionLimitUtc.hasMatch(value)) return null;
    final parsed = DateTime.tryParse(value);
    // DateTime also accepts overflows such as February 31. This is a wire
    // consistency test, not a comparison with the client's clock.
    return parsed != null &&
            parsed.toIso8601String().substring(0, 19) == value.substring(0, 19)
        ? parsed
        : null;
  }

  /// Turns limits on or replaces them; the duration runs from now. [surfaces] must not be empty — the server
  /// reads an empty list as "all three", which is not what somebody who unticked everything meant.
  Future<InteractionLimits> setInteractionLimits({
    required int durationDays,
    required Set<InteractionSurface> surfaces,
    required bool nonFollowers,
    required bool recentFollowers,
  }) async {
    if (durationDays < 1 || durationDays > 28 || surfaces.isEmpty) {
      throw const FormatException('Invalid interaction limits request');
    }
    final intended = Set<InteractionSurface>.unmodifiable(surfaces);
    var whole = false;
    final raw = await _api.putExactSession(
      '/api/v1/users/me/interaction-limits',
      body: {
        'durationDays': durationDays,
        'surfaces': [
          for (final surface in InteractionSurface.values)
            if (intended.contains(surface)) surface.wire,
        ],
        'nonFollowers': nonFollowers,
        'recentFollowers': recentFollowers,
      },
      onHeaders: (h) => whole = _wholeFollowRequestJson(h),
    );
    final limits = whole ? _parseInteractionLimits(raw) : null;
    if (limits == null ||
        !limits.active ||
        limits.surfaces.length != intended.length ||
        !limits.surfaces.containsAll(intended) ||
        limits.nonFollowers != nonFollowers ||
        limits.recentFollowers != recentFollowers ||
        limits.expiresAt!.difference(limits.enabledAt!) !=
            Duration(days: durationDays) ||
        raw is! Map<String, dynamic> ||
        _interactionSubmicros(raw['enabledAt'] as String) !=
            _interactionSubmicros(raw['expiresAt'] as String)) {
      throw const FormatException('Unconfirmed interaction limits receipt');
    }
    return limits;
  }

  // Java Instant supports nanoseconds beyond Dart DateTime precision.
  static String _interactionSubmicros(String instant) {
    final dot = instant.indexOf('.');
    return (dot == -1 ? '' : instant.substring(dot + 1, instant.length - 1))
        .padRight(9, '0')
        .substring(6);
  }

  /// Exact empty HTTP204 in this authenticated credential scope only.
  Future<void> clearInteractionLimits() async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/users/me/interaction-limits',
      requireEmptyBody: true,
    )) {
      throw const FormatException('Unconfirmed interaction limits removal');
    }
  }

  /// Blocks an account. Destructive to the follow graph in both directions and **not reversible by
  /// unblocking**, so any UI calling this must confirm first and say so.
  Future<void> block(String targetId) async {
    final generation = _api.sessionGeneration;
    final epoch = _api.credentialEpoch;
    if (!await _api.postExactSessionNoContent(
          '/api/v1/graph/blocks/${Uri.encodeComponent(targetId)}',
        ) ||
        generation != _api.sessionGeneration ||
        epoch != _api.credentialEpoch) {
      throw _graphActionUnconfirmed();
    }
    await _profileStore?.forgetCachedProfile(targetId);
    if (generation != _api.sessionGeneration || epoch != _api.credentialEpoch) {
      throw _graphActionUnconfirmed();
    }
  }

  static ApiException _graphActionUnconfirmed() => ApiException(
    status: 409,
    code: 'GRAPH_ACTION_UNCONFIRMED',
    message: 'The action could not be confirmed. Refresh before retrying.',
  );

  Future<void> unblock(String targetId) =>
      _api.delete('/api/v1/graph/blocks/${Uri.encodeComponent(targetId)}');

  /// The explicit settings action for an entry from the caller's own block list.
  /// Acknowledges this request, not whether it removed a row or changed anyone else's access.
  Future<bool> confirmOwnUnblock(String targetId) async {
    if (!_blockedId.hasMatch(targetId)) return false;
    try {
      return await _api.deleteExactSessionNoContent(
        '/api/v1/graph/blocks/${Uri.encodeComponent(targetId)}',
      );
    } on ApiException {
      return false;
    } on FormatException {
      return false;
    }
  }

  Future<List<BlockedAccount>> blocks({String? cursor, int limit = 30}) async {
    final json = await _api.get(
      '/api/v1/graph/blocks',
      query: {'limit': limit, 'cursor': cursor},
    );
    return _array(json).map(BlockedAccount.fromJson).toList(growable: false);
  }

  /// The authenticated settings list. An invalid or partial snapshot is not an empty list.
  Future<List<BlockedAccount>?> ownBlockedAccounts() async {
    var completeJson = false;
    try {
      final payload = await _api.readExactSession(
        '/api/v1/graph/blocks?limit=30',
        onHeaders: (headers) {
          final mediaType = headers['content-type'];
          completeJson =
              !headers.containsKey('content-range') &&
              mediaType != null &&
              !mediaType.contains(',') &&
              mediaType.split(';').first.trim().toLowerCase() ==
                  'application/json';
        },
      );
      if (!completeJson || payload is! List) return null;
      final seen = <String>{};
      final rows = <BlockedAccount>[];
      for (final item in payload) {
        if (item is! Map<String, dynamic>) return null;
        final id = item['userId'];
        final since = item['since'];
        final blockedAt = since is String ? DateTime.tryParse(since) : null;
        if (id is! String ||
            !_blockedId.hasMatch(id) ||
            !seen.add(id.toLowerCase()) ||
            blockedAt == null) {
          return null;
        }
        // The native own list deliberately carries no profile fields.
        rows.add(BlockedAccount(userId: id, blockedAt: blockedAt));
      }
      return List.unmodifiable(rows);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static final _blockedId = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
    caseSensitive: false,
  );

  // ---------------------------------------------------------------- internals

  Future<List<GraphMember>> _members(
    String path,
    GraphCursor? after,
    int limit,
  ) async {
    final json = await _api.get(
      path,
      query: {'limit': limit, ...?after?.toQuery()},
    );
    return _array(json).map(GraphMember.fromJson).toList(growable: false);
  }

  Future<OwnListPage> _ownList(
    String path,
    GraphCursor? after,
    int limit,
  ) async {
    final json = await _api.get(
      path,
      query: {'limit': limit, ...?after?.toQuery()},
    );
    return OwnListPage.of(
      _array(json)
          .map(OwnListEntry.fromJson)
          .where((entry) => entry.userId.isNotEmpty)
          .toList(growable: false),
      limit,
    );
  }

  Future<int> _count(String path) async {
    try {
      final json = await _api.get(path);
      if (json is Map<String, dynamic>) {
        return (json['count'] as num?)?.toInt() ??
            (json['pending'] as num?)?.toInt() ??
            0;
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
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}

/// Profiles: reading one, editing your own, and batch-hydrating ids into names.
class ProfileService {
  ProfileService(this._api, [this._store, this._viewerId]);

  final NexoraApiClient _api;
  final String? Function()? _viewerId;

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
  Future<({Map<String, dynamic> json, bool fromCache})> byHandleCached(
    String handle,
  ) async {
    final store = _store;
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final profileGeneration = store?.profileGeneration;
    bool viewerRetired() =>
        session != _api.sessionGeneration || viewer != _viewerId?.call();
    bool retired() =>
        viewerRetired() || profileGeneration != store?.profileGeneration;
    ApiException retiredError() => ApiException(
      status: 409,
      code: 'PROFILE_SCOPE_RETIRED',
      message: 'This profile changed. Refresh to try again.',
    );
    try {
      final json = await byHandle(handle);
      if (retired()) throw retiredError();
      if (store != null && viewer != null && json['isSelf'] != true) {
        // Cache only for the viewer who received authorization. Legacy
        // unscoped cache values are never shown to a signed-in account.
        store.writeCachedProfile(handle, json, viewerId: viewer).ignore();
        final id = json['userId'];
        if (id is String && id != handle) {
          store.writeCachedProfile(id, json, viewerId: viewer).ignore();
        }
      }
      return (json: json, fromCache: false);
    } on ApiException catch (error) {
      if (viewerRetired()) rethrow;
      if (store != null && (error.status == 404 || error.status == 403)) {
        // A second concurrent denial still retires its own aliases, even if
        // a different profile has already advanced the invalidation fence.
        await store.forgetCachedProfile(handle);
        rethrow;
      }
      if (retired()) rethrow;
      if (store != null && viewer != null && error.isNetwork) {
        final cached = await store.readCachedProfile(handle, viewerId: viewer);
        if (retired()) throw retiredError();
        if (cached != null) return (json: cached, fromCache: true);
      }
      rethrow;
    }
  }

  static final _profileImageId = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );
  static const _editableText = {
    'displayName',
    'bio',
    'pronouns',
    'locationText',
    'workplace',
    'education',
  };

  static bool _wholeOwnProfile(Map<String, String> headers) {
    final h = {for (final e in headers.entries) e.key.toLowerCase(): e.value};
    final type = h['content-type'];
    return type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json' &&
        !h.containsKey('content-range') &&
        !h.containsKey('x-next-cursor');
  }

  /// The current owner's edit projection is not a permissive cached profile.
  /// Existing legacy link strings can be reviewed/removed rather than made
  /// unreadable by today's validation rules; changed links must satisfy them.
  static Profile _ownReceipt(Object? raw, String owner) {
    if (raw is! Map<String, dynamic> ||
        raw['userId'] != owner ||
        raw['isSelf'] != true ||
        raw['relationshipLabel'] != 'SELF' ||
        raw['handle'] is! String ||
        (raw['handle'] as String).trim().isEmpty ||
        raw['displayName'] is! String ||
        (raw['displayName'] as String).trim().isEmpty ||
        raw['verified'] is! bool ||
        raw['canMessage'] is! bool ||
        raw['showBirthYear'] is! bool ||
        raw['links'] is! List ||
        (raw['links'] as List).length > 5 ||
        (raw['canSchedulePosts'] != null && raw['canSchedulePosts'] is! bool)) {
      throw const FormatException('Unconfirmed own profile');
    }
    for (final key in [..._editableText, 'websiteUrl']) {
      if (raw[key] != null && raw[key] is! String) {
        throw const FormatException('Unconfirmed own profile text');
      }
    }
    final links = raw['links'] as List;
    final urls = <String>{};
    for (final row in links) {
      if (row is! Map<String, dynamic> ||
          row['url'] is! String ||
          (row['url'] as String).trim().isEmpty ||
          !urls.add((row['url'] as String).toLowerCase()) ||
          (row['label'] != null && row['label'] is! String)) {
        throw const FormatException('Unconfirmed own profile links');
      }
    }
    if (raw['websiteUrl'] !=
        (links.isEmpty ? null : (links.first as Map)['url'])) {
      throw const FormatException('Unconfirmed profile website mirror');
    }
    final birthday = raw['birthday'];
    if (birthday != null &&
        (birthday is! Map<String, dynamic> ||
            ProfileBirthday.tryParse(birthday) == null)) {
      throw const FormatException('Unconfirmed own birthday');
    }
    for (final key in ['followerCount', 'followingCount', 'friendCount']) {
      if (raw[key] != null && (raw[key] is! int || (raw[key] as int) < 0)) {
        throw const FormatException('Unconfirmed own profile counts');
      }
    }
    if (raw['joinedAt'] != null &&
        (raw['joinedAt'] is! String ||
            DateTime.tryParse(raw['joinedAt'] as String) == null)) {
      throw const FormatException('Unconfirmed own profile time');
    }
    for (final slot in ['avatar', 'cover']) {
      final id = raw['${slot}MediaId'], image = raw[slot];
      if (id != null && (id is! String || !_profileImageId.hasMatch(id))) {
        throw const FormatException('Unconfirmed own profile image');
      }
      if (image != null &&
          (image is! Map<String, dynamic> || id == null || image['id'] != id)) {
        throw const FormatException('Unconfirmed own profile image projection');
      }
    }
    return Profile.fromJson(raw);
  }

  Future<Profile> ownExact(String owner) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current()) {
      throw const FormatException('Own profile scope unavailable');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/users/me',
      fresh: true,
      onHeaders: (h) => complete = _wholeOwnProfile(h),
    );
    if (!complete || !current()) {
      throw const FormatException('Unconfirmed own profile response');
    }
    return _ownReceipt(raw, owner);
  }

  /// One sparse current-owner PATCH and its exact HTTP 200 self receipt;
  /// neither an unrelated refreshed profile nor a successful transport alone
  /// can confirm the desired fields.
  Future<Profile> updateOwnExact(
    String owner,
    Map<String, Object?> changes,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        changes.isEmpty ||
        changes.keys.any(
          (key) => !{
            ..._editableText,
            'links',
            'showBirthYear',
            'avatarMediaId',
            'coverMediaId',
            'clearAvatar',
            'clearCover',
          }.contains(key),
        )) {
      throw const FormatException('Invalid own profile edit');
    }
    for (final key in _editableText) {
      if (!changes.containsKey(key)) continue;
      final value = changes[key];
      if (value is! String ||
          value != value.trim() ||
          (key == 'displayName' && value.isEmpty)) {
        throw const FormatException('Invalid own profile text');
      }
    }
    if (changes.containsKey('showBirthYear') &&
        changes['showBirthYear'] is! bool) {
      throw const FormatException('Invalid own profile birthday choice');
    }
    List<ProfileLink>? requestedLinks;
    if (changes.containsKey('links')) {
      final raw = changes['links'];
      if (raw is! List || raw.length > 5) {
        throw const FormatException('Invalid own profile links');
      }
      requestedLinks = [];
      for (final row in raw) {
        if (row is! Map ||
            row.keys.any((k) => k != 'url' && k != 'label') ||
            row['url'] is! String ||
            (row['url'] as String).isEmpty ||
            row['url'] != (row['url'] as String).trim() ||
            (row['label'] != null &&
                (row['label'] is! String ||
                    (row['label'] as String).trim().isEmpty ||
                    row['label'] != (row['label'] as String).trim()))) {
          throw const FormatException('Invalid own profile link');
        }
        requestedLinks.add(
          ProfileLink(
            url: row['url'] as String,
            label: row['label'] as String?,
          ),
        );
      }
      if (!ProfileLinkRules.submittable(requestedLinks)) {
        throw const FormatException('Invalid own profile links');
      }
    }
    for (final (idKey, clearKey) in [
      ('avatarMediaId', 'clearAvatar'),
      ('coverMediaId', 'clearCover'),
    ]) {
      if (changes.containsKey(idKey) &&
              (changes[idKey] is! String ||
                  !_profileImageId.hasMatch(changes[idKey] as String) ||
                  changes.containsKey(clearKey)) ||
          (changes.containsKey(clearKey) && changes[clearKey] != true)) {
        throw const FormatException('Invalid own profile image edit');
      }
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/users/me/profile',
      body: changes,
      onHeaders: (h) => complete = _wholeOwnProfile(h),
    );
    if (!complete || !current()) {
      throw const FormatException('Unconfirmed own profile response');
    }
    final profile = _ownReceipt(raw, owner), actual = profile.toJson();
    for (final key in _editableText) {
      if (changes.containsKey(key) &&
          actual[key] != (changes[key] == '' ? null : changes[key])) {
        throw const FormatException('Unconfirmed own profile text receipt');
      }
    }
    if (requestedLinks != null) {
      if (profile.links.length != requestedLinks.length) {
        throw const FormatException('Unconfirmed own profile link receipt');
      }
      for (var i = 0; i < requestedLinks.length; i++) {
        if (profile.links[i].url != requestedLinks[i].url ||
            profile.links[i].label != requestedLinks[i].label) {
          throw const FormatException('Unconfirmed own profile link receipt');
        }
      }
    }
    if (changes.containsKey('showBirthYear') &&
        profile.showBirthYear != changes['showBirthYear']) {
      throw const FormatException('Unconfirmed own profile birthday receipt');
    }
    for (final (idKey, clearKey) in [
      ('avatarMediaId', 'clearAvatar'),
      ('coverMediaId', 'clearCover'),
    ]) {
      if ((changes.containsKey(idKey) && actual[idKey] != changes[idKey]) ||
          (changes[clearKey] == true && actual[idKey] != null)) {
        throw const FormatException('Unconfirmed own profile image receipt');
      }
    }
    return profile;
  }

  /// Writes the caller's own profile: `PATCH /users/me/profile`.
  ///
  /// An absent field is left alone and an empty string clears it. [avatarMediaId] / [coverMediaId] are
  /// assets the caller uploaded through the media pipeline; the server checks they are the caller's own
  /// images and not attached elsewhere, and refuses with `UNAVAILABLE` otherwise. [clearAvatar] /
  /// [clearCover] remove the image and win over an id sent alongside, so the two are never combined here.
  /// [displayName] is stripped and checked by the server (non-blank, at most `displayNameMaxChars` code
  /// points, no invisible or bidi-control characters), refusing on field `displayName` with `BLANK`,
  /// `TOO_LONG` or `INVALID_CHARACTERS`; there is no clearing it. The handle has its own route ([changeHandle]).
  Future<Map<String, dynamic>> updateOwn({
    String? displayName,
    String? avatarMediaId,
    String? coverMediaId,
    bool clearAvatar = false,
    bool clearCover = false,
    String? bio,
    String? pronouns,
    String? locationText,
    String? websiteUrl,
    String? workplace,
    String? education,
    List<Map<String, String>>? links,
    bool? showBirthYear,
  }) async {
    // [links] (V1074, at most five, in order) replaces the whole list, and the server then ignores
    // `websiteUrl` — so the two are never sent together. An empty list clears. The server refuses on
    // `links` / `TOO_MANY` or `links[i].url` / `REQUIRED`, `INVALID_URL`, `DUPLICATE`, and
    // `links[i].label` / `TOO_LONG`, `INVALID_CHARACTERS`. [showBirthYear] is whether a visible birthday
    // includes the year; who may see it is the privacy setting `privacy.profile.birthday_visibility`.
    final json = await _api.patch(
      '/api/v1/users/me/profile',
      body: {
        if (clearAvatar)
          'clearAvatar': true
        else
          'avatarMediaId': ?avatarMediaId,
        if (clearCover) 'clearCover': true else 'coverMediaId': ?coverMediaId,
        'displayName': ?displayName,
        'bio': ?bio,
        'pronouns': ?pronouns,
        'locationText': ?locationText,
        if (links != null) 'links': links else 'websiteUrl': ?websiteUrl,
        'workplace': ?workplace,
        'education': ?education,
        'showBirthYear': ?showBirthYear,
      },
    );
    return json as Map<String, dynamic>;
  }

  // --------------------------------------------------------------- interests

  /// The topics an account may choose, in display order. Anonymous-readable and static.
  Future<List<InterestTopic>> interestVocabulary() async {
    final json = await _api.get('/api/v1/interests');
    final list =
        (json is List ? json : const [])
            .whereType<Map<String, dynamic>>()
            .map(InterestTopic.fromJson)
            .where((topic) => topic.key.isNotEmpty)
            .toList()
          ..sort((a, b) => a.sortOrder.compareTo(b.sortOrder));
    return list;
  }

  /// The caller's own interests. Visible to nobody else.
  Future<MyInterests> myInterests() async {
    final json = await _api.get('/api/v1/users/me/interests');
    return MyInterests.fromJson(json as Map<String, dynamic>);
  }

  /// Replaces the caller's interests with exactly [keys]. An empty set clears them; an unknown key refuses the
  /// whole request (`UNKNOWN_INTEREST`), and more than the cap is `TOO_MANY`.
  Future<MyInterests> replaceInterests(Iterable<String> keys) async {
    final json = await _api.put(
      '/api/v1/users/me/interests',
      body: {'keys': keys.toList()},
    );
    return MyInterests.fromJson(json as Map<String, dynamic>);
  }

  Future<List<InterestTopic>> interestVocabularyExact(String owner) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current()) throw const FormatException('Interest scope unavailable');
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/interests',
      fresh: true,
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() || !whole) {
      throw const FormatException('Unconfirmed interest vocabulary');
    }
    return InterestTopic.exactList(raw);
  }

  Future<MyInterests> myInterestsExact(
    String owner,
    List<InterestTopic> vocabulary,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current()) throw const FormatException('Interest scope unavailable');
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/users/me/interests',
      fresh: true,
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() || !whole) {
      throw const FormatException('Unconfirmed own interests');
    }
    return MyInterests.exact(raw, vocabulary);
  }

  /// Whole explicit replacement; extra authorized active rows may remain, so
  /// return the actual current receipt instead of calling those removals done.
  Future<MyInterests> replaceInterestsExact(
    String owner,
    List<InterestTopic> vocabulary,
    Set<String> requested,
    int maxInterests,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        maxInterests < 1 ||
        maxInterests > 60 ||
        requested.length > maxInterests ||
        !vocabulary.map((topic) => topic.key).toSet().containsAll(requested)) {
      throw const FormatException('Interest selection unavailable');
    }
    var whole = false;
    final raw = await _api.putExactSession(
      '/api/v1/users/me/interests',
      body: {
        'keys': [
          for (final topic in vocabulary)
            if (requested.contains(topic.key)) topic.key,
        ],
      },
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() || !whole) {
      throw const FormatException('Unconfirmed interest replacement');
    }
    final receipt = MyInterests.exact(raw, vocabulary);
    if (!receipt.keys.containsAll(requested)) {
      throw const FormatException('Unconfirmed requested interests');
    }
    return receipt;
  }

  // ------------------------------------------------------------------ handle

  /// A fresh availability reply for the current request/credential owner only.
  Future<HandleAvailability> handleAvailabilityExact(
    String owner,
    String handle,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() || !isCanonicalHandle(handle)) {
      throw const FormatException('Handle scope unavailable');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/users/handles/${Uri.encodeComponent(handle)}/availability',
      fresh: true,
      onHeaders: (h) => complete = _wholeOwnProfile(h),
    );
    if (!complete || !current()) {
      throw const FormatException('Unconfirmed handle availability');
    }
    return HandleAvailability.exact(raw, handle);
  }

  /// One exact HTTP 200 handle mutation. No automatic replay or auth refresh.
  Future<HandleChanged> changeHandleExact(
    String owner,
    String previous,
    String handle,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        previous.isEmpty ||
        previous == handle ||
        !isCanonicalHandle(handle)) {
      throw const FormatException('Handle scope unavailable');
    }
    var complete = false;
    final raw = await _api.patchExactSession(
      '/api/v1/users/me/handle',
      body: {'handle': handle},
      onHeaders: (h) => complete = _wholeOwnProfile(h),
    );
    if (!complete || !current()) {
      throw const FormatException('Unconfirmed handle change');
    }
    return HandleChanged.exact(raw, owner, previous, handle);
  }

  /// Whether the signed-in account could change to [handle]. Rate limited (30/hour), so callers debounce.
  Future<HandleAvailability> handleAvailability(String handle) async {
    final json = await _api.get(
      '/api/v1/users/handles/${Uri.encodeComponent(handle)}/availability',
    );
    return HandleAvailability.fromJson(json as Map<String, dynamic>);
  }

  /// Changes the signed-in account's handle: `PATCH /users/me/handle`.
  ///
  /// Registration's rules plus a cooldown between changes (`422 CONTACT_CHANGE_TOO_SOON`) and a 30-day hold
  /// on the handle left behind. Audited, and the account receives a security alert.
  Future<HandleChanged> changeHandle(String handle) async {
    final json = await _api.patch(
      '/api/v1/users/me/handle',
      body: {'handle': handle},
    );
    return HandleChanged.fromJson(json as Map<String, dynamic>);
  }

  /// Resolves up to 100 user ids to display names in one call.
  ///
  /// **Ids the viewer may not see are absent from the answer**, so this returns a map rather than a
  /// list: a positional match against the request would silently shift every name by one as soon as a
  /// single id was withheld. Over-100 requests are refused by the server rather than truncated, so they
  /// are chunked here.
  Future<Map<String, UserSummary>> summaries(Iterable<String> userIds) async {
    final unique = userIds
        .where((id) => id.isNotEmpty)
        .toSet()
        .toList(growable: false);
    if (unique.isEmpty) return const {};

    final result = <String, UserSummary>{};
    for (var start = 0; start < unique.length; start += 100) {
      final chunk = unique.sublist(
        start,
        (start + 100).clamp(0, unique.length),
      );
      try {
        final json = await _api.get(
          '/api/v1/users/summaries',
          query: {'ids': chunk},
        );
        result.addAll(UserSummary.indexById(json));
      } catch (_) {
        // A chunk that fails leaves those ids unresolved, which the UI already renders as unavailable.
        // Failing the whole hydration would blank names that were fetched successfully.
      }
    }
    return result;
  }

  /// Exact current owner resolution of a route handle; no profile cache
  /// or guessed target on an unavailable result.
  Future<String> graphTargetIdExact(String owner, String handle) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() || !SocialService._ownListHandle.hasMatch(handle)) {
      throw const FormatException('Graph target unavailable');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/users/${Uri.encodeComponent(handle)}',
      fresh: true,
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() ||
        !whole ||
        raw is! Map<String, dynamic> ||
        raw['userId'] is! String ||
        !SocialService._ownListId.hasMatch(raw['userId'] as String) ||
        raw['handle'] != handle ||
        raw['isSelf'] is! bool ||
        raw['isSelf'] != (raw['userId'] == owner)) {
      throw const FormatException('Unconfirmed graph target');
    }
    return raw['userId'] as String;
  }

  /// Whole current bounded summary response, omitted IDs remain withheld.
  Future<Map<String, UserSummary>> graphSummariesExact(
    String owner,
    Set<String> users,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        users.length > 100 ||
        !users.every(SocialService._ownListId.hasMatch)) {
      throw const FormatException('Graph summaries unavailable');
    }
    if (users.isEmpty) return const {};
    final uri = Uri(
      path: '/api/v1/users/summaries',
      queryParameters: {'ids': users.toList(growable: false)},
    );
    var whole = false;
    final raw = await _api.readExactSession(
      uri.toString(),
      fresh: true,
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() || !whole || raw is! List || raw.length > users.length) {
      throw const FormatException('Unconfirmed graph summaries');
    }
    final result = <String, UserSummary>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid graph summary');
      }
      final id = row['userId'],
          handle = row['handle'],
          name = row['displayName'],
          avatar = row['avatarMediaId'];
      if (id is! String ||
          !users.contains(id) ||
          result.containsKey(id) ||
          handle is! String ||
          !SocialService._ownListHandle.hasMatch(handle) ||
          (name != null && name is! String) ||
          row['verified'] is! bool ||
          (avatar != null &&
              (avatar is! String || !_profileImageId.hasMatch(avatar)))) {
        throw const FormatException('Invalid graph summary');
      }
      result[id] = UserSummary.fromJson(row);
    }
    return Map.unmodifiable(result);
  }

  /// Exact current-owner hydration of a bounded authorized people suggestion
  /// window. An omitted UUID stays omitted, never a guessed identity.
  Future<Map<String, UserSummary>> recommendationSummariesExact(
    String owner,
    Set<String> users,
  ) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        owner.isNotEmpty &&
        _viewerId?.call() == owner &&
        _api.hasSession &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch;
    if (!current() ||
        users.length > 12 ||
        users.contains(owner) ||
        !users.every(SocialService._ownListId.hasMatch)) {
      throw const FormatException('People suggestions unavailable');
    }
    if (users.isEmpty) return const {};
    final uri = Uri(
      path: '/api/v1/users/summaries',
      queryParameters: {'ids': users.toList(growable: false)},
    );
    var whole = false;
    final raw = await _api.readExactSession(
      uri.toString(),
      fresh: true,
      onHeaders: (h) => whole = _wholeOwnProfile(h),
    );
    if (!current() || !whole || raw is! List || raw.length > users.length) {
      throw const FormatException('Unconfirmed people suggestions');
    }
    final result = <String, UserSummary>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid people suggestion');
      }
      final id = row['userId'],
          handle = row['handle'],
          name = row['displayName'],
          avatar = row['avatarMediaId'];
      if (id is! String ||
          !users.contains(id) ||
          result.containsKey(id) ||
          handle is! String ||
          !SocialService._ownListHandle.hasMatch(handle) ||
          (name != null && name is! String) ||
          row['verified'] is! bool ||
          (avatar != null &&
              (avatar is! String || !_profileImageId.hasMatch(avatar)))) {
        throw const FormatException('Invalid people suggestion');
      }
      result[id] = UserSummary.fromJson(row);
    }
    return Map.unmodifiable(result);
  }

  /// One bounded, privacy-filtered hydrate of a verified follow inbox window.
  /// Nothing omitted by native authorization is looked up through another route.
  Future<Map<String, UserSummary>?> followInboxSummaries(
    Set<String> users,
  ) async {
    if (users.isEmpty ||
        users.length > 30 ||
        !users.every(SocialService._ownListId.hasMatch)) {
      return null;
    }
    final uri = Uri(
      path: '/api/v1/users/summaries',
      queryParameters: {'ids': users.toList(growable: false)},
    );
    try {
      var whole = false;
      final body = await _api.readExactSession(
        uri.toString(),
        onHeaders: (headers) =>
            whole = SocialService._wholeFollowRequestJson(headers),
      );
      if (!whole || body is! List || body.length > users.length) return null;
      final result = <String, UserSummary>{};
      for (final row in body) {
        if (row is! Map<String, dynamic>) return null;
        final id = row['userId'];
        final handle = row['handle'];
        final name = row['displayName'];
        if (id is! String ||
            !users.contains(id) ||
            result.containsKey(id) ||
            handle is! String ||
            !SocialService._ownListHandle.hasMatch(handle) ||
            (name != null && name is! String)) {
          return null;
        }
        result[id] = UserSummary(
          userId: id,
          handle: handle,
          displayName: name as String?,
          verified: false,
        );
      }
      return Map.unmodifiable(result);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  /// Whether a handle is free, for the onboarding picker.
  Future<bool> handleAvailable(String handle) async {
    final json = await _api.get(
      '/api/v1/auth/handle-available',
      query: {'handle': handle},
    );
    if (json is Map<String, dynamic>) {
      return json['available'] as bool? ?? false;
    }
    return false;
  }
}
