/// A community — the API's `CommunityView`. A group *is* a community; there is no separate concept.
///
/// The three visibilities behave differently on purpose, and a client that flattens them causes real
/// harm:
///
///  - `PUBLIC` — readable by anybody, discoverable.
///  - `RESTRICTED` — publishes its name, description and rules so its own join button is findable, and
///    refuses its roster and announcements with `403`.
///  - `PRIVATE` — answers `404` to a non-member, by id **and** by slug, with the same error code as a
///    slug that was never registered. A `403` there would confirm that a private support group exists,
///    which for its members is the entire harm.
///
/// So [canRead] is the server's answer and the client renders from it. It must never infer readability
/// from [visibility] itself.
class Community {
  const Community({
    required this.id,
    required this.slug,
    required this.name,
    this.description,
    required this.visibility,
    this.category,
    required this.memberCount,
    required this.postCount,
    required this.ownerId,
    this.viewerRole,
    required this.viewerBanned,
    required this.viewerRequestPending,
    required this.approvalRequired,
    required this.postApprovalRequired,
    required this.memberInviteEnabled,
    required this.canRead,
    required this.quarantined,
    this.avatarMediaId,
    this.coverMediaId,
    this.createdAt,
    this.quarantineNotice,
    this.quarantineNoticeUnavailable = false,
  });

  final String id;
  final String slug;
  final String name;
  final String? description;

  /// `PUBLIC` | `RESTRICTED` | `PRIVATE`.
  final String visibility;
  final String? category;
  final int memberCount;
  final int postCount;
  final String ownerId;

  /// `OWNER` | `ADMIN` | `MODERATOR` | `MEMBER`, or null when the viewer is not a member.
  final String? viewerRole;
  final bool viewerBanned;
  final bool viewerRequestPending;
  final bool approvalRequired;
  final bool postApprovalRequired;
  final bool memberInviteEnabled;

  /// Whether this viewer may read the community's content. Server-decided.
  final bool canRead;
  final bool quarantined;
  final CommunityQuarantineNotice? quarantineNotice;
  final bool quarantineNoticeUnavailable;
  final String? avatarMediaId;
  final String? coverMediaId;
  final DateTime? createdAt;

  bool get isMember => viewerRole != null;
  bool get isOwner => viewerRole == 'OWNER';

  /// Whether the viewer may act on other members. The ladder is strict: no role outranks itself, which
  /// is what stops two moderators evicting each other.
  bool get canModerate =>
      viewerRole == 'OWNER' ||
      viewerRole == 'ADMIN' ||
      viewerRole == 'MODERATOR';

  bool get canAdminister => viewerRole == 'OWNER' || viewerRole == 'ADMIN';

  /// Whether joining will produce a pending request rather than immediate membership.
  bool get joinNeedsApproval => approvalRequired || visibility == 'PRIVATE';

  factory Community.fromJson(Map<String, dynamic> json) {
    // Only an explicitly readable, active, nonbanned member may see the optional public notice.
    final eligible =
        json['quarantined'] == true &&
        json['canRead'] == true &&
        json['viewerBanned'] == false &&
        const {'MEMBER', 'MODERATOR', 'OWNER'}.contains(json['viewerRole']);
    CommunityQuarantineNotice? notice;
    var unavailable = false;
    if (eligible && json['quarantineNotice'] != null) {
      try {
        notice = CommunityQuarantineNotice.fromExact(json['quarantineNotice']);
      } on FormatException {
        unavailable = true;
      }
    }
    return Community(
      id: json['id'] as String,
      slug: json['slug'] as String? ?? '',
      name: json['name'] as String? ?? '',
      description: json['description'] as String?,
      visibility: json['visibility'] as String? ?? 'PUBLIC',
      category: json['category'] as String?,
      memberCount: (json['memberCount'] as num?)?.toInt() ?? 0,
      postCount: (json['postCount'] as num?)?.toInt() ?? 0,
      ownerId: json['ownerId'] as String? ?? '',
      viewerRole: json['viewerRole'] as String?,
      viewerBanned: json['viewerBanned'] as bool? ?? false,
      viewerRequestPending: json['viewerRequestPending'] as bool? ?? false,
      approvalRequired: json['approvalRequired'] as bool? ?? false,
      postApprovalRequired: json['postApprovalRequired'] as bool? ?? false,
      memberInviteEnabled: json['memberInviteEnabled'] as bool? ?? false,
      canRead: json['canRead'] as bool? ?? false,
      quarantined: json['quarantined'] as bool? ?? false,
      avatarMediaId: json['avatarMediaId'] as String?,
      coverMediaId: json['coverMediaId'] as String?,
      createdAt: _date(json['createdAt']),
      quarantineNotice: notice,
      quarantineNoticeUnavailable: unavailable,
    );
  }
}

enum CommunityJoinState { joined, requested }

/// Exact server admission outcome. A pending request is not membership.
class CommunityJoinOutcome {
  const CommunityJoinOutcome({
    required this.state,
    this.community,
    this.requestId,
  });
  final CommunityJoinState state;
  final Community? community;
  final String? requestId;
}

/// Member-readable public quarantine notice, not internal moderation rationale.
class CommunityQuarantineNotice {
  const CommunityQuarantineNotice({
    required this.reasonCode,
    required this.expiresAt,
  });
  final String reasonCode;
  final DateTime expiresAt;
  static const reasonCodes = {
    'CHILD_SAFETY',
    'TERRORISM_OR_VIOLENT_EXTREMISM',
    'NON_CONSENSUAL_INTIMATE_IMAGERY',
    'VIOLENT_THREAT',
    'HUMAN_EXPLOITATION',
    'SELF_HARM_OR_SUICIDE',
    'UNDERAGE_USER',
    'HATE_SPEECH',
    'HARASSMENT_OR_BULLYING',
    'GRAPHIC_VIOLENCE',
    'SEXUAL_SOLICITATION',
    'MALWARE_OR_PHISHING_LINK',
    'SCAM_OR_FRAUD',
    'PRIVACY_VIOLATION',
    'ACCOUNT_COMPROMISED',
    'COORDINATED_INAUTHENTIC_BEHAVIOUR',
    'HARASSMENT_BRIGADING',
    'HARASSMENT_BLOCK_EVASION',
    'LEGAL_REMOVAL_REQUEST',
    'ADULT_SEXUAL_CONTENT',
    'REGULATED_GOODS',
    'IMPERSONATION',
    'ANIMAL_ABUSE',
    'EATING_DISORDER_PROMOTION',
    'MISINFORMATION_HARMFUL',
    'CIVIC_INTEGRITY',
    'PLATFORM_MANIPULATION',
    'INTELLECTUAL_PROPERTY',
    'SPAM',
    'FAKE_ENGAGEMENT',
    'SOMETHING_ELSE',
    'OFF_TOPIC_OR_COMMUNITY_RULE',
  };
  static CommunityQuarantineNotice fromExact(Object? raw) {
    if (raw is! Map<String, dynamic> ||
        !reasonCodes.contains(raw['reasonCode']) ||
        raw['expiresAt'] is! String) {
      throw const FormatException('Unconfirmed community quarantine notice');
    }
    final time = raw['expiresAt'] as String;
    if (RegExp(
          r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
        ).firstMatch(time)?.end !=
        time.length) {
      throw const FormatException('Unconfirmed quarantine expiry');
    }
    final parsed = DateTime.tryParse(time);
    if (parsed == null ||
        !parsed.isUtc ||
        parsed.toIso8601String().substring(0, 19) != time.substring(0, 19)) {
      throw const FormatException('Unconfirmed quarantine expiry');
    }
    return CommunityQuarantineNotice(
      reasonCode: raw['reasonCode'] as String,
      expiresAt: parsed,
    );
  }

  bool activeAt(DateTime time) => expiresAt.isAfter(time.toUtc());
}

/// A member of a community.
class CommunityMember {
  const CommunityMember({
    required this.memberId,
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    required this.role,
    this.joinedAt,
  });

  final String memberId;
  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final String role;
  final DateTime? joinedAt;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null ? '@$handle' : 'Someone');

  factory CommunityMember.fromJson(Map<String, dynamic> json) =>
      CommunityMember(
        memberId: (json['memberId'] ?? json['id'] ?? '') as String,
        userId: json['userId'] as String? ?? '',
        handle: json['handle'] as String?,
        displayName: json['displayName'] as String?,
        avatarMediaId: json['avatarMediaId'] as String?,
        role: json['role'] as String? ?? 'MEMBER',
        joinedAt: _date(json['joinedAt']),
      );
}

/// A community rule. [position] is cited by past moderation decisions, so removing a rule deliberately
/// does **not** renumber the others.
class CommunityRule {
  const CommunityRule({
    required this.id,
    required this.position,
    required this.title,
    this.detail,
  });

  final String id;
  final int position;
  final String title;
  final String? detail;

  factory CommunityRule.fromJson(Map<String, dynamic> json) => CommunityRule(
    id: json['id'] as String? ?? '',
    position: (json['sortOrder'] as num?)?.toInt() ?? 0,
    title: json['title'] as String? ?? '',
    detail: json['description'] as String?,
  );
}

/// A pinned announcement. The only content surface a community had before community posts existed.
class CommunityAnnouncement {
  const CommunityAnnouncement({
    required this.id,
    required this.body,
    this.authorId,
    this.authorDisplayName,
    this.createdAt,
  });

  final String id;
  final String body;
  final String? authorId;
  final String? authorDisplayName;
  final DateTime? createdAt;

  factory CommunityAnnouncement.fromJson(Map<String, dynamic> json) =>
      CommunityAnnouncement(
        id: json['id'] as String? ?? '',
        body: json['body'] as String? ?? '',
        authorId: json['createdBy'] as String?,
        authorDisplayName: json['createdByHandle'] as String?,
        createdAt: _date(json['createdAt']),
      );
}

/// An invitation to join. A declined invitation blocks a re-invite from *anybody* in that community, so
/// declining is a durable "no" rather than a dismissal.
class CommunityInvite {
  const CommunityInvite({
    required this.inviteId,
    required this.communityId,
    required this.communityName,
    required this.communityVisibility,
    required this.communityMemberCount,
    this.communitySlug,
    this.inviterHandle,
    this.createdAt,
  });

  final String inviteId;
  final String communityId;
  final String communityName;
  final String communityVisibility;
  final int communityMemberCount;
  final String? communitySlug;
  final String? inviterHandle;
  final DateTime? createdAt;

  bool get mayOpenPreview =>
      communityVisibility == 'PUBLIC' || communityVisibility == 'RESTRICTED';

  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
  );

  factory CommunityInvite.fromJson(Map<String, dynamic> json) {
    final id = json['id'];
    final communityId = json['communityId'];
    final name = json['communityName'];
    final visibility = json['communityVisibility'];
    final count = json['communityMemberCount'];
    if (id is! String ||
        !_uuid.hasMatch(id) ||
        communityId is! String ||
        !_uuid.hasMatch(communityId) ||
        name is! String ||
        name.trim().isEmpty ||
        !const ['PUBLIC', 'RESTRICTED', 'PRIVATE'].contains(visibility) ||
        count is! int ||
        count < 0 ||
        count > 9007199254740991 ||
        json['state'] != 'PENDING') {
      throw const FormatException('Invalid pending community invitation.');
    }
    return CommunityInvite(
      inviteId: id,
      communityId: communityId,
      communityName: name,
      communityVisibility: visibility as String,
      communityMemberCount: count,
      communitySlug: json['communitySlug'] as String?,
      inviterHandle: json['inviterHandle'] as String?,
      createdAt: _date(json['createdAt']),
    );
  }
}

/// A pending request to join a community, as its moderators see it.
class CommunityJoinRequest {
  const CommunityJoinRequest({
    required this.requestId,
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.message,
    this.createdAt,
    this.communityId,
    this.communityName,
  });

  final String requestId;
  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final String? message;
  final DateTime? createdAt;
  final String? communityId;
  final String? communityName;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null ? '@$handle' : 'Someone');

  factory CommunityJoinRequest.fromJson(Map<String, dynamic> json) =>
      CommunityJoinRequest(
        requestId: (json['requestId'] ?? json['id'] ?? '') as String,
        userId: json['userId'] as String? ?? '',
        handle: json['handle'] as String?,
        displayName: json['displayName'] as String?,
        avatarMediaId: json['avatarMediaId'] as String?,
        message: json['message'] as String?,
        createdAt: _date(json['createdAt']),
        communityId: json['communityId'] as String?,
        communityName: json['communityName'] as String?,
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
