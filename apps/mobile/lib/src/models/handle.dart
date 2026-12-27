/// Exact canonical native handle (the visible @ prefix is not part of it).
final _canonicalHandle = RegExp(r'^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$');

bool isCanonicalHandle(String value) =>
    _canonicalHandle.firstMatch(value)?.end == value.length &&
    !const ['..', '__', '._', '_.'].any(value.contains);

String normaliseHandleInput(String value) =>
    value.trim().replaceFirst(RegExp(r'^@'), '').toLowerCase();

final _utc = RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$');

DateTime? _exactInstant(Object? raw) {
  if (raw is! String || _utc.firstMatch(raw)?.end != raw.length) return null;
  final parsed = DateTime.tryParse(raw);
  if (parsed == null ||
      !parsed.isUtc ||
      parsed.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
    return null;
  }
  return parsed;
}

/// Whether the signed-in account could move to a handle — `GET /users/handles/{handle}/availability`.
class HandleAvailability {
  const HandleAvailability({
    required this.handle,
    required this.available,
    this.reason,
    required this.suggestions,
    this.nextChangeAt,
  });

  /// The normalised (lower-cased, stripped) form the server checked.
  final String handle;
  final bool available;

  /// `TAKEN` | `INVALID` | `CURRENT`, or null when available. A reserved handle is reported as `TAKEN`.
  final String? reason;
  final List<String> suggestions;

  /// When the cooldown since the last change ends; null when a change is allowed now.
  final DateTime? nextChangeAt;

  static HandleAvailability exact(Object? raw, String requested) {
    if (raw is! Map<String, dynamic> ||
        !isCanonicalHandle(requested) ||
        raw['handle'] != requested ||
        raw['available'] is! bool ||
        raw['suggestions'] is! List<dynamic>) {
      throw const FormatException('Unconfirmed handle availability');
    }
    final available = raw['available'] as bool;
    final reason = raw['reason'];
    final values = raw['suggestions'] as List<dynamic>;
    final next = _exactInstant(raw['nextChangeAt']);
    if ((available
            ? reason != null
            : !const ['TAKEN', 'INVALID', 'CURRENT'].contains(reason)) ||
        values.any((value) => value is! String || !isCanonicalHandle(value)) ||
        values.toSet().length != values.length ||
        (raw['nextChangeAt'] != null && next == null)) {
      throw const FormatException('Unconfirmed handle availability');
    }
    return HandleAvailability(
      handle: requested,
      available: available,
      reason: reason as String?,
      suggestions: List<String>.unmodifiable(values.cast<String>()),
      nextChangeAt: next,
    );
  }

  factory HandleAvailability.fromJson(Map<String, dynamic> json) =>
      HandleAvailability(
        handle: json['handle'] as String? ?? '',
        available: json['available'] as bool? ?? false,
        reason: json['reason'] as String?,
        suggestions: (json['suggestions'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(),
        nextChangeAt: _date(json['nextChangeAt']),
      );
}

/// The answer to `PATCH /users/me/handle`.
class HandleChanged {
  const HandleChanged({
    required this.handle,
    this.userId,
    this.previousHandle,
    this.nextChangeAt,
  });

  final String? userId;

  static HandleChanged exact(
    Object? raw,
    String owner,
    String previous,
    String desired,
  ) {
    if (raw is! Map<String, dynamic> ||
        owner.isEmpty ||
        !isCanonicalHandle(desired) ||
        previous == desired ||
        raw['userId'] != owner ||
        raw['handle'] != desired ||
        raw['previousHandle'] != previous) {
      throw const FormatException('Unconfirmed handle change');
    }
    final next = _exactInstant(raw['nextChangeAt']);
    if (next == null) {
      throw const FormatException('Unconfirmed handle change cooldown');
    }
    return HandleChanged(
      handle: desired,
      userId: owner,
      previousHandle: previous,
      nextChangeAt: next,
    );
  }

  final String handle;
  final String? previousHandle;
  final DateTime? nextChangeAt;

  factory HandleChanged.fromJson(Map<String, dynamic> json) => HandleChanged(
    handle: json['handle'] as String? ?? '',
    previousHandle: json['previousHandle'] as String?,
    nextChangeAt: _date(json['nextChangeAt']),
  );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
