import '../util/page_contact_rules.dart';

/// A page — the API's `PageView`. Businesses, creators, public figures, organisations and brands.
///
/// Named `PageProfile` rather than `Page` because `Page` is a Flutter widget and a route concept; a
/// model that shadows either produces import ambiguity at exactly the call sites that matter.
///
/// A `DRAFT` page answers `404` to anybody without a role on it rather than `403`, so an unlaunched
/// brand is indistinguishable from an unclaimed slug. That means the client cannot treat "not found" as
/// evidence a slug is free.
class PageProfile {
  const PageProfile({
    required this.id,
    required this.slug,
    required this.name,
    this.description,
    this.category,
    required this.state,
    required this.followerCount,
    this.ownerUserId,
    this.viewerRole,
    required this.viewerFollows,
    required this.verified,
    this.avatarMediaId,
    this.coverMediaId,
    this.contactEmail,
    this.contactPhone,
    this.contactAddress,
    this.websiteUrl,
    this.ctaType,
    this.ctaUrl,
    this.createdAt,
    required this.canPublish,
  });

  final String id;
  final String slug;
  final String name;
  final String? description;
  final String? category;

  /// `DRAFT` | `PUBLISHED` | `UNPUBLISHED`.
  final String state;
  final int followerCount;
  final String? ownerUserId;

  /// `ADMIN` | `EDITOR` | `ANALYST`, or null when the viewer holds no role.
  ///
  /// `ANALYST` is the one that earns its place: "let the agency see the numbers" must not require
  /// handing over the ability to post.
  ///
  /// These are the three values `pages/api/PageRole` defines. An earlier version of this comment and the
  /// getters below said `OWNER`, which the server has never sent — the consequence was that a page's own
  /// admin was treated as holding no role at all, so `canSeeInsights` was false for exactly the person the
  /// insights are for and the button was hidden from them.
  final String? viewerRole;
  final bool viewerFollows;
  final bool verified;
  final String? avatarMediaId;
  final String? coverMediaId;
  final String? contactEmail;
  final String? contactPhone;

  /// A free-text address (V1064), withheld exactly like the email and phone.
  final String? contactAddress;
  final String? websiteUrl;

  /// One of [PageContactRules.ctaTypes], or null. `CALL` / `EMAIL` carry no [ctaUrl] and use the contact
  /// phone / email; every other type carries an `https` [ctaUrl].
  ///
  /// The server sends a type rather than a label, so the button text is the client's localised copy. This
  /// model used to read a `ctaLabel` the server never sent, so no page ever showed its button.
  final String? ctaType;
  final String? ctaUrl;
  final DateTime? createdAt;

  /// Whether the viewer may post as this page, as the **server** computed it.
  ///
  /// Role and page state together, which is why it is read rather than derived: an `EDITOR` on a page that
  /// is still a draft cannot publish, and a client that inferred this from [viewerRole] alone would draw a
  /// composer whose submit is refused.
  final bool canPublish;

  bool get isDraft => state == 'DRAFT';
  bool get isPublished => state == 'PUBLISHED';
  bool get isUnpublished => state == 'UNPUBLISHED';

  /// Whether the viewer administers the page: roles, deletion, verification, settings.
  bool get isAdmin => viewerRole == 'ADMIN';

  /// Whether the viewer may change the page's own settings. `ADMIN` only — an `EDITOR` publishes.
  bool get canEdit => viewerRole == 'ADMIN';

  /// Everybody with any role reads insights. Mirrors `PageRole.canReadInsights`.
  bool get canSeeInsights => viewerRole != null;

  /// Where the call-to-action goes: `tel:` for `CALL`, `mailto:` for `EMAIL`, otherwise the `https` link — or
  /// null when the button has nowhere real to go (no type, a withheld contact detail, or a link that would not
  /// pass the server's own rule). A button without a target is not drawn.
  Uri? get ctaTarget {
    final type = ctaType;
    if (type == null || !PageContactRules.ctaTypes.contains(type)) return null;
    switch (type) {
      case 'CALL':
        final phone = contactPhone;
        return phone != null && PageContactRules.isValidPhone(phone.trim())
            ? PageContactRules.telUri(phone)
            : null;
      case 'EMAIL':
        final email = contactEmail;
        return email != null && PageContactRules.isValidEmail(email.trim())
            ? PageContactRules.mailtoUri(email)
            : null;
      default:
        final url = ctaUrl;
        return url != null && PageContactRules.isValidCtaUrl(url)
            ? Uri.parse(url.trim())
            : null;
    }
  }

  bool get hasCta => ctaTarget != null;

  /// Whether any contact detail is present, so an empty Contact card is never drawn.
  bool get hasContact => [
    contactPhone,
    contactEmail,
    contactAddress,
    websiteUrl,
  ].any((value) => value != null && value.trim().isNotEmpty);

  factory PageProfile.fromJson(Map<String, dynamic> json) => PageProfile(
    id: json['id'] as String,
    slug: json['slug'] as String? ?? '',
    name: json['name'] as String? ?? '',
    description: json['description'] as String?,
    category: json['category'] as String?,
    state: json['state'] as String? ?? 'DRAFT',
    followerCount: (json['followerCount'] as num?)?.toInt() ?? 0,
    ownerUserId: json['ownerUserId'] as String?,
    viewerRole: json['viewerRole'] as String?,
    viewerFollows: json['viewerFollows'] as bool? ?? false,
    verified: json['verified'] as bool? ?? false,
    avatarMediaId: json['avatarMediaId'] as String?,
    coverMediaId: json['coverMediaId'] as String?,
    contactEmail: json['contactEmail'] as String?,
    contactPhone: json['contactPhone'] as String?,
    contactAddress: json['contactAddress'] as String?,
    websiteUrl: json['websiteUrl'] as String?,
    ctaType: json['ctaType'] as String?,
    ctaUrl: json['ctaUrl'] as String?,
    createdAt: _date(json['createdAt']),
    // Defaults to false, which is the safe direction: a missing field hides a composer rather than
    // offering one that would be refused.
    canPublish: json['canPublish'] as bool? ?? false,
  );
}

/// The actual verification intake/history receipt, not the public badge.
class PageVerificationRequest {
  const PageVerificationRequest({
    required this.id,
    required this.pageId,
    required this.requestedBy,
    required this.state,
    required this.createdAt,
    this.decidedAt,
    this.decisionNote,
  });
  final String id, pageId, requestedBy, state;
  final DateTime createdAt;
  final DateTime? decidedAt;
  final String? decisionNote;

  bool get isPending => state == 'PENDING';

  static PageVerificationRequest fromExact(Object? raw, String pageId) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !RegExp(
          r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
        ).hasMatch(raw['id'] as String) ||
        raw['pageId'] != pageId ||
        raw['requestedBy'] is! String ||
        (raw['requestedBy'] as String).isEmpty ||
        !const {'PENDING', 'APPROVED', 'REJECTED'}.contains(raw['state']) ||
        raw['createdAt'] is! String ||
        DateTime.tryParse(raw['createdAt'] as String) == null ||
        (raw['decisionNote'] != null && raw['decisionNote'] is! String) ||
        (raw['state'] == 'PENDING'
            ? raw['decidedAt'] != null
            : raw['decidedAt'] is! String ||
                  DateTime.tryParse(raw['decidedAt'] as String) == null)) {
      throw const FormatException('Unconfirmed page verification request');
    }
    return PageVerificationRequest(
      id: raw['id'] as String,
      pageId: pageId,
      requestedBy: raw['requestedBy'] as String,
      state: raw['state'] as String,
      createdAt: DateTime.parse(raw['createdAt'] as String),
      decidedAt: raw['decidedAt'] == null
          ? null
          : DateTime.parse(raw['decidedAt'] as String),
      decisionNote: raw['decisionNote'] as String?,
    );
  }
}

/// Actual server projection of currently surviving follows in a UTC calendar window.
/// It cannot distinguish unfollows, churn, reach or post performance.
class PageInsights {
  const PageInsights({
    required this.pageId,
    required this.from,
    required this.to,
    required this.followerCount,
    required this.followersGained,
    required this.netGrowthOnly,
    required this.series,
  });
  final String pageId;
  final DateTime from, to;
  final int followerCount, followersGained;
  final bool netGrowthOnly;
  final List<InsightPoint> series;

  static DateTime _day(Object? value) {
    if (value is! String || !RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(value)) {
      throw const FormatException('Unconfirmed insights date');
    }
    final day = DateTime.tryParse('${value}T00:00:00Z');
    if (day == null || day.toIso8601String().substring(0, 10) != value) {
      throw const FormatException('Unconfirmed insights date');
    }
    return day;
  }

  static DateTime _midnight(Object? value) {
    if (value is! String ||
        !RegExp(r'^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$').hasMatch(value)) {
      throw const FormatException('Unconfirmed UTC insights boundary');
    }
    return _day(value.substring(0, 10));
  }

  static PageInsights fromExact(Object? raw, String pageId) {
    if (raw is! Map<String, dynamic> ||
        raw['pageId'] != pageId ||
        raw['followerCount'] is! int ||
        (raw['followerCount'] as int) < 0 ||
        raw['followersGained'] is! int ||
        (raw['followersGained'] as int) < 0 ||
        raw['netGrowthOnly'] != true ||
        raw['series'] is! List) {
      throw const FormatException('Unconfirmed page insights');
    }
    final from = _midnight(raw['from']), to = _midnight(raw['to']);
    final days = to.difference(from).inDays;
    if (days < 1 || days > 90) {
      throw const FormatException('Unconfirmed insights window');
    }
    final points = <InsightPoint>[];
    for (final entry in raw['series'] as List) {
      if (entry is! Map<String, dynamic> ||
          entry['gained'] is! int ||
          (entry['gained'] as int) < 0) {
        throw const FormatException('Unconfirmed insights series');
      }
      final day = _day(entry['date']);
      if (day != from.add(Duration(days: points.length)) || !day.isBefore(to)) {
        throw const FormatException('Unconfirmed insights series date');
      }
      points.add(InsightPoint(date: day, value: entry['gained'] as int));
    }
    if (points.length != days ||
        points.fold<int>(0, (sum, p) => sum + p.value) !=
            raw['followersGained']) {
      throw const FormatException('Unconfirmed insights totals');
    }
    return PageInsights(
      pageId: pageId,
      from: from,
      to: to,
      followerCount: raw['followerCount'] as int,
      followersGained: raw['followersGained'] as int,
      netGrowthOnly: raw['netGrowthOnly'] as bool,
      series: List.unmodifiable(points),
    );
  }
}

class InsightPoint {
  const InsightPoint({required this.date, required this.value});
  final DateTime date;
  final int value;
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;

/// One visible person holding a page role. The current roster is privacy-filtered and bounded.
class PageMember {
  const PageMember({
    required this.userId,
    required this.role,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.grantedBy,
    required this.since,
  });
  final String userId, role;
  final String? handle, displayName, avatarMediaId, grantedBy;
  final DateTime since;
  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null && handle!.isNotEmpty ? '@$handle' : '');
  static List<PageMember> listExact(Object? raw) {
    if (raw is! List || raw.length > 50) {
      throw const FormatException('Unconfirmed page roster');
    }
    final rows = <PageMember>[], seen = <String>{};
    for (final entry in raw) {
      if (entry is! Map<String, dynamic> ||
          entry['userId'] is! String ||
          (entry['userId'] as String).isEmpty ||
          !seen.add(entry['userId'] as String) ||
          !const {'ADMIN', 'EDITOR', 'ANALYST'}.contains(entry['role']) ||
          entry['since'] is! String ||
          DateTime.tryParse(entry['since'] as String) == null ||
          [
            'handle',
            'displayName',
            'avatarMediaId',
            'grantedBy',
          ].any((field) => entry[field] != null && entry[field] is! String)) {
        throw const FormatException('Unconfirmed page member');
      }
      final row = PageMember(
        userId: entry['userId'] as String,
        role: entry['role'] as String,
        handle: entry['handle'] as String?,
        displayName: entry['displayName'] as String?,
        avatarMediaId: entry['avatarMediaId'] as String?,
        grantedBy: entry['grantedBy'] as String?,
        since: DateTime.parse(entry['since'] as String),
      );
      if (row.title.isEmpty) {
        throw const FormatException('Unconfirmed page member identity');
      }
      rows.add(row);
    }
    return List.unmodifiable(rows);
  }
}
