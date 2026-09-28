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

  factory HandleAvailability.fromJson(Map<String, dynamic> json) => HandleAvailability(
        handle: json['handle'] as String? ?? '',
        available: json['available'] as bool? ?? false,
        reason: json['reason'] as String?,
        suggestions: (json['suggestions'] as List<dynamic>? ?? const []).whereType<String>().toList(),
        nextChangeAt: _date(json['nextChangeAt']),
      );
}

/// The answer to `PATCH /users/me/handle`.
class HandleChanged {
  const HandleChanged({required this.handle, this.previousHandle, this.nextChangeAt});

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
