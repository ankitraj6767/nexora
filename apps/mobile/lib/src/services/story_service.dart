import 'dart:math';

import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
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
  StoryService(this._api, [this._store, this._viewerId]);

  final LocalStore? _store;
  final String? Function()? _viewerId;
  final _replyRandom = Random.secure();

  final NexoraApiClient _api;

  // ------------------------------------------------------------------ stories

  /// The tray, grouped by author with an unwatched count per author.
  Future<List<StoryTrayEntry>> tray() async {
    final json = await _api.get('/api/v1/stories/tray');
    return _array(json).map(StoryTrayEntry.fromJson).toList(growable: false);
  }

  /// One author's live stories, oldest first, which is the order a viewer plays them in.
  Future<List<Story>> byAuthor(String userId) async {
    final json = await _api.get(
      '/api/v1/stories/users/${Uri.encodeComponent(userId)}',
    );
    return _array(json).map(Story.fromJson).toList(growable: false);
  }

  Future<Story> byId(String storyId) async {
    final json = await _api.get(
      '/api/v1/stories/${Uri.encodeComponent(storyId)}',
    );
    return Story.fromJson(json as Map<String, dynamic>);
  }

  static final _storyReportTime = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
  );
  static DateTime? _reportInstant(Object? raw) {
    if (raw is! String || _storyReportTime.firstMatch(raw)?.end != raw.length) {
      return null;
    }
    final value = DateTime.tryParse(raw);
    if (value == null ||
        !value.isUtc ||
        value.toIso8601String().substring(0, 19) != raw.substring(0, 19)) {
      return null;
    }
    return value;
  }

  static bool reportableStoryIdentity(
    Story story,
    String? viewerId, {
    DateTime? now,
  }) {
    final expiry = story.expiresAt;
    return viewerId != null &&
        viewerId.isNotEmpty &&
        viewerId.toLowerCase() != story.authorId.toLowerCase() &&
        _reelReportUuid.hasMatch(story.id) &&
        _reelReportUuid.hasMatch(story.authorId) &&
        const ['PHOTO', 'VIDEO', 'TEXT'].contains(story.kind) &&
        story.archivedAt == null &&
        expiry != null &&
        story.createdAt.isBefore(expiry) &&
        expiry.isAfter(now ?? DateTime.now());
  }

  /// Current, non-own live STORY identity. Archived highlights are still
  /// readable on their own route but are not reportable through this target.
  Future<bool> verifyStoryReportIdentity(Story story, String viewerId) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        _api.hasSession &&
        _viewerId?.call() == viewerId &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch &&
        reportableStoryIdentity(story, viewerId);
    if (!current()) return false;
    var whole = false;
    try {
      final raw = await _api.readExactSession(
        '/api/v1/stories/${Uri.encodeComponent(story.id)}',
        fresh: true,
        onHeaders: (h) => whole = _wholeHighlightJson(h),
      );
      if (!current() ||
          !whole ||
          raw is! Map<String, dynamic> ||
          raw['id'] != story.id ||
          raw['authorId'] != story.authorId ||
          raw['kind'] != story.kind ||
          raw['archivedAt'] != null) {
        return false;
      }
      final created = _reportInstant(raw['createdAt']),
          expiry = _reportInstant(raw['expiresAt']);
      return created != null &&
          expiry != null &&
          created == story.createdAt &&
          expiry == story.expiresAt &&
          created.isBefore(expiry) &&
          expiry.isAfter(DateTime.now());
    } catch (_) {
      return false;
    }
  }

  /// The author's own expired stories, newest first, cursor-paged. There is no parameter for whose archive:
  /// the server only ever returns the caller's.
  Future<CursorPage<Story>> archivePage({
    String? cursor,
    int limit = 30,
  }) async {
    var whole = false;
    final path = Uri(
      path: '/api/v1/stories/archive',
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).toString();
    final json = await _api.readExactSession(
      path,
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
    );
    // The server's Page includes an explicit nullable nextCursor. A bare
    // array, partial page or malformed cursor cannot confirm exhaustion.
    if (!whole ||
        json is! Map<String, dynamic> ||
        json['items'] is! List ||
        !json.containsKey('nextCursor')) {
      throw const FormatException('Invalid own archive page.');
    }
    final next = json['nextCursor'];
    if (next != null &&
        (next is! String || next.isEmpty || next.length > 8192)) {
      throw const FormatException('Invalid archive cursor.');
    }
    final rows = <Story>[];
    final ids = <String>{};
    for (final row in json['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_highlightUuid.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['authorId'] is! String) {
        throw const FormatException('Invalid archive story.');
      }
      rows.add(Story.fromJson(row));
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  /// The first page of the archive, for the stories index's preview strip.
  Future<List<Story>> archive({int limit = 30}) async =>
      (await archivePage(limit: limit)).items;

  // ------------------------------------------------------------ interactions

  /// Votes in a story's poll sticker (`PUT /stories/{id}/polls/{stickerId}/vote`). One vote per person; a
  /// repeat of the same answer is idempotent. Returns the poll with the tally a voter may now see.
  Future<StoryPollResults> votePoll(
    String storyId,
    String stickerId,
    int optionIndex,
  ) async {
    final json = await _api.put(
      '/api/v1/stories/${Uri.encodeComponent(storyId)}/polls/${Uri.encodeComponent(stickerId)}/vote',
      body: {'optionIndex': optionIndex},
    );
    return StoryPollResults.fromJson(json as Map<String, dynamic>);
  }

  /// Replies to a story with a direct message to its author. Every messaging rule applies server-side —
  /// who may message whom, blocks, and message requests — so a refusal surfaces as the server's error.
  Future<({String body, String clientId})?> pendingReply(String storyId) async {
    final owner = _viewerId?.call();
    final session = _api.sessionGeneration;
    if (owner == null || _store == null) return null;
    final row = await _store.readStoryReplyReview(storyId, viewerId: owner);
    if (owner != _viewerId?.call() ||
        session != _api.sessionGeneration ||
        row?['body'] is! String ||
        row?['clientId'] is! String) {
      return null;
    }
    return (body: row!['body'] as String, clientId: row['clientId'] as String);
  }

  /// One immutable, durably reserved story reply. No automatic retry or
  /// new key after ambiguity, since its conversation is not yet known.
  Future<StoryReply> reply(
    String storyId,
    String body, {
    required String owner,
  }) async {
    final store = _store;
    final session = _api.sessionGeneration;
    bool current() =>
        owner == _viewerId?.call() &&
        session == _api.sessionGeneration &&
        _api.hasSession;
    if (!current() || store == null || !_highlightUuid.hasMatch(storyId)) {
      throw _replyUnconfirmed();
    }
    final generation = store.privatePageGeneration;
    final clientId =
        's${DateTime.now().microsecondsSinceEpoch}-${_replyRandom.nextInt(1 << 32)}';
    final text = body.trim();
    if (!await store.reserveStoryReplyReview(
          storyId,
          {'body': text, 'clientId': clientId},
          viewerId: owner,
          generation: generation,
        ) ||
        !current()) {
      throw _replyUnconfirmed();
    }
    try {
      var whole = false;
      final json = await _api.postExactSession(
        '/api/v1/stories/${Uri.encodeComponent(storyId)}/replies',
        expectedStatus: 201,
        body: {'body': text, 'clientId': clientId},
        onHeaders: (h) => whole = _wholeHighlightJson(h),
      );
      if (!current() ||
          !whole ||
          json is! Map<String, dynamic> ||
          json['conversationId'] is! String ||
          !_highlightUuid.hasMatch(json['conversationId'] as String) ||
          json['message'] is! Map<String, dynamic>) {
        throw _replyUnconfirmed();
      }
      final reply = StoryReply.fromJson(json);
      if (!reply.message.isStoryReply ||
          reply.message.storyId != storyId ||
          !reply.message.confirmsAttempt(
            viewerId: owner,
            conversation: reply.conversationId,
            key: clientId,
            text: text,
          )) {
        throw _replyUnconfirmed();
      }
      await store.clearStoryReplyReview(
        storyId,
        clientId,
        viewerId: owner,
        generation: generation,
      );
      if (!current()) throw _replyUnconfirmed();
      return reply;
    } on ApiException catch (error) {
      // A confirmed terminal refusal (but never a conflict) permits a
      // corrected new draft; every ambiguous outcome remains review-only.
      if (current() &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status != 409 &&
          error.code != 'SESSION_SCOPE_RETIRED') {
        await store.clearStoryReplyReview(
          storyId,
          clientId,
          viewerId: owner,
          generation: generation,
        );
      }
      rethrow;
    }
  }

  /// Read-only reconciliation from a genuinely observed own conversation.
  Future<void> reconcileOwnStoryReply(Message message) async {
    final owner = _viewerId?.call(), store = _store;
    final storyId = message.storyId, key = message.clientId;
    if (owner == null ||
        store == null ||
        !message.isStoryReply ||
        storyId == null ||
        key == null) {
      return;
    }
    final generation = store.privatePageGeneration;
    final session = _api.sessionGeneration;
    try {
      final attempt = await pendingReply(storyId);
      if (attempt == null ||
          attempt.clientId != key ||
          owner != _viewerId?.call() ||
          session != _api.sessionGeneration ||
          !message.confirmsAttempt(
            viewerId: owner,
            conversation: message.conversationId,
            key: key,
            text: attempt.body,
          )) {
        return;
      }
      await store.clearStoryReplyReview(
        storyId,
        key,
        viewerId: owner,
        generation: generation,
      );
    } catch (_) {
      // A storage failure is not proof of reconciliation.
    }
  }

  static ApiException _replyUnconfirmed() => ApiException(
    status: 409,
    code: 'STORY_REPLY_REVIEW_REQUIRED',
    message:
        'Story reply could not be confirmed. Review your messages before sending again.',
  );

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
    final json = await _api.get(
      '/api/v1/stories/users/${Uri.encodeComponent(userId)}/highlights',
    );
    return _array(json).map(StoryHighlight.fromJson).toList(growable: false);
  }

  /// One highlight with the stories in it the caller may see, each re-gated at read time.
  Future<StoryHighlightDetail> highlight(String highlightId) async {
    final json = await _api.get(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}',
    );
    return StoryHighlightDetail.fromJson(json as Map<String, dynamic>);
  }

  static final _highlightUuid = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );

  static bool _wholeHighlightJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json' &&
        !headers.containsKey('content-range') &&
        !headers.containsKey('x-next-cursor');
  }

  static ApiException _highlightUnconfirmed() => ApiException(
    status: 409,
    code: 'HIGHLIGHT_OUTCOME_UNCONFIRMED',
    message: 'Highlight change could not be confirmed. Review your highlights.',
  );

  static StoryHighlight _ownHighlightReceipt(
    Object? value,
    String owner, {
    String? id,
  }) {
    if (value is! Map<String, dynamic> ||
        value['id'] is! String ||
        !_highlightUuid.hasMatch(value['id'] as String) ||
        (id != null && value['id'] != id) ||
        value['ownerId'] != owner ||
        value['title'] is! String ||
        value['position'] is! int ||
        value['storyCount'] is! int ||
        (value['storyCount'] as int) < 0 ||
        (value['position'] as int) < 0) {
      throw _highlightUnconfirmed();
    }
    return StoryHighlight.fromJson(value);
  }

  Future<StoryHighlightDetail> ownHighlight(
    String id, {
    required String owner,
  }) async {
    var whole = false;
    final json = await _api.readExactSession(
      '/api/v1/stories/highlights/${Uri.encodeComponent(id)}',
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
    );
    if (!whole || json is! Map<String, dynamic> || json['stories'] is! List) {
      throw _highlightUnconfirmed();
    }
    final highlight = _ownHighlightReceipt(json['highlight'], owner, id: id);
    final stories = <Story>[];
    final seen = <String>{};
    for (final row in json['stories'] as List) {
      if (row is! Map<String, dynamic> ||
          row['authorId'] != owner ||
          row['id'] is! String ||
          !_highlightUuid.hasMatch(row['id'] as String) ||
          !seen.add(row['id'] as String)) {
        throw _highlightUnconfirmed();
      }
      stories.add(Story.fromJson(row));
    }
    if (stories.length != highlight.storyCount) throw _highlightUnconfirmed();
    return StoryHighlightDetail(highlight: highlight, stories: stories);
  }

  Future<StoryHighlight> createHighlight({
    required String owner,
    required String title,
    required List<String> storyIds,
    String? audience,
    String? coverStoryId,
  }) async {
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/stories/highlights',
      expectedStatus: 201,
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
      body: {
        'title': title,
        'storyIds': storyIds,
        'audience': ?audience,
        'coverStoryId': ?coverStoryId,
      },
    );
    if (!whole) throw _highlightUnconfirmed();
    final receipt = _ownHighlightReceipt(json, owner);
    if (receipt.title != title.trim() ||
        receipt.storyCount != storyIds.toSet().length ||
        (coverStoryId != null && receipt.coverStoryId != coverStoryId)) {
      throw _highlightUnconfirmed();
    }
    return receipt;
  }

  /// Renames, re-audiences or re-covers. Absent fields are unchanged.
  Future<StoryHighlight> updateHighlight(
    String highlightId, {
    required String owner,
    String? title,
    String? audience,
    String? coverStoryId,
  }) async {
    var whole = false;
    final json = await _api.patchExactSession(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}',
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
      body: {
        'title': ?title,
        'audience': ?audience,
        'coverStoryId': ?coverStoryId,
      },
    );
    if (!whole) throw _highlightUnconfirmed();
    final receipt = _ownHighlightReceipt(json, owner, id: highlightId);
    if ((title != null && receipt.title != title.trim()) ||
        (audience != null && receipt.audience != audience) ||
        (coverStoryId != null && receipt.coverStoryId != coverStoryId)) {
      throw _highlightUnconfirmed();
    }
    return receipt;
  }

  /// Sets the profile order; must list every one of the caller's highlights once.
  Future<List<StoryHighlight>> reorderHighlights(
    List<String> highlightIds, {
    required String owner,
  }) async {
    var whole = false;
    final json = await _api.putExactSession(
      '/api/v1/stories/highlights/order',
      body: {'highlightIds': highlightIds},
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
    );
    if (!whole || json is! List || json.length != highlightIds.length) {
      throw _highlightUnconfirmed();
    }
    final receipts = <StoryHighlight>[];
    for (var i = 0; i < highlightIds.length; i++) {
      final row = _ownHighlightReceipt(json[i], owner, id: highlightIds[i]);
      if (row.position != i) throw _highlightUnconfirmed();
      receipts.add(row);
    }
    return receipts;
  }

  Future<void> deleteHighlight(String highlightId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}',
    )) {
      throw _highlightUnconfirmed();
    }
  }

  /// Adds one of the caller's stories (live or archived) to the end of a highlight. Idempotent.
  Future<StoryHighlight> addToHighlight(
    String highlightId,
    String storyId, {
    required String owner,
  }) async {
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}/stories',
      expectedStatus: 200,
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
      body: {'storyId': storyId},
    );
    if (!whole) throw _highlightUnconfirmed();
    return _ownHighlightReceipt(json, owner, id: highlightId);
  }

  /// Takes a story out of a highlight; the story itself is untouched. Idempotent.
  Future<void> removeFromHighlight(String highlightId, String storyId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/stories/highlights/${Uri.encodeComponent(highlightId)}/stories/${Uri.encodeComponent(storyId)}',
    )) {
      throw _highlightUnconfirmed();
    }
  }

  /// Creates a story.
  ///
  /// The audience set is deliberately four values rather than six: `PRIVATE` is a note to self and
  /// `CUSTOM` needs a per-item member list that the tray's grouped read cannot batch.
  Future<Story> create({
    required String owner,
    required String kind,
    String? mediaAssetId,
    String? textBody,
    String? background,
    String audience = 'FOLLOWERS',
    List<StorySticker>? stickers,
  }) async {
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/stories',
      expectedStatus: 201,
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
      body: {
        'kind': kind,
        'audience': audience,
        'mediaAssetId': ?mediaAssetId,
        'textBody': ?textBody,
        'background': ?background,
        if (stickers != null && stickers.isNotEmpty)
          'stickers': stickers.map((sticker) => sticker.toJson()).toList(),
      },
    );
    if (!whole ||
        json is! Map<String, dynamic> ||
        json['authorId'] != owner ||
        json['id'] is! String ||
        !_highlightUuid.hasMatch(json['id'] as String) ||
        json['kind'] != kind ||
        json['audience'] != audience ||
        json['textBody'] != textBody?.trim() ||
        json['background'] != background?.trim() ||
        json['stickers'] is! List ||
        (json['stickers'] as List).length != (stickers?.length ?? 0)) {
      throw _storyCreateUnconfirmed();
    }
    final created = json['createdAt'] is String
        ? DateTime.tryParse(json['createdAt'] as String)
        : null;
    final expires = json['expiresAt'] is String
        ? DateTime.tryParse(json['expiresAt'] as String)
        : null;
    if (created == null || expires == null || !expires.isAfter(created)) {
      throw _storyCreateUnconfirmed();
    }
    final story = Story.fromJson(json);
    if (story.stickers.length != (stickers?.length ?? 0) ||
        (mediaAssetId == null
            ? story.media != null
            : story.media?.id != mediaAssetId ||
                  story.media?.kind != (kind == 'VIDEO' ? 'VIDEO' : 'IMAGE') ||
                  !const [
                    'UPLOADED',
                    'PROCESSING',
                    'READY',
                  ].contains(story.media?.status))) {
      throw _storyCreateUnconfirmed();
    }
    return story;
  }

  static ApiException _storyCreateUnconfirmed() => ApiException(
    status: 0,
    code: 'STORY_CREATE_UNCONFIRMED',
    message:
        'Story creation could not be confirmed. Review your stories before posting again.',
  );

  Future<void> delete(String storyId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/stories/${Uri.encodeComponent(storyId)}',
    )) {
      throw ApiException(
        status: 409,
        code: 'STORY_DELETE_UNCONFIRMED',
        message: 'The story deletion could not be confirmed.',
      );
    }
  }

  /// Functional story-view receipt only for a current live non-owner.
  /// The caller supplies actual display evidence; this method never guesses
  /// it from a fetch, a placeholder, or a timer and cannot refresh/replay.
  Future<bool> markViewedExact(
    Story story,
    String viewer, {
    bool completed = false,
  }) async {
    final generation = _api.sessionGeneration, epoch = _api.credentialEpoch;
    bool current() =>
        _api.hasSession &&
        _viewerId?.call() == viewer &&
        generation == _api.sessionGeneration &&
        epoch == _api.credentialEpoch &&
        reportableStoryIdentity(story, viewer);
    if (!current()) return false;
    try {
      final received = await _api.postExactSessionNoContent(
        '/api/v1/stories/${Uri.encodeComponent(story.id)}/views',
        body: {'completed': completed},
      );
      return received && current();
    } catch (_) {
      return false;
    }
  }

  /// Who watched — the current native Page and its opaque continuation.
  Future<CursorPage<StoryViewer>> viewersPage(
    String storyId, {
    String? cursor,
    int limit = 50,
  }) async {
    if (!_highlightUuid.hasMatch(storyId) ||
        limit < 1 ||
        limit > 100 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid story viewer window');
    }
    var whole = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final raw = await _api.readExactSession(
      '/api/v1/stories/${Uri.encodeComponent(storyId)}/viewers?$query',
      fresh: true,
      onHeaders: (h) => whole = _wholeHighlightJson(h),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed story viewers');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid viewer continuation');
    }
    final rows = <StoryViewer>[], seen = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['userId'] is! String ||
          !_highlightUuid.hasMatch(row['userId'] as String) ||
          !seen.add(row['userId'] as String) ||
          row['completed'] is! bool ||
          _reportInstant(row['viewedAt']) == null ||
          (row['handle'] != null && row['handle'] is! String) ||
          (row['displayName'] != null && row['displayName'] is! String) ||
          (row['avatarMediaId'] != null &&
              (row['avatarMediaId'] is! String ||
                  !_highlightUuid.hasMatch(row['avatarMediaId'] as String)))) {
        throw const FormatException('Invalid story viewer row');
      }
      rows.add(StoryViewer.fromJson(row));
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  // -------------------------------------------------------------- short video

  /// The immersive feed. **Strictly chronological** and documented as such on the endpoint — ranking it
  /// needs the telemetry this module has only just begun collecting, so the client must not present it
  /// as personalised.
  Future<CursorPage<ShortVideo>> reelFeed({
    String? cursor,
    int limit = 10,
  }) async {
    var whole = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final json = await _api.readExactSession(
      '/api/v1/shortvideos/feed?$query',
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
    );
    if (!whole ||
        json is! Map<String, dynamic> ||
        json['items'] is! List ||
        !json.containsKey('nextCursor') ||
        !json.containsKey('totalCount') ||
        json['totalCount'] != null) {
      throw const FormatException('Unconfirmed reel feed');
    }
    final next = json['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid reel continuation');
    }
    final items = <ShortVideo>[], ids = <String>{};
    for (final row in json['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty ||
          !ids.add(row['id'] as String) ||
          row['postId'] is! String ||
          (row['postId'] as String).isEmpty ||
          row['authorId'] is! String) {
        throw const FormatException('Invalid reel identity');
      }
      items.add(ShortVideo.fromJson(row));
    }
    return CursorPage(items: items, nextCursor: next as String?);
  }

  Future<ShortVideo> reelById(String itemId) async {
    final json = await _api.get(
      '/api/v1/shortvideos/${Uri.encodeComponent(itemId)}',
    );
    return ShortVideo.fromJson(json as Map<String, dynamic>);
  }

  /// A report is allowed only for a known non-own reel with its own identity
  /// and companion identity. The fresh exact detail is still only a preflight:
  /// the server rechecks live visibility when the alias is submitted.
  static bool reportableReelIdentity(ShortVideo video, String? viewerId) =>
      viewerId != null &&
      viewerId.isNotEmpty &&
      viewerId.toLowerCase() != video.authorId.toLowerCase() &&
      _reelReportUuid.hasMatch(video.id) &&
      _reelReportUuid.hasMatch(video.postId) &&
      _reelReportUuid.hasMatch(video.authorId);

  Future<bool> verifyReelReportIdentity(
    ShortVideo video,
    String viewerId,
  ) async {
    if (!reportableReelIdentity(video, viewerId)) return false;
    var complete = false;
    try {
      final raw = await _api.readExactSession(
        '/api/v1/shortvideos/${Uri.encodeComponent(video.id)}',
        onHeaders: (headers) => complete = _wholeHighlightJson(headers),
      );
      return complete &&
          raw is Map<String, dynamic> &&
          raw['id'] == video.id &&
          raw['postId'] == video.postId &&
          raw['authorId'] == video.authorId;
    } catch (_) {
      return false;
    }
  }

  static final _reelReportUuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  Future<CursorPage<ShortVideo>> reelsByAuthor(
    String userId, {
    String? cursor,
    int limit = 20,
  }) async {
    if (userId.isEmpty ||
        limit < 1 ||
        limit > 30 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid profile reels window');
    }
    var whole = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final raw = await _api.readExactSession(
      '/api/v1/shortvideos/users/${Uri.encodeComponent(userId)}?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeHighlightJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed profile reels');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid profile reels continuation');
    }
    final items = <ShortVideo>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_reelReportUuid.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['postId'] is! String ||
          !_reelReportUuid.hasMatch(row['postId'] as String) ||
          row['authorId'] != userId ||
          row['viewCount'] is! int ||
          (row['viewCount'] as int) < 0 ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String) == null) {
        throw const FormatException('Unconfirmed profile reel');
      }
      items.add(ShortVideo.fromJson(row));
    }
    return CursorPage(
      items: List.unmodifiable(items),
      nextCursor: next as String?,
    );
  }

  Future<ShortVideo> createReel({
    required String owner,
    required String mediaAssetId,
    String? caption,
    String? coverMediaId,
    int? durationMs,
    String audience = 'PUBLIC',
    String? language,
  }) async {
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/shortvideos',
      expectedStatus: 201,
      onHeaders: (h) => whole = _wholeHighlightJson(h),
      body: {
        'mediaAssetId': mediaAssetId,
        'audience': audience,
        'caption': ?caption,
        'coverMediaId': ?coverMediaId,
        'durationMs': ?durationMs,
        'language': ?language,
      },
    );
    ApiException unconfirmed() => ApiException(
      status: 0,
      code: 'REEL_CREATE_UNCONFIRMED',
      message:
          'Reel publishing could not be confirmed. Review your reels before posting again.',
    );
    final normalized = caption?.trim();
    if (!whole ||
        json is! Map<String, dynamic> ||
        json['authorId'] != owner ||
        json['id'] is! String ||
        !_highlightUuid.hasMatch(json['id'] as String) ||
        json['postId'] is! String ||
        !_highlightUuid.hasMatch(json['postId'] as String) ||
        json['audience'] != audience ||
        json['caption'] != (normalized == '' ? null : normalized) ||
        json['durationMs'] is! int ||
        (json['durationMs'] as int) <= 0 ||
        (json['durationMs'] as int) > 180000 ||
        json['createdAt'] is! String ||
        DateTime.tryParse(json['createdAt'] as String) == null) {
      throw unconfirmed();
    }
    final reel = ShortVideo.fromJson(json);
    if (reel.media?.id != mediaAssetId ||
        reel.media?.kind != 'VIDEO' ||
        !const [
          'UPLOADED',
          'PROCESSING',
          'READY',
        ].contains(reel.media?.status) ||
        (coverMediaId != null && reel.cover?.id != coverMediaId)) {
      throw unconfirmed();
    }
    return reel;
  }

  Future<void> deleteReel(String itemId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/shortvideos/${Uri.encodeComponent(itemId)}',
    )) {
      throw ApiException(
        status: 0,
        code: 'REEL_DELETE_UNCONFIRMED',
        message: 'Reel deletion could not be confirmed.',
      );
    }
  }

  /// Reports a watch event.
  ///
  /// This is future training data, so it is reported truthfully: a `COMPLETE` is sent when playback
  /// actually reached the end, never when a card was merely scrolled past. A fabricated completion is a
  /// poisoned example, not a harmless metric.
  Future<void> recordWatch(
    String itemId, {
    WatchEvent? event,
    int? positionMs,
    int? watchedMs,
    double? completionRatio,
    int? replayIndex,
    bool? autoplay,
    bool? metered,
  }) async {
    if (!_api.hasSession) return;
    final positionOnly =
        event == null ||
        event == WatchEvent.pause ||
        event == WatchEvent.resume;
    if (positionOnly && positionMs == null) return;
    try {
      await _api.postExactSession(
        '/api/v1/shortvideos/${Uri.encodeComponent(itemId)}/watch',
        expectedStatus: 200,
        body: {
          'events': [
            if (!positionOnly)
              {
                'type': event.wire,
                'watchedMs': ?watchedMs,
                'completionRatio': ?completionRatio,
                'replayIndex': ?replayIndex,
                'autoplay': ?autoplay,
                'metered': ?metered,
              },
          ],
          'positionMs': ?positionMs,
        },
      );
    } catch (_) {
      // Optional playback reporting; never retry an old owner or invent success.
    }
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}
