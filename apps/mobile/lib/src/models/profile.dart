import 'media.dart';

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
    this.avatar,
    this.cover,
    this.canSchedulePosts,
    this.links = const [],
    this.birthday,
    this.showBirthYear,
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

  /// The avatar and cover as rendered assets, with signed rendition URLs. Not cached by [toJson]: the URLs
  /// expire, and a cached profile with dead image links is worse than one with initials.
  final MediaAsset? avatar;
  final MediaAsset? cover;

  /// Whether the viewer may schedule posts (`posts:schedule:write:own`, the CREATOR and BUSINESS roles).
  /// Sent on the viewer's own profile only — null everywhere else, and on a server that predates it. The
  /// composer hides its scheduler when this is false; the server still refuses without the permission.
  final bool? canSchedulePosts;

  /// The profile's links in the owner's order, at most five (V1074); empty when there are none. The first is
  /// what [websiteUrl] carries, for servers and clients that predate the list. All are user-supplied.
  final List<ProfileLink> links;

  /// The birthday, or null when it is not set or this viewer may not see it — the server does not say which.
  /// Always present on the owner's own profile; never on a minor's for anybody else.
  final ProfileBirthday? birthday;

  /// The owner's choice to show the year with a visible birthday. Own profile only; null everywhere else.
  final bool? showBirthYear;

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
      avatar: json['avatar'] is Map<String, dynamic>
          ? MediaAsset.fromJson(json['avatar'] as Map<String, dynamic>)
          : null,
      cover: json['cover'] is Map<String, dynamic>
          ? MediaAsset.fromJson(json['cover'] as Map<String, dynamic>)
          : null,
      canSchedulePosts: json['canSchedulePosts'] as bool?,
      links: (json['links'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(ProfileLink.fromJson)
          .where((link) => link.url.isNotEmpty)
          .toList(growable: false),
      birthday: json['birthday'] is Map<String, dynamic>
          ? ProfileBirthday.tryParse(json['birthday'] as Map<String, dynamic>)
          : null,
      showBirthYear: json['showBirthYear'] as bool?,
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
        if (canSchedulePosts != null) 'canSchedulePosts': canSchedulePosts,
        'links': [for (final link in links) link.toJson()],
        if (birthday != null) 'birthday': birthday!.toJson(),
        if (showBirthYear != null) 'showBirthYear': showBirthYear,
      };
}

/// One profile link — the API's `ProfileView.Link`. [label] is null when the owner gave none, and the
/// address is shown instead ([display]).
class ProfileLink {
  const ProfileLink({required this.url, this.label});

  final String url;
  final String? label;

  /// The label, or the address without its scheme and trailing slash. The link itself keeps both.
  String get display {
    final text = label?.trim();
    if (text != null && text.isNotEmpty) return text;
    return url.replaceFirst(RegExp('^https?://', caseSensitive: false), '').replaceFirst(RegExp(r'/$'), '');
  }

  factory ProfileLink.fromJson(Map<String, dynamic> json) {
    final label = json['label'] as String?;
    return ProfileLink(
      url: json['url'] as String? ?? '',
      label: label == null || label.trim().isEmpty ? null : label,
    );
  }

  Map<String, dynamic> toJson() => {'url': url, 'label': ?label};

  @override
  bool operator ==(Object other) => other is ProfileLink && other.url == url && other.label == label;

  @override
  int get hashCode => Object.hash(url, label);
}

/// A birthday as one viewer may see it — the API's `ProfileView.Birthday`. [year] is null unless the viewer
/// may see it (the owner always; anybody else only when the owner turned `showBirthYear` on).
class ProfileBirthday {
  const ProfileBirthday({required this.month, required this.day, this.year});

  final int month;
  final int day;
  final int? year;

  /// Null for a month or day out of range, which a well-behaved server never sends.
  static ProfileBirthday? tryParse(Map<String, dynamic> json) {
    final month = (json['month'] as num?)?.toInt();
    final day = (json['day'] as num?)?.toInt();
    if (month == null || day == null || month < 1 || month > 12 || day < 1 || day > 31) return null;
    return ProfileBirthday(month: month, day: day, year: (json['year'] as num?)?.toInt());
  }

  /// The same birthday without its year, for showing the owner what other people see.
  ProfileBirthday withoutYear() => ProfileBirthday(month: month, day: day);

  Map<String, dynamic> toJson() => {'month': month, 'day': day, 'year': ?year};
}

DateTime? _parseDate(Object? value) {
  if (value is String && value.isNotEmpty) {
    return DateTime.tryParse(value);
  }
  return null;
}
