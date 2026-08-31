import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/short_video.dart';
import '../models/story.dart';

/// Stories, and the immersive short-video feed.
///
/// One service because they share a shape — vertical, ephemeral-feeling, media-first — and because both
/// report view telemetry that has to be sent honestly or not at all.
class StoryService {
  StoryService(this._api);

  final NexoraApiClient _api;

  // ------------------------------------------------------------------ stories

  /// The tray, grouped by author with an unwatched count per author.
  Future<List<StoryTrayEntry>> tray() async {
    final json = await _api.get('/api/v1/stories/tray');
    return _array(json).map(StoryTrayEntry.fromJson).toList(growable: false);
  }

  /// One author's live stories, oldest first, which is the order a viewer plays them in.
  Future<List<Story>> byAuthor(String userId) async {
    final json = await _api.get('/api/v1/stories/users/${Uri.encodeComponent(userId)}');
    return _array(json).map(Story.fromJson).toList(growable: false);
  }

  Future<Story> byId(String storyId) async {
    final json = await _api.get('/api/v1/stories/${Uri.encodeComponent(storyId)}');
    return Story.fromJson(json as Map<String, dynamic>);
  }

  /// The author's own expired stories.
  Future<List<Story>> archive({int limit = 30}) async {
    final json = await _api.get('/api/v1/stories/archive', query: {'limit': limit});
    return _array(json).map(Story.fromJson).toList(growable: false);
  }

  /// Creates a story.
  ///
  /// The audience set is deliberately four values rather than six: `PRIVATE` is a note to self and
  /// `CUSTOM` needs a per-item member list that the tray's grouped read cannot batch.
  Future<Story> create({
    required String kind,
    String? mediaAssetId,
    String? textBody,
    String? background,
    String audience = 'FOLLOWERS',
    List<StorySticker>? stickers,
  }) async {
    final json = await _api.post('/api/v1/stories', body: {
      'kind': kind,
      'audience': audience,
      'mediaAssetId': ?mediaAssetId,
      'textBody': ?textBody,
      'background': ?background,
      if (stickers != null && stickers.isNotEmpty)
        'stickers': stickers.map((sticker) => sticker.toJson()).toList(),
    });
    return Story.fromJson(json as Map<String, dynamic>);
  }

  Future<void> delete(String storyId) =>
      _api.delete('/api/v1/stories/${Uri.encodeComponent(storyId)}');

  /// Records that this viewer watched a story.
  ///
  /// Fire-and-forget: it drives the author's viewer list and the tray's unwatched ring, and a lost
  /// record is invisible. Failing the viewer over it would not be.
  Future<void> markViewed(String storyId) async {
    try {
      await _api.post('/api/v1/stories/${Uri.encodeComponent(storyId)}/views');
    } catch (_) {
      // Telemetry, not a user action.
    }
  }

  /// Who watched — author-only, enforced server-side.
  Future<List<StoryViewer>> viewers(String storyId, {int limit = 50}) async {
    final json = await _api.get('/api/v1/stories/${Uri.encodeComponent(storyId)}/viewers',
        query: {'limit': limit});
    return _array(json).map(StoryViewer.fromJson).toList(growable: false);
  }

  // -------------------------------------------------------------- short video

  /// The immersive feed. **Strictly chronological** and documented as such on the endpoint — ranking it
  /// needs the telemetry this module has only just begun collecting, so the client must not present it
  /// as personalised.
  Future<CursorPage<ShortVideo>> reelFeed({String? cursor, int limit = 10}) async {
    final json = await _api.get('/api/v1/shortvideos/feed', query: {'limit': limit, 'cursor': cursor});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, ShortVideo.fromJson);
    return CursorPage.fromArray(json, ShortVideo.fromJson);
  }

  Future<ShortVideo> reelById(String itemId) async {
    final json = await _api.get('/api/v1/shortvideos/${Uri.encodeComponent(itemId)}');
    return ShortVideo.fromJson(json as Map<String, dynamic>);
  }

  Future<CursorPage<ShortVideo>> reelsByAuthor(String userId, {String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/shortvideos/users/${Uri.encodeComponent(userId)}',
        query: {'limit': limit, 'cursor': cursor});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, ShortVideo.fromJson);
    return CursorPage.fromArray(json, ShortVideo.fromJson);
  }

  Future<ShortVideo> createReel({
    required String mediaAssetId,
    String? caption,
    String? coverMediaId,
    int? durationMs,
    String audience = 'PUBLIC',
    String? language,
  }) async {
    final json = await _api.post('/api/v1/shortvideos', body: {
      'mediaAssetId': mediaAssetId,
      'audience': audience,
      'caption': ?caption,
      'coverMediaId': ?coverMediaId,
      'durationMs': ?durationMs,
      'language': ?language,
    });
    return ShortVideo.fromJson(json as Map<String, dynamic>);
  }

  Future<void> deleteReel(String itemId) =>
      _api.delete('/api/v1/shortvideos/${Uri.encodeComponent(itemId)}');

  /// Reports a watch event.
  ///
  /// This is future training data, so it is reported truthfully: a `COMPLETE` is sent when playback
  /// actually reached the end, never when a card was merely scrolled past. A fabricated completion is a
  /// poisoned example, not a harmless metric.
  Future<void> recordWatch(
    String itemId, {
    required WatchEvent event,
    int? positionMs,
    int? watchedMs,
  }) async {
    try {
      await _api.post('/api/v1/shortvideos/${Uri.encodeComponent(itemId)}/watch', body: {
        'event': event.wire,
        'positionMs': ?positionMs,
        'watchedMs': ?watchedMs,
      });
    } catch (_) {
      // Telemetry.
    }
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}
