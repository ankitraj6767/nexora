import '../core/api_client.dart';
import '../core/local_store.dart';
import '../models/notification.dart';
import '../models/user_summary.dart';

/// Notifications. The list endpoint returns a bare array, newest first.
class NotificationService {
  NotificationService(this._api, [this._store]);

  final NexoraApiClient _api;

  /// Where the first page of the ALL tab is kept for offline display. Optional for unit tests.
  final LocalStore? _store;

  List<dynamic>? _lastFirstPage;

  /// The first page of the ALL tab as last fetched, with the accounts it names, or null when nothing was
  /// cached. Read only when the list cannot be fetched.
  Future<({List<AppNotification> items, Map<String, UserSummary> actors})?> cached() async {
    final snapshot = await _store?.readCachedNotifications();
    if (snapshot == null) return null;
    final items = <AppNotification>[];
    for (final row in (snapshot['items'] as List<dynamic>? ?? const []).whereType<Map<String, dynamic>>()) {
      try {
        items.add(AppNotification.fromJson(row));
      } catch (_) {
        // A row that no longer parses is skipped; the rest are still worth showing.
      }
    }
    Map<String, UserSummary> actors;
    try {
      actors = UserSummary.indexById(snapshot['actors']);
    } catch (_) {
      actors = const {};
    }
    return (items: items, actors: actors);
  }

  /// Stores the ALL tab's first page (from the last [list]) together with its hydrated [actors], so the
  /// offline copy shows names rather than "Someone".
  Future<void> remember(Map<String, UserSummary> actors) async {
    final page = _lastFirstPage;
    final store = _store;
    if (page == null || store == null) return;
    await store.writeCachedNotifications({
      'items': page,
      'actors': [
        for (final actor in actors.values)
          {
            'userId': actor.userId,
            'handle': ?actor.handle,
            'displayName': ?actor.displayName,
            'avatarMediaId': ?actor.avatarMediaId,
            'verified': actor.verified,
          },
      ],
    });
  }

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
    if (before == null && (tab == null || tab == 'ALL')) _lastFirstPage = items;
    return items
        .whereType<Map<String, dynamic>>()
        .map(AppNotification.fromJson)
        .toList(growable: false);
  }

  /// The exact current owner's unread count; null leaves the existing badge untouched.
  Future<int?> unreadCount() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/notifications/unread-count',
        onHeaders: (headers) {
          final type = headers['content-type'];
          complete = type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() == 'application/json' &&
              !headers.containsKey('content-range');
        },
      );
      if (!complete || json is! Map<String, dynamic>) return null;
      final unread = json['unread'];
      // Native UnreadResponse uses a long; never coerce a float, string or unsafe web integer.
      return unread is int && unread >= 0 && unread <= 9007199254740991
          ? unread
          : null;
    } catch (_) {
      // Non-fatal, but the absence of a receipt cannot clear a badge.
      return null;
    }
  }

  /// How many distinct people a grouped row stands for — `GET /notifications/groups/{groupId}`'s `actorCount`,
  /// for "Priya and 4 others". Null on any failure: a row falls back to naming only its latest actor.
  Future<int?> groupActorCount(String groupId) async {
    try {
      final json = await _api.get('/api/v1/notifications/groups/${Uri.encodeComponent(groupId)}');
      if (json is Map<String, dynamic>) return (json['actorCount'] as num?)?.toInt();
    } catch (_) {
      // Decoration, never worth failing the list over.
    }
    return null;
  }

  Future<void> markRead(String id) async {
    await _api.post('/api/v1/notifications/${Uri.encodeComponent(id)}/read');
  }

  Future<void> markAllRead() async {
    await _api.post('/api/v1/notifications/read-all');
  }
}
