/// A profile as one viewer may see it — the API's `ProfileView`.
///
/// Every field the server may withhold is nullable, because a null there means "not visible to you"
/// or "not filled in" — the API deliberately does not distinguish the two, so neither does this. The
/// counts are nullable for the same reason: a hidden list is absent, never zero.
class Profile {
  const Profile({
    required this.userId,
    required this.handle,
    required this.displayName,
    this.bio,
    this.pronouns,
    this.locationText,
    this.websiteUrl,
    this.avatarMediaId,
    required this.verified,
    this.joinedAt,
    this.followerCount,
    this.followingCount,
    this.friendCount,
    this.relationshipLabel,
    required this.canMessage,
    required this.isSelf,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final String? bio;
  final String? pronouns;
  final String? locationText;
  final String? websiteUrl;
  final String? avatarMediaId;
  final bool verified;
  final DateTime? joinedAt;
  final int? followerCount;
  final int? followingCount;
  final int? friendCount;
  final String? relationshipLabel;
  final bool canMessage;
  final bool isSelf;

  /// The best human label for this account, falling back through display name, handle, then a stub.
  String get title => displayName ?? (handle != null ? '@$handle' : 'Someone');

  factory Profile.fromJson(Map<String, dynamic> json) {
    return Profile(
      userId: json['userId'] as String,
      handle: json['handle'] as String?,
      displayName: json['displayName'] as String?,
      bio: json['bio'] as String?,
      pronouns: json['pronouns'] as String?,
      locationText: json['locationText'] as String?,
      websiteUrl: json['websiteUrl'] as String?,
      avatarMediaId: json['avatarMediaId'] as String?,
      verified: json['verified'] as bool? ?? false,
      joinedAt: _parseDate(json['joinedAt']),
      followerCount: (json['followerCount'] as num?)?.toInt(),
      followingCount: (json['followingCount'] as num?)?.toInt(),
      friendCount: (json['friendCount'] as num?)?.toInt(),
      relationshipLabel: json['relationshipLabel'] as String?,
      canMessage: json['canMessage'] as bool? ?? false,
      isSelf: json['isSelf'] as bool? ?? false,
    );
  }
}

DateTime? _parseDate(Object? value) {
  if (value is String && value.isNotEmpty) {
    return DateTime.tryParse(value);
  }
  return null;
}
