/// The minimum needed to render an account in a list — the API's `ProfileSummaryView`.
///
/// Hydrated in batches through `GET /users/summaries?ids=`, which every surface that receives bare user
/// ids uses (notifications, reaction actors, message receipts, member rosters).
///
/// **An id the viewer may not see is absent from the response**, not returned as a tombstone. So the
/// answer is routinely shorter than the request, and a caller must render an unresolved id as
/// unavailable rather than assuming a positional match with what it asked for. That is why lookups here
/// go through a map keyed by id and never by list index.
class UserSummary {
  const UserSummary({
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    required this.verified,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final bool verified;

  /// The best human label, falling back through display name, handle, then a neutral stub.
  ///
  /// "Someone" rather than the raw id: an id is meaningless to a reader and leaks a database key into
  /// the interface. It appears when an account has no display name and a hidden handle.
  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null && handle!.isNotEmpty ? '@$handle' : 'Someone');

  factory UserSummary.fromJson(Map<String, dynamic> json) => UserSummary(
    userId: json['userId'] as String,
    handle: json['handle'] as String?,
    displayName: json['displayName'] as String?,
    avatarMediaId: json['avatarMediaId'] as String?,
    verified: json['verified'] as bool? ?? false,
  );

  static Map<String, UserSummary> indexById(Object? json) {
    final result = <String, UserSummary>{};
    for (final entry in (json as List<dynamic>? ?? const [])) {
      if (entry is Map<String, dynamic>) {
        final summary = UserSummary.fromJson(entry);
        result[summary.userId] = summary;
      }
    }
    return result;
  }
}

/// One row of a follower, following or friends list — `GraphMemberView` (`{userId, handle, displayName, since}`)
/// or `FriendView` (`{userId, since}`, which the screen hydrates through `/users/summaries`).
///
/// [since] is half of the keyset cursor: the next page is `before=<last since>&beforeId=<last userId>`.
class GraphMember {
  const GraphMember({required this.person, this.since});

  final UserSummary person;
  final DateTime? since;

  /// The cursor that continues after this row, or null when the server sent no timestamp to key on.
  GraphCursor? get cursor {
    final at = since;
    return at == null ? null : GraphCursor(before: at, beforeId: person.userId);
  }

  factory GraphMember.fromJson(Map<String, dynamic> json) => GraphMember(
    person: UserSummary.fromJson(json),
    since: json['since'] is String
        ? DateTime.tryParse(json['since'] as String)
        : null,
  );
}

/// The `before` + `beforeId` keyset the graph lists page on. `before` alone would skip a row sharing the
/// boundary timestamp; `beforeId` closes that.
class GraphCursor {
  const GraphCursor({required this.before, required this.beforeId});

  final DateTime before;
  final String beforeId;

  Map<String, Object?> toQuery() => {
    'before': before.toUtc().toIso8601String(),
    'beforeId': beforeId,
  };
}

/// Exact native graph continuation retains all server Instant digits;
/// Dart DateTime alone truncates nanoseconds and can shift the boundary.
typedef ExactGraphKey = ({String before, String beforeId});

/// The viewer's relationship with another account — the API's answer to
/// `GET /graph/relationship/{targetId}`.
///
/// Notice what is **not** here: whether the viewer has blocked the target, or been blocked by them. The
/// server does not report a block through this endpoint, because a bidirectional block makes the target
/// answer `404` on every surface — so "blocked" is not a state the profile screen renders, it is the
/// reason the profile screen has nothing to render. The block list is its own endpoint for the viewer's
/// own blocks.
/// The exact result of creating a follow edge. A request awaiting approval
/// is not an active follow and must not increment active-follow UI or analytics.
enum FollowOutcome { following, pending }

enum FriendRequestOutcome { pending, accepted }

class Relationship {
  const Relationship({
    required this.following,
    this.followPending,
    this.friendRequestPending,
    this.outgoingFriendRequestId,
    required this.followedBy,
    required this.friends,
    required this.closeFriend,
    required this.muted,
  });

  final bool following;
  // Only the viewer’s own live outgoing request. Null is an older or unknown response.
  final bool? followPending;
  // Own live outgoing pending request only. Null indicates an unknown legacy receipt.
  final bool? friendRequestPending;
  final String? outgoingFriendRequestId;
  final bool followedBy;
  final bool friends;
  final bool closeFriend;
  final bool muted;

  bool get mutualFollow => following && followedBy;

  factory Relationship.fromJson(Map<String, dynamic> json) {
    final following = json['following'];
    final pending = json['followPending'];
    final friendPending = json['friendRequestPending'];
    final requestId = json['outgoingFriendRequestId'];
    final isFriend = json['friends'];
    final uuid = RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
    if ((friendPending != null &&
            (friendPending is! bool || isFriend is! bool)) ||
        (requestId != null &&
            (requestId is! String || !uuid.hasMatch(requestId))) ||
        (friendPending == true && (requestId == null || isFriend != false)) ||
        (friendPending != true && requestId != null) ||
        (friendPending == false &&
            !json.containsKey('outgoingFriendRequestId'))) {
      throw const FormatException('Unconfirmed friend relationship.');
    }
    if (following is! bool ||
        (pending != null && pending is! bool) ||
        (following && pending == true)) {
      throw const FormatException('Unconfirmed follow relationship.');
    }
    return Relationship(
      following: following,
      followPending: pending as bool?,
      friendRequestPending: friendPending as bool?,
      outgoingFriendRequestId: requestId as String?,
      followedBy: json['followedBy'] as bool? ?? false,
      friends: json['friends'] as bool? ?? false,
      closeFriend: json['closeFriend'] as bool? ?? false,
      muted: json['muted'] as bool? ?? false,
    );
  }

  Relationship copyWith({
    bool? following,
    bool? followPending,
    bool? followedBy,
    bool? friends,
    bool? closeFriend,
    bool? muted,
  }) => Relationship(
    following: following ?? this.following,
    followPending: followPending ?? this.followPending,
    friendRequestPending: friendRequestPending,
    outgoingFriendRequestId: outgoingFriendRequestId,
    followedBy: followedBy ?? this.followedBy,
    friends: friends ?? this.friends,
    closeFriend: closeFriend ?? this.closeFriend,
    muted: muted ?? this.muted,
  );
}

/// An incoming or outgoing friend request.
class FriendRequest {
  const FriendRequest({
    required this.requestId,
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.createdAt,
    this.note,
  });

  final String requestId;
  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final DateTime? createdAt;
  final String? note;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null && handle!.isNotEmpty ? '@$handle' : 'Someone');

  factory FriendRequest.fromJson(Map<String, dynamic> json) => FriendRequest(
    // The server names this differently across the incoming and outgoing projections; both are
    // accepted rather than making the caller pick, because a wrong guess here produces an accept
    // button wired to an empty id, which fails as a 404 that looks like a server fault.
    requestId: (json['requestId'] ?? json['id'] ?? '') as String,
    userId:
        (json['userId'] ?? json['requesterId'] ?? json['addresseeId'] ?? '')
            as String,
    handle: json['handle'] as String?,
    displayName: json['displayName'] as String?,
    avatarMediaId: json['avatarMediaId'] as String?,
    createdAt: _date(json['createdAt']),
    note: json['message'] as String?,
  );
}

/// A pending follow request, for accounts that require approval.
class FollowRequest {
  const FollowRequest({
    required this.followId,
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.createdAt,
  });

  final String followId;
  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final DateTime? createdAt;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null && handle!.isNotEmpty ? '@$handle' : 'Someone');

  factory FollowRequest.fromJson(Map<String, dynamic> json) => FollowRequest(
    followId: (json['followId'] ?? json['id'] ?? '') as String,
    userId: (json['userId'] ?? json['followerId'] ?? '') as String,
    handle: json['handle'] as String?,
    displayName: json['displayName'] as String?,
    avatarMediaId: json['avatarMediaId'] as String?,
    createdAt: _date(json['createdAt']),
  );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
