/// One privacy setting — the API's `PrivacySettingView`.
///
/// The catalogue is **server-published**: keys, allowed values and defaults all come from the server, and
/// the client renders whatever it is given. That is not laziness, it is the only way the setting list
/// stays in step with enforcement — a hardcoded client list either offers a control the server does not
/// honour, or hides one it does.
///
/// [explicit] distinguishes "the user chose this" from "this is the default". They look identical in a
/// UI that only shows [value], and they are not the same thing: a default may change with policy, an
/// explicit choice may not.
class PrivacySetting {
  const PrivacySetting({
    required this.key,
    required this.value,
    required this.defaultValue,
    required this.kind,
    required this.explicit,
    this.allowedValues,
  });

  final String key;

  /// The server's value as a string: a `PrivacyLevel` or `Audience` name, or `true` / `false` for a flag
  /// (`PrivacyController.SettingValue` stringifies every value).
  final String value;
  final String defaultValue;

  /// The value domain — `LEVEL`, `AUDIENCE` or `BOOLEAN` (`PrivacySetting.Kind`). Drives which control is
  /// rendered.
  final String kind;
  final bool explicit;

  /// The values this one setting accepts, when the server sends them (`allowedValues`). Null from a server that
  /// only sends the kind, which is every server today: `PrivacySettingsService` accepts any value of the kind for
  /// every setting, and the one per-account restriction — a minor's forced value — is [minorLockedKeys].
  final List<String>? allowedValues;

  bool get isDefault => !explicit;

  bool get isBoolean => kind == 'BOOLEAN';

  /// On, for a [isBoolean] setting. `YES` is accepted too, from fixtures written before the wire format was
  /// pinned down; the server only ever sends `true` / `false`.
  bool get isOn => value == 'true' || value == 'YES';

  /// `PrivacyLevel`, ordered from most open to most closed so a picker reads as a spectrum — the web's
  /// `PrivacyForm` order.
  static const levels = [
    'EVERYONE',
    'FOLLOWERS',
    'FRIENDS_OF_FRIENDS',
    'FRIENDS',
    'CLOSE_FRIENDS',
    'NO_ONE',
  ];

  /// `Audience` minus `CUSTOM`: a custom list is chosen per post, so as a *default* it would address posts to an
  /// empty list. Same omission as the web form.
  static const audiences = [
    'PUBLIC',
    'FOLLOWERS',
    'FRIENDS',
    'CLOSE_FRIENDS',
    'PRIVATE',
  ];

  /// Settings a 13–17 account cannot change (`PrivacySetting#minorForcedValue`): the server refuses any other
  /// value with `MINOR_LOCKED`, so they are shown with the reason rather than as a control. Mirrors the web's
  /// `MINOR_LOCKED`.
  static const minorLockedKeys = {'privacy.profile.birthday_visibility'};

  /// The native catalogue's known key→kind mapping. A future key or kind
  /// can be shown with its actual value but cannot authorize a guessed edit.
  static const knownKinds = <String, String>{
    'privacy.profile.visibility': 'LEVEL',
    'privacy.profile.searchability': 'LEVEL',
    'privacy.profile.suggest_to_others': 'BOOLEAN',
    'privacy.profile.bio_visibility': 'LEVEL',
    'privacy.profile.location_visibility': 'LEVEL',
    'privacy.profile.work_education_visibility': 'LEVEL',
    'privacy.profile.communities_visibility': 'LEVEL',
    'privacy.profile.birthday_visibility': 'LEVEL',
    'privacy.graph.friends_list_visibility': 'LEVEL',
    'privacy.graph.following_list_visibility': 'LEVEL',
    'privacy.graph.followers_list_visibility': 'LEVEL',
    'privacy.graph.follow_approval_required': 'BOOLEAN',
    'privacy.graph.who_can_send_friend_request': 'LEVEL',
    'privacy.content.default_post_audience': 'AUDIENCE',
    'privacy.content.post_visibility_ceiling': 'LEVEL',
    'privacy.content.who_can_comment': 'LEVEL',
    'privacy.content.who_can_share': 'LEVEL',
    'privacy.content.who_can_tag': 'LEVEL',
    'privacy.content.tag_review_required': 'BOOLEAN',
    'privacy.content.who_can_mention': 'LEVEL',
    'privacy.messaging.who_can_message': 'LEVEL',
    'privacy.messaging.who_can_add_to_group': 'LEVEL',
    'privacy.messaging.read_receipts': 'BOOLEAN',
    'privacy.messaging.typing_indicators': 'BOOLEAN',
    'privacy.events.who_can_invite': 'LEVEL',
    'privacy.presence.show_online_status': 'LEVEL',
    'privacy.presence.show_last_active': 'LEVEL',
    'privacy.search_engine_indexing': 'BOOLEAN',
    'privacy.discovery.by_email': 'BOOLEAN',
    'privacy.discovery.by_phone': 'BOOLEAN',
    'privacy.discovery.contact_sync': 'BOOLEAN',
    'privacy.data.personalised_recommendations': 'BOOLEAN',
    'privacy.data.analytics_telemetry': 'BOOLEAN',
    'privacy.data.sensitive_content_filter': 'BOOLEAN',
  };

  static List<String> domain(String kind) => switch (kind) {
    'BOOLEAN' => const ['true', 'false'],
    'LEVEL' => levels,
    'AUDIENCE' => audiences,
    _ => const [],
  };

  /// Server-provided options can narrow but not extend the known domain.
  List<String> get options {
    final known = domain(kind);
    final supplied = allowedValues;
    if (supplied != null) {
      return supplied.where(known.contains).toList(growable: false);
    }
    return known;
  }

  bool get canEdit {
    if (knownKinds[key] != kind || options.isEmpty) return false;
    final known = domain(kind);
    bool recognised(String raw) =>
        known.contains(raw) || (kind == 'AUDIENCE' && raw == 'CUSTOM');
    return recognised(value) && recognised(defaultValue);
  }

  /// Whether this setting is forced for this account and so shown read-only.
  bool lockedFor({required bool minor}) =>
      minor && minorLockedKeys.contains(key);

  factory PrivacySetting.fromJson(Map<String, dynamic> json) {
    final allowed = json['allowedValues'] ?? json['options'];
    return PrivacySetting(
      key: json['key'] as String,
      value: json['value'] as String? ?? '',
      defaultValue: json['defaultValue'] as String? ?? '',
      kind: json['kind'] as String? ?? 'UNKNOWN',
      explicit: json['explicit'] as bool? ?? false,
      allowedValues: allowed is List
          ? allowed.whereType<String>().toList(growable: false)
          : null,
    );
  }
}

/// The whole privacy catalogue for one account.
///
/// [minor] matters: when the account is a minor the server applies stricter floors and refuses to
/// loosen certain settings. The client shows that as a stated reason rather than as a mysterious
/// refusal.
class PrivacySettings {
  const PrivacySettings({required this.settings, required this.minor});

  final List<PrivacySetting> settings;
  final bool minor;

  PrivacySetting? byKey(String key) {
    for (final setting in settings) {
      if (setting.key == key) return setting;
    }
    return null;
  }

  /// Grouped for display by the first segment of the dotted key, e.g. `privacy.profile.*`.
  Map<String, List<PrivacySetting>> get grouped {
    final result = <String, List<PrivacySetting>>{};
    for (final setting in settings) {
      final parts = setting.key.split('.');
      // `privacy.search_engine_indexing` has no namespace of its own; it is about being found, so it sits with
      // discovery rather than alone in a one-row section.
      final group = setting.key == 'privacy.search_engine_indexing'
          ? 'discovery'
          : parts.length > 2
          ? parts[1]
          : 'general';
      result.putIfAbsent(group, () => []).add(setting);
    }
    return result;
  }

  /// Ordinary complete native catalogue. Unknown rows with exact literal
  /// values can render read-only; missing fields cannot become defaults.
  factory PrivacySettings.fromExactCatalogue(
    Object? payload, {
    required String? contentType,
    required bool hasContentRange,
  }) {
    const invalid = FormatException('Privacy catalogue unconfirmed.');
    if (hasContentRange ||
        contentType == null ||
        contentType.contains(',') ||
        contentType.split(';').first.trim().toLowerCase() !=
            'application/json' ||
        payload is! Map<String, dynamic> ||
        payload['minor'] is! bool ||
        payload['settings'] is! List ||
        (payload['settings'] as List).isEmpty ||
        (payload['settings'] as List).length > 256) {
      throw invalid;
    }
    final keys = <String>{};
    final settings = <PrivacySetting>[];
    final keySyntax = RegExp(r'^privacy(?:\.[a-z0-9_]+)+$');
    for (final row in payload['settings'] as List) {
      if (row is! Map<String, dynamic>) throw invalid;
      final key = row['key'];
      final kind = row['kind'];
      final value = row['value'];
      final defaultValue = row['defaultValue'];
      final allowed = row['allowedValues'];
      if (key is! String ||
          key.length > 256 ||
          !keySyntax.hasMatch(key) ||
          !keys.add(key) ||
          kind is! String ||
          kind.isEmpty ||
          kind.length > 64 ||
          value is! String ||
          value.isEmpty ||
          value.length > 256 ||
          defaultValue is! String ||
          defaultValue.isEmpty ||
          defaultValue.length > 256 ||
          row['explicit'] is! bool ||
          (allowed != null &&
              (allowed is! List ||
                  allowed.length > 64 ||
                  allowed.any(
                    (option) =>
                        option is! String ||
                        option.isEmpty ||
                        option.length > 256,
                  ) ||
                  allowed.toSet().length != allowed.length))) {
        throw invalid;
      }
      settings.add(
        PrivacySetting(
          key: key,
          kind: kind,
          value: value,
          defaultValue: defaultValue,
          explicit: row['explicit'] as bool,
          allowedValues: allowed is List
              ? List<String>.unmodifiable(allowed.cast<String>())
              : null,
        ),
      );
    }
    return PrivacySettings(
      settings: List.unmodifiable(settings),
      minor: payload['minor'] as bool,
    );
  }

  factory PrivacySettings.fromJson(Map<String, dynamic> json) =>
      PrivacySettings(
        settings: (json['settings'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(PrivacySetting.fromJson)
            .toList(growable: false),
        minor: json['minor'] as bool? ?? false,
      );
}

/// Per-category notification preference across the three channels.
class NotificationCategoryPreference {
  const NotificationCategoryPreference({
    required this.category,
    required this.inApp,
    required this.push,
    required this.email,
  });

  final String category;
  final bool inApp;
  final bool push;
  final bool email;

  factory NotificationCategoryPreference.fromJson(Map<String, dynamic> json) =>
      NotificationCategoryPreference(
        category: json['category'] as String? ?? '',
        inApp: json['inApp'] as bool? ?? true,
        push: json['push'] as bool? ?? false,
        email: json['email'] as bool? ?? false,
      );
}

/// Notification preferences — the API's `NotificationPreferencesView`.
///
/// [pushAvailable] and [emailAvailable] are the server telling the client which channels this
/// deployment can actually deliver on. They are honoured rather than ignored: showing a push toggle in a
/// deployment with no push provider is exactly the fake affordance brief §69 rules out, and it is worse
/// than useless because the user will rely on it.
class NotificationPreferences {
  const NotificationPreferences({
    required this.categories,
    required this.pushAvailable,
    required this.emailAvailable,
    required this.customised,
    this.previewMode,
    this.quietHoursStart,
    this.quietHoursEnd,
  });

  final List<NotificationCategoryPreference> categories;
  final bool pushAvailable;
  final bool emailAvailable;
  final bool customised;

  /// `FULL` | `SENDER_ONLY` | `GENERIC` — how much a notification may reveal on a lock screen.
  final String? previewMode;
  final int? quietHoursStart;
  final int? quietHoursEnd;

  bool get hasQuietHours => quietHoursStart != null && quietHoursEnd != null;

  /// Settings displays editable switches only from an explicit, structurally valid own read.
  /// Do not use tolerant legacy defaults to infer a category or channel from a partial body.
  factory NotificationPreferences.fromSettingsRead(
    Object? value, {
    required String? contentType,
    required bool hasContentRange,
  }) {
    const unconfirmed = FormatException('Unconfirmed notification preferences');
    final media = contentType?.split(';').first.trim().toLowerCase();
    if (hasContentRange ||
        (contentType?.contains(',') ?? false) ||
        media != 'application/json' ||
        value is! Map<String, dynamic>) {
      throw unconfirmed;
    }

    final categories = value['categories'];
    final preview = value['previewMode'];
    final start = value['quietHoursStart'];
    final end = value['quietHoursEnd'];
    if (categories is! List ||
        categories.isEmpty ||
        categories.length > 64 ||
        value['pushAvailable'] is! bool ||
        value['emailAvailable'] is! bool ||
        value['customised'] is! bool ||
        (preview != 'FULL' &&
            preview != 'SENDER_ONLY' &&
            preview != 'GENERIC') ||
        !((start == null && end == null) ||
            (_validHour(start) && _validHour(end)))) {
      throw unconfirmed;
    }

    final seen = <String>{};
    for (final row in categories) {
      if (row is! Map<String, dynamic>) throw unconfirmed;
      final category = row['category'];
      if (category is! String ||
          !_categorySyntax.hasMatch(category) ||
          category == 'SECURITY_ALERT' ||
          category == 'ENFORCEMENT_NOTICE' ||
          !seen.add(category) ||
          row['inApp'] is! bool ||
          row['push'] is! bool ||
          row['email'] is! bool) {
        throw unconfirmed;
      }
    }
    return NotificationPreferences.fromJson(value);
  }

  static final _categorySyntax = RegExp(r'^[A-Z][A-Z0-9_]{0,63}$');

  static bool _validHour(Object? value) =>
      value is int && value >= 0 && value <= 23;

  factory NotificationPreferences.fromJson(Map<String, dynamic> json) =>
      NotificationPreferences(
        categories: (json['categories'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(NotificationCategoryPreference.fromJson)
            .toList(growable: false),
        pushAvailable: json['pushAvailable'] as bool? ?? false,
        emailAvailable: json['emailAvailable'] as bool? ?? false,
        customised: json['customised'] as bool? ?? false,
        previewMode: json['previewMode'] as String?,
        quietHoursStart: (json['quietHoursStart'] as num?)?.toInt(),
        quietHoursEnd: (json['quietHoursEnd'] as num?)?.toInt(),
      );
}

/// An active session — the API's `SessionView`. Note it carries **no token material**; it is a
/// projection built for exactly this screen.
class SessionInfo {
  const SessionInfo({
    required this.sessionId,
    this.platform,
    this.appVersion,
    this.approximateCity,
    required this.authMethods,
    required this.current,
    this.createdAt,
    this.lastSeenAt,
  });

  final String sessionId;
  final String? platform;
  final String? appVersion;

  /// Coarse by design. A precise location per session would itself be a tracking surface.
  final String? approximateCity;

  /// How this session was authenticated, e.g. `pwd`, `otp`, `webauthn`. Shown so a user can tell a
  /// password-only session from one backed by a hardware key.
  final List<String> authMethods;
  final bool current;
  final DateTime? createdAt;
  final DateTime? lastSeenAt;

  String get deviceLabel {
    final parts = [
      if (platform != null && platform!.isNotEmpty) _platformName(platform!),
      if (appVersion != null && appVersion!.isNotEmpty) 'v$appVersion',
    ];
    return parts.isEmpty ? 'Unknown device' : parts.join(' · ');
  }

  static String _platformName(String raw) => switch (raw.toLowerCase()) {
    'android' => 'Android',
    'ios' => 'iPhone or iPad',
    'web' => 'Web browser',
    'macos' => 'Mac',
    _ => raw,
  };

  factory SessionInfo.fromJson(Map<String, dynamic> json) => SessionInfo(
    sessionId: json['sessionId'] as String,
    platform: json['platform'] as String?,
    appVersion: json['appVersion'] as String?,
    approximateCity: json['approximateCity'] as String?,
    authMethods: (json['authMethods'] as List<dynamic>? ?? const [])
        .whereType<String>()
        .toList(growable: false),
    current: json['current'] as bool? ?? false,
    createdAt: _date(json['createdAt']),
    lastSeenAt: _date(json['lastSeenAt']),
  );
}

/// A past sign-in, for the security screen.
class SignInEvent {
  const SignInEvent({
    required this.outcome,
    this.platform,
    this.approximateCity,
    this.at,
    this.method,
  });

  final String outcome;
  final String? platform;
  final String? approximateCity;
  final DateTime? at;
  final String? method;

  bool get failed => outcome != 'SUCCESS';

  factory SignInEvent.fromJson(Map<String, dynamic> json) => SignInEvent(
    outcome: json['outcome'] as String? ?? 'SUCCESS',
    platform: json['platform'] as String?,
    approximateCity: json['approximateCity'] as String?,
    at: _date(json['at'] ?? json['createdAt']),
    method: json['method'] as String?,
  );
}

/// A reportable reason, from `GET /reports/reasons`.
///
/// Fetched rather than hardcoded so the policy list and the report form cannot disagree.
/// [isCatchAll] marks the "something else" entry, which is the only one that should require a written
/// explanation.
class ReportReason {
  const ReportReason({required this.reason, required this.isCatchAll});

  final String reason;
  final bool isCatchAll;

  /// A readable label from the server's enum name.
  String get label => reason
      .split('_')
      .map(
        (word) => word.isEmpty
            ? word
            : '${word[0].toUpperCase()}${word.substring(1).toLowerCase()}',
      )
      .join(' ');

  factory ReportReason.fromJson(Map<String, dynamic> json) => ReportReason(
    reason: json['reason'] as String? ?? 'OTHER',
    isCatchAll: json['isCatchAll'] as bool? ?? false,
  );
}

/// Own community owner-facing explanation and remediation, never staff rationale.
class OwnerQuarantineGuidance {
  const OwnerQuarantineGuidance({
    required this.communityId,
    required this.explanation,
    required this.remediation,
  });
  final String communityId, explanation, remediation;
  static OwnerQuarantineGuidance? fromNotice(Map<String, dynamic> json) {
    final id = json['communityId'],
        explanation = json['ownerExplanation'],
        remediation = json['ownerRemediation'];
    if (id == null && explanation == null && remediation == null) return null;
    if (json['action'] != 'COMMUNITY_QUARANTINE' ||
        id is! String ||
        id.length != 36 ||
        !RegExp(
          r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
        ).hasMatch(id) ||
        explanation is! String ||
        explanation.trim().isEmpty ||
        explanation.trim() != explanation ||
        explanation.length > 1000 ||
        remediation is! String ||
        remediation.trim().isEmpty ||
        remediation.trim() != remediation ||
        remediation.length > 500) {
      throw const FormatException('Unconfirmed owner quarantine guidance');
    }
    return OwnerQuarantineGuidance(
      communityId: id,
      explanation: explanation,
      remediation: remediation,
    );
  }
}

/// A live enforcement against the account.
class EnforcementNotice {
  const EnforcementNotice({
    required this.enforcementId,
    required this.action,
    this.reason,
    this.policyRule,
    required this.appealable,
    this.decisionId,
    this.createdAt,
    this.expiresAt,
    this.ownerQuarantineGuidance,
  });

  final String enforcementId;
  final String action;
  final String? reason;
  final String? policyRule;
  final bool appealable;
  final String? decisionId;
  final DateTime? createdAt;
  final DateTime? expiresAt;
  final OwnerQuarantineGuidance? ownerQuarantineGuidance;

  factory EnforcementNotice.fromJson(Map<String, dynamic> json) =>
      EnforcementNotice(
        enforcementId: (json['enforcementId'] ?? json['id'] ?? '') as String,
        action: json['action'] as String? ?? '',
        reason: json['reason'] as String?,
        policyRule: json['policyRule'] as String?,
        appealable: json['appealable'] as bool? ?? false,
        decisionId: json['decisionId'] as String?,
        createdAt: _date(json['createdAt']),
        expiresAt: _date(json['expiresAt']),
        ownerQuarantineGuidance: OwnerQuarantineGuidance.fromNotice(json),
      );
}

/// A capability the account currently cannot use.
class CapabilityRestriction {
  const CapabilityRestriction({required this.capability, this.expiresAt});

  final String capability;
  final DateTime? expiresAt;

  factory CapabilityRestriction.fromJson(Map<String, dynamic> json) =>
      CapabilityRestriction(
        capability: json['capability'] as String? ?? '',
        expiresAt: _date(json['expiresAt']),
      );
}

/// The account's standing — the API's answer to `GET /account-status`.
///
/// Exists so enforcement is legible to the person it applies to. An account that cannot comment should
/// be told that, with the reason and the expiry and an appeal route, rather than discovering it as a
/// comment box that refuses to work.
class AccountStatus {
  const AccountStatus({
    required this.inGoodStanding,
    required this.activeStrikes,
    required this.activeStrikeWeight,
    this.nextStrikeExpiry,
    required this.notices,
    required this.restrictions,
  });

  final bool inGoodStanding;
  final int activeStrikes;
  final double activeStrikeWeight;
  final DateTime? nextStrikeExpiry;
  final List<EnforcementNotice> notices;
  final List<CapabilityRestriction> restrictions;

  bool restricts(String capability) =>
      restrictions.any((restriction) => restriction.capability == capability);

  static final _standingUuid = RegExp(
    r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
  );
  static final _standingUtc = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );

  static bool _validId(Object? value) =>
      value is String && value.length == 36 && _standingUuid.hasMatch(value);

  static DateTime? _instant(Object? raw) {
    if (raw == null) return null;
    if (raw is! String || _standingUtc.firstMatch(raw)?.end != raw.length) {
      throw const FormatException('Unconfirmed standing timestamp.');
    }
    final parsed = DateTime.tryParse(raw);
    if (parsed == null ||
        !parsed.isUtc ||
        parsed.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
      throw const FormatException('Unconfirmed standing timestamp.');
    }
    return parsed;
  }

  /// An absent or malformed standing receipt is unavailable, never good standing.
  factory AccountStatus.fromJson(Map<String, dynamic> json) {
    final good = json['inGoodStanding'];
    final strikes = json['activeStrikes'];
    final weight = json['activeStrikeWeight'];
    final rawNotices = json['notices'];
    final rawRestrictions = json['restrictions'];
    if (good is! bool ||
        strikes is! int ||
        strikes < 0 ||
        weight is! num ||
        !weight.isFinite ||
        weight < 0 ||
        rawNotices is! List ||
        rawNotices.length > 20 ||
        rawRestrictions is! List ||
        good != (rawNotices.isEmpty && rawRestrictions.isEmpty)) {
      throw const FormatException('Unconfirmed account standing.');
    }
    final notices = <EnforcementNotice>[];
    final ids = <String>{};
    for (final row in rawNotices) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid enforcement notice.');
      }
      final id = row['enforcementId'];
      final action = row['action'];
      final reason = row['reason'];
      final rule = row['policyRule'];
      final appealable = row['appealable'];
      final decision = row['decisionId'];
      final created = _instant(row['createdAt']);
      if (!_validId(id) ||
          !ids.add(id as String) ||
          action is! String ||
          action.isEmpty ||
          reason is! String ||
          reason.isEmpty ||
          (rule != null && rule is! String) ||
          appealable is! bool ||
          (decision != null && !_validId(decision)) ||
          (appealable && decision == null) ||
          created == null) {
        throw const FormatException('Invalid enforcement notice.');
      }
      notices.add(
        EnforcementNotice(
          enforcementId: id,
          action: action,
          reason: reason,
          policyRule: rule as String?,
          appealable: appealable,
          decisionId: decision as String?,
          createdAt: created,
          expiresAt: _instant(row['expiresAt']),
          ownerQuarantineGuidance: OwnerQuarantineGuidance.fromNotice(row),
        ),
      );
    }
    final restrictions = <CapabilityRestriction>[];
    for (final row in rawRestrictions) {
      if (row is! Map<String, dynamic> ||
          row['capability'] is! String ||
          (row['capability'] as String).isEmpty) {
        throw const FormatException('Invalid capability restriction.');
      }
      restrictions.add(
        CapabilityRestriction(
          capability: row['capability'] as String,
          expiresAt: _instant(row['expiresAt']),
        ),
      );
    }
    return AccountStatus(
      inGoodStanding: good,
      activeStrikes: strikes,
      activeStrikeWeight: weight.toDouble(),
      nextStrikeExpiry: _instant(json['nextStrikeExpiry']),
      notices: List.unmodifiable(notices),
      restrictions: List.unmodifiable(restrictions),
    );
  }
}

/// A data export or deletion request — the API's `RequestResponse` on `GET /users/me/data-requests`.
///
/// The contract's names are `type`, `downloadExpiresAt` and `effectiveAt`; the older `kind`, `expiresAt` and
/// `scheduledFor` are still accepted so a fixture written against them parses.
class DataRequest {
  const DataRequest({
    required this.requestId,
    required this.kind,
    required this.status,
    this.requestedAt,
    this.completedAt,
    this.expiresAt,
    this.digest,
    this.scheduledFor,
    this.downloadable,
    this.exportPartCount,
  });

  final String requestId;

  /// `EXPORT` | `DELETION` (and the rarer `CORRECTION` | `RESTRICTION` | `OBJECTION`).
  final String kind;

  /// `RECEIVED` | `VERIFIED` | `IN_PROGRESS` | `COMPLETED` | `PARTIALLY_FULFILLED` | `REJECTED` | `CANCELLED`.
  final String status;

  final DateTime? requestedAt;
  final DateTime? completedAt;

  /// When the produced archive stops being downloadable. A different value from the signed URL's own
  /// expiry, which is much shorter.
  final DateTime? expiresAt;

  /// SHA-256 of the manifest, so a downloader can verify the archive is the one the server built.
  final String? digest;

  /// For a deletion request: when the grace period ends and deletion proceeds.
  final DateTime? scheduledFor;

  /// The server's own answer to "is there an archive to fetch right now". Null from a server that predates it.
  final bool? downloadable;

  /// How many parts the downloadable archive has. Null when nothing is downloadable, or from a server that
  /// predates parts — both of which mean one download, exactly as before.
  final int? exportPartCount;

  bool get isReady => downloadable ?? status == 'READY';

  /// Whether the request has reached an end state and nothing more will happen to it.
  bool get isTerminal => const {
    'COMPLETED',
    'PARTIALLY_FULFILLED',
    'REJECTED',
    'CANCELLED',
    'FAILED',
    'EXPIRED',
  }.contains(status);

  /// The part numbers to offer, 1-based as `POST /users/me/export/{id}/download?part=` expects.
  List<int> get downloadParts {
    final count = exportPartCount;
    if (count == null || count < 1) return const [1];
    return [for (var part = 1; part <= count; part++) part];
  }

  factory DataRequest.fromJson(Map<String, dynamic> json) => DataRequest(
    requestId: (json['requestId'] ?? json['id'] ?? '') as String,
    kind: json['type'] as String? ?? json['kind'] as String? ?? 'EXPORT',
    status: json['status'] as String? ?? 'RECEIVED',
    requestedAt: _date(json['requestedAt'] ?? json['createdAt']),
    completedAt: _date(json['completedAt']),
    expiresAt: _date(json['downloadExpiresAt'] ?? json['expiresAt']),
    digest: json['digest'] as String?,
    scheduledFor: _date(json['effectiveAt'] ?? json['scheduledFor']),
    downloadable: json['downloadable'] as bool?,
    exportPartCount: (json['exportPartCount'] as num?)?.toInt(),
  );
}

/// A blocked account, for the block list.
class BlockedAccount {
  const BlockedAccount({
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.blockedAt,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final DateTime? blockedAt;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null ? '@$handle' : 'Someone');

  factory BlockedAccount.fromJson(Map<String, dynamic> json) => BlockedAccount(
    userId: (json['userId'] ?? json['targetId'] ?? '') as String,
    handle: json['handle'] as String?,
    displayName: json['displayName'] as String?,
    avatarMediaId: json['avatarMediaId'] as String?,
    blockedAt: _date(json['blockedAt'] ?? json['createdAt']),
  );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
