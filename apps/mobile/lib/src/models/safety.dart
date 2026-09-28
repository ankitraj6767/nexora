/// The caller's own de-escalation settings: muted words and interaction limits.
library;

/// Where a muted keyword applies — `MuteEntity.Scope`.
enum MuteScope {
  all('ALL'),
  feed('FEED'),
  notifications('NOTIFICATIONS');

  const MuteScope(this.wire);
  final String wire;

  static MuteScope fromWire(String? value) =>
      MuteScope.values.firstWhere((scope) => scope.wire == value, orElse: () => MuteScope.all);
}

/// One muted word, phrase or hashtag — `GraphController.MutedKeywordView`.
///
/// [keyword] is the server's normalised form (lower-cased, accents folded), which is what it matches and what
/// `DELETE ?keyword=` expects back, so the list shows it rather than what was typed.
class MutedKeyword {
  const MutedKeyword({required this.keyword, required this.scope, this.expiresAt, this.createdAt});

  final String keyword;
  final MuteScope scope;

  /// Null for an open-ended mute.
  final DateTime? expiresAt;
  final DateTime? createdAt;

  factory MutedKeyword.fromJson(Map<String, dynamic> json) => MutedKeyword(
        keyword: json['keyword'] as String? ?? '',
        scope: MuteScope.fromWire(json['scope'] as String?),
        expiresAt: _date(json['expiresAt']),
        createdAt: _date(json['createdAt']),
      );
}

/// A surface interaction limits can cover — `InteractionLimits.Surface`.
enum InteractionSurface {
  comments('COMMENTS'),
  messages('MESSAGES'),
  mentions('MENTIONS');

  const InteractionSurface(this.wire);
  final String wire;

  static InteractionSurface? fromWire(String? value) {
    for (final surface in InteractionSurface.values) {
      if (surface.wire == value) return surface;
    }
    return null;
  }
}

/// The caller's interaction limits — `InteractionLimitController.InteractionLimitResponse`.
///
/// [active] false is "off", and then every other field is empty or false.
class InteractionLimits {
  const InteractionLimits({
    required this.active,
    this.enabledAt,
    this.expiresAt,
    required this.surfaces,
    required this.nonFollowers,
    required this.recentFollowers,
  });

  static const off = InteractionLimits(
    active: false,
    surfaces: {},
    nonFollowers: false,
    recentFollowers: false,
  );

  /// `InteractionLimitService.MIN_DAYS` / `MAX_DAYS` / `DEFAULT_DAYS`.
  static const minDays = 1;
  static const maxDays = 28;
  static const defaultDays = 7;

  final bool active;
  final DateTime? enabledAt;
  final DateTime? expiresAt;
  final Set<InteractionSurface> surfaces;
  final bool nonFollowers;
  final bool recentFollowers;

  factory InteractionLimits.fromJson(Map<String, dynamic> json) => InteractionLimits(
        active: json['active'] as bool? ?? false,
        enabledAt: _date(json['enabledAt']),
        expiresAt: _date(json['expiresAt']),
        surfaces: (json['surfaces'] as List<dynamic>? ?? const [])
            .map((value) => InteractionSurface.fromWire(value as String?))
            .whereType<InteractionSurface>()
            .toSet(),
        nonFollowers: json['nonFollowers'] as bool? ?? false,
        recentFollowers: json['recentFollowers'] as bool? ?? false,
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
