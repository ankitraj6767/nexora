import '../core/api_client.dart';
import '../models/cursor_page.dart';
import '../models/message.dart';
import '../models/short_video.dart';
import '../models/story.dart';

/// What `POST /stories/{id}/replies` returns: the message it created and the conversation it is in.
class StoryReply {
  const StoryReply({required this.conversationId, required this.message});

  final String conversationId;
  final Message message;

  factory StoryReply.fromJson(Map<String, dynamic> json) => StoryReply(
        conversationId: json['conversationId'] as String? ?? '',
        message: Message.fromJson(json['message'] as Map<String, dynamic>),
      );
}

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

  /// The author's own expired stories, newest first, cursor-paged. There is no parameter for whose archive:
  /// the server only ever returns the caller's.
  Future<CursorPage<Story>> archivePage({String? cursor, int limit = 30}) async {
    final json = await _api.get('/api/v1/stories/archive', query: {'limit': limit, 'cursor': cursor});
    if (json is Map<String, dynamic>) return CursorPage.fromJson(json, Story.fromJson);
    return CursorPage.fromArray(json, Story.fromJson);
  }

  /// The first page of the archive, for the stories index's preview strip.
  Future<List<Story>> archive({int limit = 30}) async => (await archivePage(limit: limit)).items;

  // ------------------------------------------------------------ interactions

  /// Votes in a story's poll sticker (`PUT /stories/{id}/polls/{stickerId}/vote`). One vote per person; a
  /// repeat of the same answer is idempotent. Returns the poll with the tally a voter may now see.
  Future<StoryPollResults> votePoll(String storyId, String stickerId, int optionIndex) async {
    final json = await _api.put(
      '/api/v1/stories/${Uri.encodeComponent(storyId)}/polls/${Uri.encodeComponent(stickerId)}/vote',
      body: {'optionIndex': optionIndex},
    );
    return StoryPollResults.fromJson(json as Map<String, dynamic>);
  }

  /// Replies to a story with a direct message to its author. Every messaging rule applies server-side —
  /// who may message whom, blocks, and message requests — so a refusal surfaces as the server's error.
  Future<StoryReply> reply(String storyId, String body, {String? clientId}) async {
    final json = await _api.post('/api/v1/stories/${Uri.encodeComponent(storyId)}/replies', body: {
      'body': body,
      'clientId': ?clientId,
    });
    return StoryReply.fromJson(json as Map<String, dynamic>);
  }

  /// Sets the viewer's reaction on a story (`PUT /reactions/STORY/{id}`); a state set, so a retry converges.
  Future<void> react(String storyId, String reactionType) => _api.put(
        '/api/v1/reactions/STORY/${Uri.encodeComponent(storyId)}',
        body: {'reactionType': reactionType},
      );

  Future<void> unreact(String storyId) =>
      _api.delete('/api/v1/reactions/STORY/${Uri.encodeComponent(storyId)}');

  // -------------------------------------------------------------- highlights

  /// One account's highlights in profile order, gated by profile visibility and blocks server-side.
  Future<List<StoryHighlight>> highlights(String userId) async {
    final json = await _api.get('/api/v1/stories/users/${Uri.encodeComponent(userId)}/highlights');
    return _array(json).map(StoryHighlight.fromJson).toList(growable: false);
  }

  /// One highlight with the stories in it the caller may see, each re-gated at read time.
  Future<StoryHighlightDetail> highlight(String highlightId) async {
    final json = await _api.get('/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}');
    return StoryHighlightDetail.fromJson(json as Map<String, dynamic>);
  }

  Future<StoryHighlight> createHighlight({
    required String title,
    required List<String> storyIds,
    String? audience,
    String? coverStoryId,
  }) async {
    final json = await _api.post('/api/v1/stories/highlights', body: {
      'title': title,
      'storyIds': storyIds,
      'audience': ?audience,
      'coverStoryId': ?coverStoryId,
    });
    return StoryHighlight.fromJson(json as Map<String, dynamic>);
  }

  /// Renames, re-audiences or re-covers. Absent fields are unchanged.
  Future<StoryHighlight> updateHighlight(
    String highlightId, {
    String? title,
    String? audience,
    String? coverStoryId,
  }) async {
    final json = await _api.patch('/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}', body: {
      'title': ?title,
      'audience': ?audience,
      'coverStoryId': ?coverStoryId,
    });
    return StoryHighlight.fromJson(json as Map<String, dynamic>);
  }

  /// Sets the profile order; must list every one of the caller's highlights once.
  Future<List<StoryHighlight>> reorderHighlights(List<String> highlightIds) async {
    final json = await _api.put('/api/v1/stories/highlights/order', body: {'highlightIds': highlightIds});
    return _array(json).map(StoryHighlight.fromJson).toList(growable: false);
  }

  Future<void> deleteHighlight(String highlightId) =>
      _api.delete('/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}');

  /// Adds one of the caller's stories (live or archived) to the end of a highlight. Idempotent.
  Future<StoryHighlight> addToHighlight(String highlightId, String storyId) async {
    final json = await _api.post(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}/stories',
      body: {'storyId': storyId},
    );
    return StoryHighlight.fromJson(json as Map<String, dynamic>);
  }

  /// Takes a story out of a highlight; the story itself is untouched. Idempotent.
  Future<void> removeFromHighlight(String highlightId, String storyId) => _api.delete(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}/stories/${Uri.encodeComponent(storyId)}');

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
