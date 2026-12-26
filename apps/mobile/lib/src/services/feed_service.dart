import '../core/api_client.dart';
import '../models/feed.dart';

/// The feeds. Home is ranked; following and friends are strictly chronological.
class FeedService {
  FeedService(this._api);

  final NexoraApiClient _api;

  Future<FeedPage> home({DateTime? before, int limit = 20}) =>
      _read('', before, limit);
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
    String? contentType;
    var partial = false;
    final json = await _api.readExactSession(
      '/api/v1/feed$suffix?${query.join('&')}',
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
