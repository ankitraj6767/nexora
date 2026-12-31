import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/notification.dart';
import '../models/user_summary.dart';

/// A single list request and its raw first-page snapshot. Actor hydration is
/// attached to this exact page rather than an app-global "last page" variable.
class NotificationPage {
  NotificationPage._(
    this.items,
    this._rows,
    this._viewer,
    this._session,
    this._cacheGeneration,
    this._sequence,
    this._cacheable,
    this.nextCursor,
  );

  final List<AppNotification> items;
  final List<dynamic> _rows;
  final String? _viewer;
  final int _session;
  final int? _cacheGeneration;
  final int _sequence;
  final bool _cacheable;
  final String? nextCursor;
}

/// Notifications. The list endpoint returns a bare array, newest first.
class NotificationService {
  NotificationService(this._api, [this._store, this._viewerId]);

  final NexoraApiClient _api;
  final LocalStore? _store;
  final String? Function()? _viewerId;
  int _allSequence = 0;

  /// The first page of the ALL tab as last fetched by this viewer, or null
  /// when nothing verified for this viewer was cached.
  Future<({List<AppNotification> items, Map<String, UserSummary> actors})?>
  cached() async {
    final store = _store;
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final generation = store?.privatePageGeneration;
    if (store == null || viewer == null) return null;
    final snapshot = await store.readCachedNotifications(viewerId: viewer);
    if (snapshot == null ||
        viewer != _viewerId?.call() ||
        session != _api.sessionGeneration ||
        generation != store.privatePageGeneration) {
      return null;
    }
    final rawItems = snapshot['items'];
    if (rawItems is! List) return null;
    final items = <AppNotification>[];
    for (final row in rawItems.whereType<Map<String, dynamic>>()) {
      try {
        items.add(AppNotification.fromJson(row));
      } catch (_) {
        // A row that no longer parses is skipped; the rest are still worth showing.
      }
    }
    Map<String, UserSummary> actors;
    try {
      final ids = items.map((item) => item.actorId).whereType<String>().toSet();
      actors = Map.of(UserSummary.indexById(snapshot['actors']))
        ..removeWhere((id, _) => !ids.contains(id));
    } catch (_) {
      actors = const {};
    }
    return (items: items, actors: actors);
  }

  /// Persist precisely the ALL page whose actors were hydrated together.
  Future<void> remember(
    NotificationPage page,
    Map<String, UserSummary> actors,
  ) async {
    final store = _store;
    final viewer = page._viewer;
    final generation = page._cacheGeneration;
    if (store == null ||
        viewer == null ||
        generation == null ||
        !page._cacheable ||
        viewer != _viewerId?.call() ||
        page._session != _api.sessionGeneration ||
        page._sequence != _allSequence ||
        generation != store.privatePageGeneration) {
      return;
    }
    final ids = page.items
        .map((item) => item.actorId)
        .whereType<String>()
        .toSet();
    await store.writeCachedNotifications(
      {
        'items': page._rows,
        'actors': [
          for (final actor in actors.values)
            if (ids.contains(actor.userId))
              {
                'userId': actor.userId,
                'handle': ?actor.handle,
                'displayName': ?actor.displayName,
                'avatarMediaId': ?actor.avatarMediaId,
                'verified': actor.verified,
              },
        ],
      },
      viewerId: viewer,
      generation: generation,
    );
  }

  /// [tab] filters server-side: ALL, MENTIONS, REQUESTS, SECURITY.
  /// Keep the original first-page payload and scope bound to this request.
  Future<NotificationPage> readPage({
    DateTime? before,
    int limit = 30,
    String? tab,
    bool cursorPaging = false,
    String? cursor,
    bool allowLegacyFirstPage = true,
  }) async {
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final generation = _store?.privatePageGeneration;
    final cacheable =
        before == null && cursor == null && (tab == null || tab == 'ALL');
    final sequence = cacheable ? ++_allSequence : _allSequence;
    final query = <String>['limit=$limit'];
    if (tab != null && tab != 'ALL') {
      query.add('tab=${Uri.encodeQueryComponent(tab)}');
    }
    if (before != null) {
      query.add(
        'before=${Uri.encodeQueryComponent(before.toUtc().toIso8601String())}',
      );
    }
    dynamic json;
    String? nextCursor;
    if (cursorPaging) {
      if (cursor != null) {
        query.add('cursor=${Uri.encodeQueryComponent(cursor)}');
      }
      try {
        json = await _api.get('/api/v1/notifications/page?${query.join('&')}');
        if (json is! Map<String, dynamic> ||
            !json.containsKey('nextCursor') ||
            (json['nextCursor'] != null &&
                (json['nextCursor'] is! String ||
                    (json['nextCursor'] as String).isEmpty))) {
          throw const FormatException('Invalid Activity cursor.');
        }
        nextCursor = json['nextCursor'] as String?;
      } on ApiException catch (error) {
        // Older servers have only the legacy first page; never downgrade an
        // active continuation or turn another failure into an empty page.
        if (!allowLegacyFirstPage ||
            cursor != null ||
            error.status != 404 ||
            session != _api.sessionGeneration ||
            viewer != _viewerId?.call()) {
          rethrow;
        }
        json = await _api.get('/api/v1/notifications?${query.join('&')}');
      }
    } else {
      json = await _api.get('/api/v1/notifications?${query.join('&')}');
    }
    if (viewer != _viewerId?.call() || session != _api.sessionGeneration) {
      throw ApiException(
        status: 409,
        code: 'SESSION_SCOPE_RETIRED',
        message: 'The signed-in session changed. Open Activity again.',
      );
    }
    final raw = json is List
        ? json
        : (json is Map<String, dynamic> ? json['items'] : null);
    if (raw is! List || raw.any((row) => row is! Map<String, dynamic>)) {
      throw const FormatException('Invalid Activity page.');
    }
    final parsed = raw
        .cast<Map<String, dynamic>>()
        .map(AppNotification.fromJson)
        .toList(growable: false);
    return NotificationPage._(
      parsed,
      raw,
      viewer,
      session,
      generation,
      sequence,
      cacheable,
      nextCursor,
    );
  }

  /// The exact current owner's unread count; null leaves the existing badge untouched.
  Future<int?> unreadCount() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/notifications/unread-count',
        onHeaders: (headers) {
          final type = headers['content-type'];
          complete =
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() ==
                  'application/json' &&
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
      final json = await _api.get(
        '/api/v1/notifications/groups/${Uri.encodeComponent(groupId)}',
      );
      if (json is Map<String, dynamic>) {
        return (json['actorCount'] as num?)?.toInt();
      }
    } catch (_) {
      // Decoration, never worth failing the list over.
    }
    return null;
  }

  static ApiException _readUnconfirmed() => ApiException(
    status: 409,
    code: 'NOTIFICATION_READ_UNCONFIRMED',
    message:
        'The notification read status could not be confirmed. Refresh to check it.',
  );

  bool _readScopeCurrent(String? viewer, int epoch) =>
      _api.hasSession &&
      epoch == _api.credentialEpoch &&
      viewer == _viewerId?.call() &&
      (_viewerId == null || viewer != null);

  Future<void> markRead(String id) async {
    final viewer = _viewerId?.call();
    final epoch = _api.credentialEpoch;
    if (!_readScopeCurrent(viewer, epoch)) throw _readUnconfirmed();
    await _api.postExactSession(
      '/api/v1/notifications/${Uri.encodeComponent(id)}/read',
      expectedStatus: 204,
    );
    if (!_readScopeCurrent(viewer, epoch)) throw _readUnconfirmed();
  }

  Future<int> markAllRead() async {
    final viewer = _viewerId?.call();
    final epoch = _api.credentialEpoch;
    if (!_readScopeCurrent(viewer, epoch)) throw _readUnconfirmed();
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/notifications/read-all',
      expectedStatus: 200,
      onHeaders: (headers) {
        final type = headers['content-type'];
        whole =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !headers.containsKey('content-range');
      },
    );
    if (!_readScopeCurrent(viewer, epoch) ||
        !whole ||
        json is! Map<String, dynamic>) {
      throw _readUnconfirmed();
    }
    final marked = json['marked'];
    if (marked is! int || marked < 0 || marked > 9007199254740991) {
      throw _readUnconfirmed();
    }
    return marked;
  }
}
