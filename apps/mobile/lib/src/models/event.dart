/// An event — the API's `EventView`.
///
/// Two fields deserve care from any client.
///
/// **[onlineUrl] is withheld by the server** from anybody who is not a manager and has not answered
/// `GOING`. So the joining link is rendered from the server's response and never from optimistic local
/// state: a client that flips its own RSVP to `GOING` and then shows a link it already had in memory
/// leaks it. Withdrawing an RSVP has to make the link disappear, which only works if the value came
/// from the reloaded response.
///
/// **Coordinates are rounded server-side to three decimal places** (~110 m). "Where I will be at 8pm on
/// Friday" is the most sensitive thing a social product publishes, so the client displays what it is
/// given and does not attempt to recover precision.
class Event {
  const Event({
    required this.id,
    required this.title,
    this.description,
    required this.hostId,
    this.hostHandle,
    this.hostDisplayName,
    this.hostAvatarMediaId,
    required this.startsAt,
    this.endsAt,
    this.timezone,
    required this.online,
    this.onlineUrl,
    this.locationName,
    this.locationLat,
    this.locationLon,
    required this.visibility,
    required this.state,
    this.viewerRsvp,
    required this.viewerInvited,
    required this.goingCount,
    required this.interestedCount,
    required this.canManage,
    this.communityId,
    this.pageId,
    this.coverMediaId,
    this.cancelReason,
    required this.cohostIds,
    this.createdAt,
  });

  final String id;
  final String title;
  final String? description;
  final String hostId;
  final String? hostHandle;
  final String? hostDisplayName;
  final String? hostAvatarMediaId;
  final DateTime startsAt;
  final DateTime? endsAt;
  final String? timezone;
  final bool online;

  /// Present only when the server decided this viewer may have it.
  final String? onlineUrl;
  final String? locationName;
  final double? locationLat;
  final double? locationLon;

  /// `PUBLIC` | `FOLLOWERS` | `FRIENDS` | `COMMUNITY` | `PRIVATE` | `PAGE`.
  final String visibility;

  /// `SCHEDULED` | `CANCELLED` | `COMPLETED`.
  final String state;

  /// `GOING` | `INTERESTED` | `NOT_GOING`, or null when the viewer has not answered.
  final String? viewerRsvp;
  final bool viewerInvited;
  final int goingCount;
  final int interestedCount;
  final bool canManage;
  final String? communityId;
  final String? pageId;
  final String? coverMediaId;
  final String? cancelReason;
  final List<String> cohostIds;
  final DateTime? createdAt;

  bool get isCancelled => state == 'CANCELLED';
  bool get isGoing => viewerRsvp == 'GOING';

  /// Whether this viewer may post in the event's discussion — the server's `EventDiscussionStanding`, derived
  /// from this view as `EventDiscussionController` documents: a host or co-host always; otherwise somebody
  /// invited or who answered `GOING` / `INTERESTED`, and nobody but the hosts once the event is cancelled.
  bool get canDiscuss =>
      canManage ||
      (!isCancelled && (viewerInvited || viewerRsvp == 'GOING' || viewerRsvp == 'INTERESTED'));
  // The server owns completion; a scheduled event with no end is not over
  // merely because its start time arrived.
  bool get hasEnded => state == 'COMPLETED' || state == 'ENDED';

  /// Whether the joining link is available to this viewer, which is a question about the response and
  /// not about the RSVP.
  static bool safeOnlineUrl(String? raw) {
    if (raw==null || raw.isEmpty || raw.length>500 ||
        RegExp(r'[\x00-\x20\x7f]').hasMatch(raw)) {
      return false;
    }
    final url=Uri.tryParse(raw);
    return url!=null && (url.scheme=='https' || url.scheme=='http') &&
        url.host.isNotEmpty && url.userInfo.isEmpty;
  }

  bool get hasJoinLink => online && state=='SCHEDULED' &&
      (canManage || isGoing) && safeOnlineUrl(onlineUrl);

  String get hostTitle => (hostDisplayName != null && hostDisplayName!.isNotEmpty)
      ? hostDisplayName!
      : (hostHandle != null ? '@$hostHandle' : 'Someone');

  factory Event.fromJson(Map<String, dynamic> json) => Event(
        id: json['id'] as String,
        title: json['title'] as String? ?? '',
        description: json['description'] as String?,
        hostId: json['hostId'] as String? ?? '',
        hostHandle: json['hostHandle'] as String?,
        hostDisplayName: json['hostDisplayName'] as String?,
        hostAvatarMediaId: json['hostAvatarMediaId'] as String?,
        startsAt: _date(json['startsAt']) ?? DateTime.now(),
        endsAt: _date(json['endsAt']),
        timezone: json['timezone'] as String?,
        online: json['online'] as bool? ?? false,
        onlineUrl: json['onlineUrl'] as String?,
        locationName: json['locationName'] as String?,
        locationLat: (json['locationLat'] as num?)?.toDouble(),
        locationLon: (json['locationLon'] as num?)?.toDouble(),
        visibility: json['visibility'] as String? ?? 'PUBLIC',
        state: json['state'] as String? ?? 'SCHEDULED',
        viewerRsvp: json['viewerRsvp'] as String?,
        viewerInvited: json['viewerInvited'] as bool? ?? false,
        goingCount: (json['goingCount'] as num?)?.toInt() ?? 0,
        interestedCount: (json['interestedCount'] as num?)?.toInt() ?? 0,
        canManage: json['canManage'] as bool? ?? false,
        communityId: json['communityId'] as String?,
        pageId: json['pageId'] as String?,
        coverMediaId: json['coverMediaId'] as String?,
        cancelReason: json['cancelReason'] as String?,
        cohostIds: (json['cohostIds'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(growable: false),
        createdAt: _date(json['createdAt']),
      );
}

/// Somebody's answer to an event.
class EventAttendee {
  const EventAttendee({
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    required this.rsvp,
    this.respondedAt,
    this.invited = false,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  /// `GOING` | `INTERESTED` | `NOT_GOING`, from the view's `status`.
  final String rsvp;
  final DateTime? respondedAt;

  /// Whether the host or a co-host invited them, as opposed to them finding the event.
  final bool invited;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null ? '@$handle' : 'Someone');

  factory EventAttendee.fromJson(Map<String, dynamic> json) => EventAttendee(
        userId: json['userId'] as String? ?? '',
        handle: json['handle'] as String?,
        displayName: json['displayName'] as String?,
        avatarMediaId: json['avatarMediaId'] as String?,
        // `status` is what `EventAttendeeView` sends. This read `rsvp`, which never exists, so every attendee
        // rendered as INTERESTED whatever they had answered.
        rsvp: json['status'] as String? ?? json['rsvp'] as String? ?? 'INTERESTED',
        respondedAt: _date(json['respondedAt']),
        invited: json['invited'] as bool? ?? false,
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
