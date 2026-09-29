/// The account's language and region — `AccountPreferencesController.PreferencesView`.
///
/// [locale] and [timezone] are the account's own choices, used by the server for emails, notifications,
/// reminders and quiet hours. [countryCode] and [region] are **read-only**: the region decides which
/// privacy protections apply by default, so it cannot be changed from a settings screen.
///
/// [contentLanguages] (V1073) are the languages this person reads posts in, most preferred first — not the
/// interface language. Discover ranks posts in them higher and never hides the rest. [translateAutomatically]
/// makes "See translation" fetch on sight — only on a server with a provider (`capabilities.translation`); the
/// settings screen says which.
class AccountPreferences {
  const AccountPreferences({
    required this.locale,
    required this.timezone,
    this.countryCode,
    this.region,
    this.contentLanguages = const [],
    this.translateAutomatically = false,
  });

  /// A BCP 47 tag, e.g. `en-IN`.
  final String locale;

  /// An IANA zone id, e.g. `Asia/Kolkata`. The server refuses bare offsets because they ignore DST.
  final String timezone;

  /// ISO 3166-1 alpha-2, or null when not provided.
  final String? countryCode;

  /// `EU_UK` | `IN` | `US_STATE` | `ROW`.
  final String? region;

  /// ISO 639-1 codes from [contentLanguageCodes], most preferred first; empty when not chosen (or from a
  /// server that predates them).
  final List<String> contentLanguages;

  final bool translateAutomatically;

  factory AccountPreferences.fromJson(Map<String, dynamic> json) => AccountPreferences(
        locale: json['locale'] as String? ?? 'en',
        timezone: json['timezone'] as String? ?? 'UTC',
        countryCode: json['countryCode'] as String?,
        region: json['region'] as String?,
        contentLanguages: (json['contentLanguages'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(growable: false),
        translateAutomatically: json['translateAutomatically'] as bool? ?? false,
      );
}

/// The server's `ContentLanguages.MAX`.
const maxContentLanguages = 10;

/// The closed list the server accepts for [AccountPreferences.contentLanguages], in picker order, each with
/// its own name. Mirrors `identity.api.ContentLanguages.SUPPORTED` (and the web's `content-languages.ts`);
/// the server refuses anything else with `contentLanguages` / `UNSUPPORTED`, so keep the three in step.
const contentLanguageCodes = <(String, String)>[
  ('en', 'English'),
  ('hi', 'हिन्दी'),
  ('bn', 'বাংলা'),
  ('ta', 'தமிழ்'),
  ('te', 'తెలుగు'),
  ('mr', 'मराठी'),
  ('gu', 'ગુજરાતી'),
  ('kn', 'ಕನ್ನಡ'),
  ('ml', 'മലയാളം'),
  ('pa', 'ਪੰਜਾਬੀ'),
  ('or', 'ଓଡ଼ିଆ'),
  ('as', 'অসমীয়া'),
  ('ur', 'اردو'),
  ('ne', 'नेपाली'),
  ('si', 'සිංහල'),
  ('ar', 'العربية'),
  ('fa', 'فارسی'),
  ('he', 'עברית'),
  ('tr', 'Türkçe'),
  ('es', 'Español'),
  ('pt', 'Português'),
  ('fr', 'Français'),
  ('de', 'Deutsch'),
  ('it', 'Italiano'),
  ('nl', 'Nederlands'),
  ('pl', 'Polski'),
  ('ru', 'Русский'),
  ('uk', 'Українська'),
  ('ro', 'Română'),
  ('el', 'Ελληνικά'),
  ('sv', 'Svenska'),
  ('id', 'Bahasa Indonesia'),
  ('ms', 'Bahasa Melayu'),
  ('tl', 'Tagalog'),
  ('th', 'ไทย'),
  ('vi', 'Tiếng Việt'),
  ('zh', '中文'),
  ('ja', '日本語'),
  ('ko', '한국어'),
  ('sw', 'Kiswahili'),
];

/// The endonym for a content-language [code], or the code itself for one this list does not offer.
String contentLanguageName(String code) {
  for (final (value, name) in contentLanguageCodes) {
    if (value == code) return name;
  }
  return code;
}

/// `hi-IN` → `hi`, lower-cased: the comparison the server makes (`ContentLanguages.primarySubtag`).
String primaryLanguageSubtag(String tag) => tag.trim().split(RegExp('[-_]')).first.toLowerCase();

/// [tags] as the server would store them: primary subtags, supported codes only, first occurrence kept, at
/// most [maxContentLanguages]. Seeds a picker from an arbitrary value (the account language, say) without
/// ever sending something the server refuses.
List<String> normaliseContentLanguages(Iterable<String> tags) {
  final out = <String>[];
  for (final tag in tags) {
    final code = primaryLanguageSubtag(tag);
    if (contentLanguageCodes.any((option) => option.$1 == code) && !out.contains(code)) out.add(code);
    if (out.length == maxContentLanguages) break;
  }
  return out;
}

/// [list] with the item at [index] moved by [delta] places; unchanged when that would leave the list.
List<T> moveListItem<T>(List<T> list, int index, int delta) {
  final next = [...list];
  final target = index + delta;
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
  final item = next.removeAt(index);
  next.insert(target, item);
  return next;
}

/// Languages offered for the account, the same list as the web's `locale-options.ts`, each named in
/// itself so a reader can find their own whatever language the screen is in. Only English, Hindi and
/// Arabic have app screens; the rest format dates and numbers correctly and are used by the server's emails
/// and notifications where it has copy, which the screen says rather than implying more.
const accountLocales = <(String, String)>[
  ('en-IN', 'English (India)'),
  ('en-US', 'English (US)'),
  ('en-GB', 'English (UK)'),
  ('hi-IN', 'हिन्दी'),
  ('bn-IN', 'বাংলা'),
  ('ta-IN', 'தமிழ்'),
  ('te-IN', 'తెలుగు'),
  ('mr-IN', 'मराठी'),
  ('ur-PK', 'اردو'),
  ('ar', 'العربية'),
  ('es', 'Español'),
  ('pt-BR', 'Português (Brasil)'),
  ('fr', 'Français'),
  ('de', 'Deutsch'),
  ('id', 'Bahasa Indonesia'),
  ('ja', '日本語'),
  ('ko', '한국어'),
  ('zh-CN', '中文（简体）'),
];

/// The endonym for [tag], or the tag itself for one this list does not offer (set by another client).
String accountLocaleName(String tag) {
  for (final (value, name) in accountLocales) {
    if (value.toLowerCase() == tag.toLowerCase()) return name;
  }
  return tag;
}

/// Common IANA zones. Dart has no bundled time-zone database, so the device's own zone id cannot be read
/// without a plugin and offsets cannot be shown honestly (they change with DST); the list is ids only, and
/// the account's current zone is always kept selectable even when it is not here.
const commonTimezones = <String>[
  'UTC',
  'Asia/Kolkata',
  'Asia/Karachi',
  'Asia/Dhaka',
  'Asia/Kathmandu',
  'Asia/Colombo',
  'Asia/Dubai',
  'Asia/Riyadh',
  'Asia/Singapore',
  'Asia/Jakarta',
  'Asia/Manila',
  'Asia/Bangkok',
  'Asia/Shanghai',
  'Asia/Hong_Kong',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Australia/Sydney',
  'Australia/Perth',
  'Pacific/Auckland',
  'Europe/London',
  'Europe/Dublin',
  'Europe/Lisbon',
  'Europe/Paris',
  'Europe/Berlin',
  'Europe/Madrid',
  'Europe/Rome',
  'Europe/Amsterdam',
  'Europe/Istanbul',
  'Europe/Moscow',
  'Africa/Cairo',
  'Africa/Lagos',
  'Africa/Nairobi',
  'Africa/Johannesburg',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'America/Toronto',
  'America/Mexico_City',
  'America/Bogota',
  'America/Lima',
  'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires',
];

/// A zone id for display: `America/Argentina/Buenos_Aires` → `America / Argentina / Buenos Aires`.
String timezoneLabel(String zone) => zone.replaceAll('_', ' ').replaceAll('/', ' / ');
