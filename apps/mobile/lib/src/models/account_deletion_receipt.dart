/// Canonical, minimal account deletion receipts. Request identifiers are checked and discarded.
final _requestId = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  caseSensitive: false,
);
final _utcInstant = RegExp(r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$');

DateTime? _canonicalInstant(Object? raw) {
  if (raw is! String || _utcInstant.matchAsPrefix(raw)?.end != raw.length) {
    return null;
  }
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

/// Outer null means unavailable, never NONE. A known OPEN carries the
/// current exact request and authoritative cancellability.
typedef OwnDeletionRequest = ({
  String requestId,
  String phase,
  DateTime? effectiveAt,
  bool cancellable,
});
typedef OwnDeletionStatus = ({OwnDeletionRequest? request});

OwnDeletionStatus? parseOwnDeletionStatus(Object? body) {
  if (body is! Map<String, dynamic>) return null;
  final state = body['state'], request = body['request'];
  if (state == 'NONE' && request == null) return (request: null);
  if (state != 'OPEN' ||
      request is! Map<String, dynamic> ||
      !_receiptId(request['requestId'])) {
    return null;
  }
  final phase = request['phase'], cancellable = request['cancellable'];
  final rawAt = request['effectiveAt'], at = _canonicalInstant(rawAt);
  if (phase is! String ||
      !const {'RECEIVED', 'VERIFIED', 'IN_PROGRESS'}.contains(phase) ||
      cancellable is! bool ||
      (phase == 'IN_PROGRESS' && cancellable) ||
      (rawAt != null && at == null)) {
    return null;
  }
  return (
    request: (
      requestId: request['requestId'] as String,
      phase: phase,
      effectiveAt: at,
      cancellable: cancellable,
    ),
  );
}
