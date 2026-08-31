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
    this.coverMediaId,
    this.workplace,
    this.education,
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
  final String? coverMediaId;
  final String? workplace;
  final String? education;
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
      coverMediaId: json['coverMediaId'] as String?,
      workplace: json['workplace'] as String?,
      education: json['education'] as String?,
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

  /// Round-trips through [Profile.fromJson], so this is the wire shape rather than a second one.
  ///
  /// Exists only for the offline cache: the app persists the last-known self-profile so a launch
  /// without connectivity can render a signed-in shell instead of ejecting to sign-in. Field names
  /// match the API's `ProfileView` on purpose — a cached document written by one release has to be
  /// readable by the next, and the API's names are the ones already under a compatibility promise.
  Map<String, dynamic> toJson() => {
        'userId': userId,
        'handle': handle,
        'displayName': displayName,
        'bio': bio,
        'pronouns': pronouns,
        'locationText': locationText,
        'websiteUrl': websiteUrl,
        'avatarMediaId': avatarMediaId,
        'coverMediaId': coverMediaId,
        'workplace': workplace,
        'education': education,
        'verified': verified,
        'joinedAt': joinedAt?.toIso8601String(),
        'followerCount': followerCount,
        'followingCount': followingCount,
        'friendCount': friendCount,
        'relationshipLabel': relationshipLabel,
        'canMessage': canMessage,
        'isSelf': isSelf,
      };
}

DateTime? _parseDate(Object? value) {
  if (value is String && value.isNotEmpty) {
    return DateTime.tryParse(value);
  }
  return null;
}
