import '../core/api_client.dart';
import '../models/feed.dart';

/// The feeds. Home is ranked; following and friends are strictly chronological.
class FeedService {
  FeedService(this._api);

  final NexoraApiClient _api;

  Future<FeedPage> home({DateTime? before, int limit = 20}) =>
      _read('', before, limit);

  /// A fresh HOME chain negotiates the server's additive route once. Every
  /// continuation carries its own transport type; there is no mid-chain
  /// fallback, even if the flag changes or the server rejects a token.
  Future<HomeFeedWindow> homeWindow({
    HomeFeedCursor? cursor,
    int limit = 20,
    bool Function()? scopeCurrent,
  }) async {
    void requireCurrent() {
      if (scopeCurrent?.call() == false) {
        throw const FormatException('Home window retired');
      }
    }

    requireCurrent();
    if (cursor is LegacyHomeCursor) {
      return HomeFeedWindow.legacy(
        await home(before: cursor.before, limit: limit),
      );
    }
    if (cursor == null) {
      final config = await _readFeedJson('/api/v1/meta/config', fresh: true);
      requireCurrent();
      final capabilities = config['capabilities'];
      if (config.containsKey('capabilities') &&
          capabilities is! Map<String, dynamic>) {
        throw const FormatException('Unconfirmed Home capability');
      }
      final flags = capabilities as Map<String, dynamic>?;
      final enabled = flags?['rankedHomeContinuation'];
      if (flags?.containsKey('rankedHomeContinuation') == true &&
          enabled is! bool) {
        throw const FormatException('Unconfirmed Home capability');
      }
      if (enabled != true) {
        return HomeFeedWindow.legacy(await home(limit: limit));
      }
    }
    final token = cursor is RankedHomeCursor ? cursor.token : null;
    if (token != null && token.trim().isEmpty) {
      throw const FormatException('Invalid ranked Home continuation');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?token},
    ).query;
    final raw = await _readFeedJson(
      '/api/v1/feed/home/page?$query',
      fresh: true,
    );
    final result = HomeFeedWindow.ranked(raw, limit: limit);
    if (token != null &&
        result.cursor is RankedHomeCursor &&
        (result.cursor as RankedHomeCursor).token == token) {
      throw const FormatException('Ranked Home continuation did not advance');
    }
    return result;
  }

  /// Backend-first additive Following/Friends/Communities pagination. A new native
  /// client never treats an unavailable signed route as permission to
  /// switch to the old timestamp path; old clients keep the legacy methods.
  Future<ChronologicalFeedWindow> chronologicalWindow(
    ChronologicalFeedKind kind, {
    ChronologicalFeedCursor? cursor,
    int limit = 20,
    bool Function()? scopeCurrent,
  }) async {
    final epoch = _api.credentialEpoch, session = _api.sessionGeneration;
    void requireCurrent() {
      if (!_api.hasSession ||
          epoch != _api.credentialEpoch ||
          session != _api.sessionGeneration ||
          scopeCurrent?.call() == false) {
        throw const FormatException('Chronological feed retired');
      }
    }

    requireCurrent();
    if (cursor != null &&
        (cursor.kind != kind || cursor.token.trim().isEmpty)) {
      throw const FormatException('Invalid chronological feed continuation');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor?.token},
    ).query;
    final raw = await _readFeedJson(
      '/api/v1/feed/${kind.name}/page?$query',
      fresh: true,
    );
    requireCurrent();
    final window = ChronologicalFeedWindow.exact(raw, kind: kind, limit: limit);
    if (cursor != null && window.cursor?.token == cursor.token) {
      throw const FormatException(
        'Chronological feed continuation did not advance',
      );
    }
    return window;
  }

  Future<FeedPage> following({DateTime? before, int limit = 20}) =>
      _read('/following', before, limit);
  Future<FeedPage> friends({DateTime? before, int limit = 20}) =>
      _read('/friends', before, limit);

  /// Posts from communities the viewer is an active member of, newest first and unranked.
  Future<FeedPage> communities({DateTime? before, int limit = 20}) =>
      _read('/communities', before, limit);

  /// Recommended public posts from accounts the viewer does not follow, ranked by the discover formula. Pages by
  /// `before` like the others.
  Future<FeedPage> discover({DateTime? before, int limit = 20}) =>
      _read('/discover', before, limit);

  Future<FeedPage> _read(String suffix, DateTime? before, int limit) async {
    final query = <String>['limit=$limit'];
    if (before != null) {
      query.add(
        'before=${Uri.encodeQueryComponent(before.toUtc().toIso8601String())}',
      );
    }
    final json = await _readFeedJson('/api/v1/feed$suffix?${query.join('&')}');
    final page = FeedPage.fromJson(
      json,
      expectedKind: suffix.isEmpty ? 'HOME' : suffix.substring(1).toUpperCase(),
    );
    if (before != null &&
        page.nextCursor != null &&
        !page.nextCursor!.isBefore(before)) {
      throw const FormatException('Feed continuation did not advance');
    }
    return page;
  }

  Future<Map<String, dynamic>> _readFeedJson(
    String path, {
    bool fresh = false,
  }) async {
    String? contentType;
    var partial = false;
    final json = await _api.readExactSession(
      path,
      fresh: fresh,
      onHeaders: (headers) {
        for (final entry in headers.entries) {
          switch (entry.key.toLowerCase()) {
            case 'content-type':
              contentType = entry.value;
            case 'content-range' || 'x-next-cursor':
              partial = true;
          }
        }
      },
    );
    if (json is! Map<String, dynamic> ||
        partial ||
        contentType?.split(';').first.trim().toLowerCase() !=
            'application/json') {
      throw const FormatException('Unconfirmed feed');
    }
    return json;
  }

  /// Reports which posts were shown, feeding the repetition penalty. Fire-and-forget: a failure here
  /// must never block rendering, so it swallows everything.
  Future<void> recordImpressions(List<String> postIds) async {
    if (postIds.isEmpty) return;
    try {
      final valid = RegExp(
        r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
      );
      final ids = postIds.where(valid.hasMatch).toSet().toList(growable: false);
      if (ids.isEmpty || ids.length > 200) return;
      await _api.postExactSessionNoContent(
        '/api/v1/feed/impressions',
        body: {'postIds': ids},
      );
    } catch (_) {
      // Telemetry, not a user action. Losing a batch is invisible and harmless.
    }
  }
}
