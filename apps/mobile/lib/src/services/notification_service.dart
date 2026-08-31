import '../core/api_client.dart';
import '../models/notification.dart';

/// Notifications. The list endpoint returns a bare array, newest first.
class NotificationService {
  NotificationService(this._api);

  final NexoraApiClient _api;

  /// [tab] filters server-side: `ALL`, `MENTIONS`, `REQUESTS`, `SECURITY`.
  ///
  /// Filtered on the server rather than in the client, because a client-side filter over one page would
  /// show three mentions out of forty rows and call it "all your mentions".
  Future<List<AppNotification>> list({DateTime? before, int limit = 30, String? tab}) async {
    final query = <String>['limit=$limit'];
    if (tab != null && tab != 'ALL') {
      query.add('tab=${Uri.encodeQueryComponent(tab)}');
    }
    if (before != null) {
      query.add('before=${Uri.encodeQueryComponent(before.toUtc().toIso8601String())}');
    }
    final json = await _api.get('/api/v1/notifications?${query.join('&')}');
    // Tolerate either a bare array or a paged envelope, since notification list shapes have been a
    // source of confusion in this repo before.
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map(AppNotification.fromJson)
        .toList(growable: false);
  }

  /// The unread badge count. Returns 0 on any failure — a badge is not worth failing a screen over.
  Future<int> unreadCount() async {
    try {
      final json = await _api.get('/api/v1/notifications/unread-count');
      if (json is Map<String, dynamic>) {
        return (json['count'] as num?)?.toInt() ?? (json['unread'] as num?)?.toInt() ?? 0;
      }
    } catch (_) {
      // Non-fatal.
    }
    return 0;
  }

  Future<void> markRead(String id) async {
    await _api.post('/api/v1/notifications/${Uri.encodeComponent(id)}/read');
  }

  Future<void> markAllRead() async {
    await _api.post('/api/v1/notifications/read-all');
  }
}
