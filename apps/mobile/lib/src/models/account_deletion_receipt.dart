/// Canonical, minimal account deletion receipts. Request identifiers are checked and discarded.
final _requestId = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  caseSensitive: false,
);
final _utcInstant = RegExp(
  r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$',
);

DateTime? _canonicalInstant(Object? raw) {
  if (raw is! String || _utcInstant.matchAsPrefix(raw)?.end != raw.length) return null;
  final parsed = DateTime.tryParse(raw);
  return parsed != null &&
          parsed.isUtc &&
          parsed.toIso8601String().substring(0, 19) == raw.substring(0, 19)
      ? parsed
      : null;
}

bool _receiptId(Object? value) =>
    value is String && _requestId.matchAsPrefix(value)?.end == value.length;

/// The native 202 body confirms scheduling, not that the account was permanently deleted.
DateTime? scheduledDeletionDate(Object? body) {
  if (body is! Map<String, dynamic> ||
      !_receiptId(body['requestId']) ||
      body['deactivatedNow'] != true) {
    return null;
  }
  return _canonicalInstant(body['effectiveAt']);
}
