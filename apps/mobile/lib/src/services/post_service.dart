import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/bookmark.dart';
import '../models/cursor_page.dart';
import '../models/post.dart';
import '../models/post_insights.dart';

enum ScheduledPostStatus { scheduled, published, unavailable, unconfirmed }

enum PostAttachmentReceipt {
  complete,
  notAllConfirmed,
  processing,
  unavailable,
}

/// Optional, transient result for one normal personal compose attempt. Only the
/// enum leaves this service; neither asset IDs nor media URLs are returned here.
final class PostAttachmentObservation {
  PostAttachmentObservation(this.expectedAuthor, this.expectedEpoch);
  final String expectedAuthor;
  final int expectedEpoch;
  PostAttachmentReceipt _result = PostAttachmentReceipt.unavailable;
  PostAttachmentReceipt get result => _result;
}

/// Minimal read-only row from the signed-in writer's own community review queue.
class PendingCommunityPost {
  const PendingCommunityPost({
    required this.id,
    required this.createdAt,
    required this.body,
    required this.reviewUnavailable,
  });

  final String id;
  final DateTime createdAt;
  final String? body;
  final bool reviewUnavailable;
}

/// Posts: composing, reading, saving and sharing.
///
/// Reactions live in [ReactionService] rather than here, because the reaction endpoint is generic over
/// target type — a post, a comment and a message all react through the same route — and duplicating it
/// per target is how three slightly different reaction implementations appear.
class PostService {
  PostService(this._api);

  final NexoraApiClient _api;

  /// Publishes a post.
  ///
  /// The body is plain text: the server extracts mentions, hashtags and links itself, so no markup is
  /// sent and none comes back. That is deliberate and load-bearing — a mention is only rendered as a
  /// link if the server resolved it to an account the *viewer* may see, which a client cannot decide.
  ///
  /// [mediaAssetIds] must already be `READY` or at least uploaded; a stale or unknown id is dropped by
  /// the server rather than failing the post, so a caller should reconcile against the returned
  /// [Post.media] rather than assuming everything it sent was attached.
  /// [idempotencyKey] lets a retry be deduplicated server-side.
  ///
  /// Supplied by the outbox when it drains a post that was composed offline. Without it a retry after an
  /// ambiguous failure — the request arrived, the response was lost — would create a second post.
  Future<Post> create({
    required String body,
    String audience = 'PUBLIC',
    List<String>? mediaAssetIds,
    String? communityId,
    String? replySettings,
    bool? allowReshare,
    String? language,
    List<String>? customAudienceUserIds,
    Map<String, Object?>? poll,
    String? idempotencyKey,
    String? authorPageId,
    PostLocation? location,
    String? feeling,
    DateTime? scheduledFor,
    PostAttachmentObservation? attachmentObservation,
    String? exactOwner,
  }) async {
    final observed = attachmentObservation == null
        ? null
        : PostResponseObservation();
    final payload = <String, Object?>{
      'body': body,
      // A page post is always PUBLIC and the server refuses any other audience rather than reconciling
      // it, so the caller's audience is not sent when publishing as a page. Sending it would turn "post
      // as my page" into a validation failure whenever the composer's selector was not on Public.
      if (authorPageId == null) 'audience': audience,
      'authorPageId': ?authorPageId,
      if (mediaAssetIds != null && mediaAssetIds.isNotEmpty)
        'mediaAssetIds': mediaAssetIds,
      'communityId': ?communityId,
      'replySettings': ?replySettings,
      'allowReshare': ?allowReshare,
      'language': ?language,
      if (customAudienceUserIds != null && customAudienceUserIds.isNotEmpty)
        'customAudienceUserIds': customAudienceUserIds,
      'poll': ?poll,
      if (location != null && !location.isEmpty) 'location': location.toJson(),
      'feeling': ?feeling,
      // Refused with 403 for accounts without the creator scheduling permission, and with a field error
      // for page, community and poll posts; the composer reports either rather than guessing.
      if (scheduledFor != null)
        'scheduledFor': scheduledFor.toUtc().toIso8601String(),
    };
    final Object? json;
    if (exactOwner == null) {
      json = await _api.post(
        '/api/v1/posts',
        idempotencyKey: idempotencyKey,
        observation: observed,
        body: payload,
      );
    } else {
      var complete = false;
      try {
        json = await _api.postExactSession(
          '/api/v1/posts',
          expectedStatus: 201,
          idempotencyKey: idempotencyKey,
          observation: observed,
          onHeaders: (h) => complete = _wholeScheduledJson(h),
          body: payload,
        );
      } on ApiException {
        rethrow;
      } catch (_) {
        throw _unconfirmedCreate();
      }
      if (!_exactCreateReceipt(
        json,
        complete,
        exactOwner,
        authorPageId,
        communityId,
        scheduledFor,
        audience,
        body,
      )) {
        throw _unconfirmedCreate();
      }
    }
    final raw = json as Map<String, dynamic>;

    final post = Post.fromJson(raw);
    if (observed != null && attachmentObservation != null) {
      attachmentObservation._result = _postAttachmentReceipt(
        observed,
        raw,
        attachmentObservation,
        mediaAssetIds,
      );
    }
    return post;
  }

  static ApiException _unconfirmedCreate() => ApiException(
    status: 0,
    code: 'POST_CREATE_UNCONFIRMED',
    message: 'Post creation could not be confirmed.',
  );

  /// The controller returns one 201 PostView. A page post intentionally
  /// withholds its underlying operator UUID; match the opaque page instead.
  static bool _exactCreateReceipt(
    Object? raw,
    bool complete,
    String owner,
    String? pageId,
    String? communityId,
    DateTime? scheduledFor,
    String requestedAudience,
    String requestedBody,
  ) {
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_scheduledId.hasMatch(raw['id'] as String) ||
        raw['isOwn'] != true ||
        raw['communityId'] != communityId ||
        raw['pendingApproval'] is! bool ||
        raw['archivedAt'] != null) {
      return false;
    }
    final actualBody = raw['body'];
    final expectedBody = requestedBody.trim().replaceAll(
      RegExp(r'\n{3,}'),
      '\n\n',
    );
    if (actualBody != expectedBody &&
        !(expectedBody.isEmpty && actualBody == null)) {
      return false;
    }
    final page = raw['authorPage'];
    if (pageId == null) {
      if (raw['authorId'] != owner || page != null) return false;
    } else if (raw['authorId'] != null ||
        page is! Map<String, dynamic> ||
        page['pageId'] != pageId) {
      return false;
    }
    final actualAudience = raw['audience'];
    // The server may narrow the audience to account ceilings. Never confirm
    // a broader or unknown audience as the requested own publication.
    const order = [
      'PRIVATE',
      'CLOSE_FRIENDS',
      'FRIENDS',
      'FOLLOWERS',
      'PUBLIC',
    ];
    if (pageId != null) {
      if (actualAudience != 'PUBLIC') return false;
    } else if (requestedAudience == 'CUSTOM') {
      if (actualAudience != 'CUSTOM') return false;
    } else if (actualAudience is! String ||
        !order.contains(actualAudience) ||
        !order.contains(requestedAudience) ||
        order.indexOf(actualAudience) > order.indexOf(requestedAudience)) {
      return false;
    }
    final pending = raw['pendingApproval'] as bool;
    final time = raw['scheduledFor'];
    if (scheduledFor != null) {
      return !pending &&
          raw['state'] == 'SCHEDULED' &&
          time is String &&
          _scheduledInstant.hasMatch(time) &&
          DateTime.tryParse(time) == scheduledFor.toUtc();
    }
    return time == null &&
        (pending
            ? communityId != null && raw['state'] == 'PENDING_APPROVAL'
            : raw['state'] == 'PUBLISHED');
  }

  static PostAttachmentReceipt _postAttachmentReceipt(
    PostResponseObservation observed,
    Map<String, dynamic> raw,
    PostAttachmentObservation attempt,
    List<String>? requested,
  ) {
    const unavailable = PostAttachmentReceipt.unavailable;
    final contentType = observed.contentType
        ?.split(';')
        .first
        .trim()
        .toLowerCase();
    final id = raw['id'];
    final list = raw['media'];
    if (observed.status != 201 ||
        contentType != 'application/json' ||
        observed.credentialEpoch != attempt.expectedEpoch ||
        id is! String ||
        !_scheduledId.hasMatch(id) ||
        raw['isOwn'] != true ||
        raw['authorId'] != attempt.expectedAuthor ||
        raw['state'] != 'PUBLISHED' ||
        raw['pendingApproval'] != false ||
        raw['communityId'] != null ||
        raw['authorPage'] != null ||
        raw['scheduledFor'] != null ||
        requested == null ||
        requested.isEmpty ||
        list is! List ||
        list.length > requested.length) {
      return unavailable;
    }
    final wanted = requested.toSet();
    if (wanted.length != requested.length ||
        !wanted.every(_scheduledId.hasMatch)) {
      return unavailable;
    }
    final seen = <String>{};
    var processing = false;
    var unavailableAsset = false;
    for (final row in list) {
      if (row is! Map<String, dynamic>) return unavailable;
      final mediaId = row['id'];
      if (mediaId is! String ||
          !wanted.contains(mediaId) ||
          !seen.add(mediaId) ||
          !const {'IMAGE', 'VIDEO', 'GIF'}.contains(row['kind']) ||
          row['renditions'] is! List) {
        return unavailable;
      }
      switch (row['status']) {
        case 'PENDING' || 'UPLOADED' || 'PROCESSING':
          processing = true;
        case 'FAILED' || 'REJECTED':
          unavailableAsset = true;
        case 'READY':
          break;
        default:
          return unavailable;
      }
    }
    if (seen.length != wanted.length) {
      return PostAttachmentReceipt.notAllConfirmed;
    }
    if (unavailableAsset) return unavailable;
    if (processing) return PostAttachmentReceipt.processing;
    return PostAttachmentReceipt.complete;
  }

  Future<Post> byId(String postId) async {
    final json = await _api.get('/api/v1/posts/${Uri.encodeComponent(postId)}');
    return Post.fromJson(json as Map<String, dynamic>);
  }

  /// One post's numbers: `GET /posts/{id}/insights`. Author only (or a role holder on the page it was
  /// published as); everybody else gets `404 POST_NOT_FOUND`, the same as for a post that does not exist.
  Future<PostInsights> insights(String postId) async {
    final json = await _api.get(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/insights',
    );
    return PostInsights.fromJson(json as Map<String, dynamic>);
  }

  /// Edits a post: `PATCH /posts/{id}`. Every field is optional and a null one is left unchanged, so only
  /// what actually changed is sent. [clearLocation] / [clearFeeling] remove them; sending a value *and* its
  /// clear flag is refused by the server, so the two are never combined here.
  ///
  /// Inside the edit window only (`postEditWindowSeconds`, 24 h by default); past it the server answers
  /// `410 GONE` with a message written for the user. A scheduled post can always be edited.
  Future<Post> edit(
    String postId, {
    String? body,
    PostLocation? location,
    bool clearLocation = false,
    String? feeling,
    bool clearFeeling = false,
  }) async {
    final json = await _api.patch(
      '/api/v1/posts/${Uri.encodeComponent(postId)}',
      body: {
        'body': ?body,
        if (clearLocation)
          'clearLocation': true
        else if (location != null)
          'location': location.toJson(),
        if (clearFeeling) 'clearFeeling': true else 'feeling': ?feeling,
      },
    );
    return Post.fromJson(json as Map<String, dynamic>);
  }

  // -------------------------------------------------------------------- polls

  /// Casts or replaces the viewer's whole ballot and returns the poll as they now see it.
  ///
  /// One id for a single-choice poll. Refused with `410 POLL_CLOSED` once voting has ended.
  Future<Poll> vote(
    String postId,
    String pollId,
    List<String> optionIds,
  ) async {
    final json = await _api.put(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/polls/${Uri.encodeComponent(pollId)}/vote',
      body: {'optionIds': optionIds},
    );
    return Poll.fromJson(json as Map<String, dynamic>);
  }

  /// Withdraws the viewer's ballot. Idempotent while the poll is open; `410 POLL_CLOSED` after.
  Future<Poll> withdrawVote(String postId, String pollId) async {
    final json = await _api.delete(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/polls/${Uri.encodeComponent(pollId)}/vote',
    );
    return Poll.fromJson(json as Map<String, dynamic>);
  }

  static ApiException _pollUnconfirmed() => ApiException(
    status: 409,
    code: 'POLL_RECEIPT_UNCONFIRMED',
    message:
        'The current poll could not be confirmed. Refresh before voting again.',
  );

  /// A current explicit poll read is bound to the exact post and poll ID.
  /// No alternate endpoint, no inferred final counts, no mutation replay.
  Future<Poll> readPollExact(
    String postId,
    String pollId, {
    Poll? prior,
    required bool Function() scopeCurrent,
  }) async {
    final epoch = _api.credentialEpoch;
    if (!_api.hasSession ||
        !scopeCurrent() ||
        !Poll.validId(postId) ||
        !Poll.validId(pollId)) {
      throw _pollUnconfirmed();
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/${Uri.encodeComponent(postId)}',
      fresh: true,
      onHeaders: (headers) => complete =
          _wholeScheduledJson(headers) &&
          (headers['age'] == null || headers['age'] == '0') &&
          !headers.containsKey('warning'),
    );
    if (!complete ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        !scopeCurrent() ||
        raw is! Map<String, dynamic> ||
        raw['id'] != postId) {
      throw _pollUnconfirmed();
    }
    final poll = Poll.exact(raw['poll']);
    if (poll == null ||
        poll.id != pollId ||
        (prior?.confirmed == true && !prior!.sameDefinition(poll))) {
      throw _pollUnconfirmed();
    }
    return poll;
  }

  /// The one exact native desired-ballot mutation, no auth replay. The
  /// server gates current visibility and serializes selection replacement;
  /// a transport failure is still uncertain, even for desired-state writes.
  Future<Poll> voteExact(
    String postId,
    Poll selected,
    List<String> optionIds, {
    required bool Function() scopeCurrent,
  }) => _writePoll(
    postId,
    selected,
    optionIds: optionIds,
    scopeCurrent: scopeCurrent,
  );

  Future<Poll> withdrawVoteExact(
    String postId,
    Poll selected, {
    required bool Function() scopeCurrent,
  }) => _writePoll(postId, selected, scopeCurrent: scopeCurrent);

  Future<Poll> _writePoll(
    String postId,
    Poll selected, {
    List<String>? optionIds,
    required bool Function() scopeCurrent,
  }) async {
    final epoch = _api.credentialEpoch;
    final desired = optionIds?.toSet() ?? <String>{};
    if (!_api.hasSession ||
        !scopeCurrent() ||
        !selected.confirmed ||
        !Poll.validId(postId) ||
        !Poll.validId(selected.id) ||
        !selected.canVote ||
        selected.isClosed ||
        (optionIds != null &&
            (desired.isEmpty ||
                desired.length != optionIds.length ||
                desired.length > 12 ||
                (!selected.multipleChoice && desired.length != 1) ||
                !selected.options
                    .map((o) => o.id)
                    .toSet()
                    .containsAll(desired)))) {
      throw _pollUnconfirmed();
    }
    var complete = false;
    final path =
        '/api/v1/posts/${Uri.encodeComponent(postId)}/polls/${Uri.encodeComponent(selected.id)}/vote';
    void headers(Map<String, String> h) => complete = _wholeScheduledJson(h);
    final raw = optionIds == null
        ? await _api.deleteExactSessionJson(path, onHeaders: headers)
        : await _api.putExactSession(
            path,
            body: {'optionIds': optionIds},
            onHeaders: headers,
          );
    final poll = Poll.exact(raw);
    if (!complete ||
        !_api.hasSession ||
        epoch != _api.credentialEpoch ||
        !scopeCurrent() ||
        poll == null ||
        !selected.sameDefinition(poll) ||
        poll.closed ||
        !poll.canVote ||
        poll.viewerOptionIds.length != desired.length ||
        !poll.viewerOptionIds.containsAll(desired)) {
      throw _pollUnconfirmed();
    }
    return poll;
  }

  // ----------------------------------------------------------------- feelings

  List<FeelingOption>? _feelings;

  /// The feeling catalogue, in picker order. Fetched once per process: it is a static product list.
  Future<List<FeelingOption>> feelings() async {
    final cached = _feelings;
    if (cached != null) return cached;
    final json = await _api.get('/api/v1/meta/feelings');
    final list =
        (json is List ? json : const [])
            .whereType<Map<String, dynamic>>()
            .map(FeelingOption.fromJson)
            .where((option) => option.key.isNotEmpty)
            .toList()
          ..sort((a, b) => a.sortOrder.compareTo(b.sortOrder));
    return _feelings = List.unmodifiable(list);
  }

  // ---------------------------------------------------------- scheduled posts

  /// The caller's own scheduled posts, soonest first. Readable even after losing the creator role, so what is
  /// queued can still be seen and deleted.
  Future<CursorPage<Post>> scheduled({String? cursor, int limit = 20}) =>
      _page('/api/v1/posts/scheduled', cursor: cursor, limit: limit);

  static bool _wholeScheduledJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return !headers.containsKey('content-range') &&
        type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json';
  }

  static ApiException _unconfirmedSchedule() => ApiException(
    status: 0,
    code: 'SCHEDULED_MUTATION_UNCONFIRMED',
    message: 'The scheduled post change could not be confirmed.',
  );

  static Post _scheduledMutationReceipt(
    Object? raw,
    bool complete,
    String id,
    String owner, {
    DateTime? scheduledFor,
  }) {
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['id'] != id ||
        raw['authorId'] != owner ||
        raw['isOwn'] != true ||
        raw['pendingApproval'] != false ||
        raw['archivedAt'] != null) {
      throw _unconfirmedSchedule();
    }
    final time = raw['scheduledFor'];
    if (scheduledFor == null) {
      if (raw['state'] != 'PUBLISHED' || time != null) {
        throw _unconfirmedSchedule();
      }
    } else {
      if (raw['state'] != 'SCHEDULED' ||
          time is! String ||
          !_scheduledInstant.hasMatch(time) ||
          DateTime.tryParse(time) != scheduledFor.toUtc()) {
        throw _unconfirmedSchedule();
      }
    }
    return Post.fromJson(raw);
  }

  /// Moves a scheduled post. Exactly one authenticated mutation with a
  /// matching own post, state and scheduled time in the HTTP 200 receipt.
  Future<Post> reschedule(
    String postId,
    DateTime scheduledFor, {
    required String owner,
  }) async {
    try {
      var complete = false;
      final json = await _api.patchExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}/schedule',
        body: {'scheduledFor': scheduledFor.toUtc().toIso8601String()},
        onHeaders: (h) => complete = _wholeScheduledJson(h),
      );
      return _scheduledMutationReceipt(
        json,
        complete,
        postId,
        owner,
        scheduledFor: scheduledFor,
      );
    } on ApiException {
      rethrow;
    } catch (_) {
      throw _unconfirmedSchedule();
    }
  }

  /// Publishes a scheduled post only on an exact matching HTTP 200 receipt.
  Future<Post> publishNow(String postId, {required String owner}) async {
    try {
      var complete = false;
      final json = await _api.postExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}/publish-now',
        expectedStatus: 200,
        onHeaders: (h) => complete = _wholeScheduledJson(h),
      );
      return _scheduledMutationReceipt(json, complete, postId, owner);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw _unconfirmedSchedule();
    }
  }

  /// Cancels only a still-scheduled post. Never fall back to ordinary delete
  /// or refresh/replay a mutation carrying a retired credential.
  Future<void> cancelScheduled(String postId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/schedule',
      requireEmptyBody: true,
    )) {
      throw _unconfirmedSchedule();
    }
  }

  static final _scheduledId = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );
  static final _scheduledInstant = RegExp(
    r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$',
  );

  /// A deliberate owner read of a known scheduled-post ID. Missing is not a cancellation receipt.
  Future<ScheduledPostStatus> checkScheduledStatus(String postId) async {
    final id = postId.toLowerCase();
    if (id.length != 36 || !_scheduledId.hasMatch(id)) {
      return ScheduledPostStatus.unavailable;
    }
    try {
      final view = await _api.readExactSession('/api/v1/posts/$id');
      if (view is! Map<String, dynamic> ||
          view['id'] is! String ||
          (view['id'] as String).toLowerCase() != id ||
          view['isOwn'] != true) {
        return ScheduledPostStatus.unavailable;
      }
      if (view['archivedAt'] != null || view['pendingApproval'] != false) {
        return ScheduledPostStatus.unconfirmed;
      }
      final when = view['scheduledFor'];
      if (view['state'] == 'SCHEDULED' &&
          when is String &&
          when == when.trim() &&
          _scheduledInstant.hasMatch(when) &&
          DateTime.tryParse(when) != null) {
        return ScheduledPostStatus.scheduled;
      }
      if (view['state'] == 'PUBLISHED' && when == null) {
        return ScheduledPostStatus.published;
      }
      return ScheduledPostStatus.unconfirmed;
    } on ApiException catch (error) {
      return error.isUnauthenticated || error.isForbidden || error.isNotFound
          ? ScheduledPostStatus.unavailable
          : ScheduledPostStatus.unconfirmed;
    } catch (_) {
      return ScheduledPostStatus.unconfirmed;
    }
  }

  /// Narrows or widens who can see an existing post.
  ///
  /// Worth knowing what this does downstream: narrowing an audience after fan-out **removes** the post
  /// from followers' timelines, because a timeline is a candidate set and not an authorization decision.
  /// So the local list should drop it rather than assuming it stays put.
  Future<Post> changeAudience(String postId, String audience) async {
    final json = await _api.patch(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/audience',
      body: {'audience': audience},
    );
    return Post.fromJson(json as Map<String, dynamic>);
  }

  Future<void> delete(String postId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/posts/${Uri.encodeComponent(postId)}',
      requireEmptyBody: true,
    )) {
      throw ApiException(
        status: 0,
        code: 'POST_DELETE_UNCONFIRMED',
        message: 'Post deletion could not be confirmed.',
      );
    }
  }

  // ---------------------------------------------------------- archive

  Future<Post> _archiveMutation(
    String postId,
    String expectedAuthor,
    bool archived, {
    String? expectedAuthorPage,
  }) async {
    var complete = false;
    try {
      final path = '/api/v1/posts/${Uri.encodeComponent(postId)}/archive';
      void headers(Map<String, String> h) => complete = _wholeScheduledJson(h);
      final raw = archived
          ? await _api.putExactSession(path, onHeaders: headers)
          : await _api.deleteExactSessionJson(path, onHeaders: headers);
      if (!complete ||
          raw is! Map<String, dynamic> ||
          raw['id'] != postId ||
          raw['isOwn'] != true ||
          raw['state'] != 'PUBLISHED' ||
          raw['pendingApproval'] != false ||
          raw['scheduledFor'] != null) {
        throw const FormatException();
      }
      final authorPage = raw['authorPage'];
      if (expectedAuthorPage == null) {
        if (expectedAuthor.isEmpty ||
            raw['authorId'] != expectedAuthor ||
            authorPage != null) {
          throw const FormatException();
        }
      } else if (expectedAuthorPage.isEmpty ||
          raw['authorId'] != null ||
          authorPage is! Map<String, dynamic> ||
          authorPage['pageId'] != expectedAuthorPage) {
        throw const FormatException();
      }
      final time = raw['archivedAt'];
      if (archived
          ? (time is! String ||
                !_scheduledInstant.hasMatch(time) ||
                DateTime.tryParse(time) == null)
          : time != null) {
        throw const FormatException();
      }
      return Post.fromJson(raw);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException(
        status: 0,
        code: 'POST_ARCHIVE_UNCONFIRMED',
        message: 'Archived post change could not be confirmed.',
      );
    }
  }

  /// Archives one of the caller's own published posts after exact 200 receipt.
  Future<Post> archive(
    String postId, {
    required String expectedAuthor,
    String? expectedAuthorPage,
  }) => _archiveMutation(
    postId,
    expectedAuthor,
    true,
    expectedAuthorPage: expectedAuthorPage,
  );

  /// Restores the caller's archived post, never treating another 2xx as success.
  Future<Post> unarchive(
    String postId, {
    required String expectedAuthor,
    String? expectedAuthorPage,
  }) => _archiveMutation(
    postId,
    expectedAuthor,
    false,
    expectedAuthorPage: expectedAuthorPage,
  );

  /// The caller's own archive, most recently archived first: `GET /posts/archived`, a cursor `Page`.
  Future<CursorPage<Post>> archived({String? cursor, int limit = 20}) =>
      _page('/api/v1/posts/archived', cursor: cursor, limit: limit);

  /// The caller's own posts, newest first. Returns a bare array.
  Future<List<Post>> mine({DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/mine', before: before, limit: limit);

  /// Exact authenticated current-owner list. Null is unconfirmed; only a valid empty array is empty.
  Future<List<PendingCommunityPost>?> readOwnPendingCommunityPosts(
    String ownerId,
  ) async {
    if (!_pendingQueueId.hasMatch(ownerId)) return null;
    try {
      final payload = await _api.readExactSession(
        '/api/v1/posts/mine/pending?limit=25',
      );
      if (payload is! List || payload.length > 25) return null;
      final posts = <PendingCommunityPost>[];
      final ids = <String>{};
      for (final row in payload) {
        if (row is! Map<String, dynamic> ||
            row['authorId'] != ownerId ||
            row['isOwn'] != true ||
            row['pendingApproval'] != true ||
            row['state'] != 'PENDING_APPROVAL') {
          return null;
        }
        final id = row['id'];
        final communityId = row['communityId'];
        final rawDate = row['createdAt'];
        final body = row['body'];
        final unavailable = row['pendingReviewUnavailable'];
        if (id is! String ||
            !_pendingQueueId.hasMatch(id) ||
            !ids.add(id) ||
            communityId is! String ||
            !_pendingQueueId.hasMatch(communityId) ||
            rawDate is! String ||
            (body != null && body is! String) ||
            (unavailable != null && unavailable is! bool)) {
          return null;
        }
        final createdAt = DateTime.tryParse(rawDate);
        if (createdAt == null) return null;
        posts.add(
          PendingCommunityPost(
            id: id,
            createdAt: createdAt,
            body: _pendingBodyPreview(body as String?),
            reviewUnavailable: unavailable == true,
          ),
        );
      }
      return List.unmodifiable(posts);
    } on ApiException {
      return null;
    } on FormatException {
      return null;
    }
  }

  static String? _pendingBodyPreview(String? body) {
    final text = body?.trim();
    if (text == null || text.isEmpty) return null;
    final preview = text.runes.take(181).toList(growable: false);
    return preview.length > 180
        ? '${String.fromCharCodes(preview.take(180))}…'
        : text;
  }

  static final _pendingQueueId = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    caseSensitive: false,
  );

  /// Newest public posts — the honest signed-out discovery surface, not a ranked feed.
  Future<List<Post>> publicRecent({DateTime? before, int limit = 20}) =>
      _list('/api/v1/posts/public', before: before, limit: limit);

  /// One author's timeline, as this viewer may see it.
  Future<List<Post>> byAuthor(
    String authorId, {
    DateTime? before,
    int limit = 20,
  }) async {
    // This native endpoint is a bare array. A failed or malformed ordinary
    // read is unavailable, never a fabricated empty posts tab.
    final raw = await _api.get(
      '/api/v1/posts/by/${Uri.encodeComponent(authorId)}',
      query: {
        'limit': limit,
        if (before != null) 'before': before.toUtc().toIso8601String(),
      },
    );
    if (raw is! List ||
        raw.length > limit ||
        raw.any(
          (row) =>
              row is! Map<String, dynamic> ||
              row['id'] is! String ||
              (row['id'] as String).isEmpty,
        )) {
      throw const FormatException('Unconfirmed profile posts');
    }
    return List.unmodifiable(
      raw.cast<Map<String, dynamic>>().map(Post.fromJson),
    );
  }

  /// Native signed published author timeline. The own route is distinct from
  /// the author route; their opaque cursors must never be exchanged.
  Future<CursorPage<Post>> byAuthorPagedExact(
    String authorId, {
    required bool viewerOwn,
    bool ownRoute = false,
    String? cursor,
    int limit = 20,
  }) async {
    if (authorId.isEmpty ||
        (ownRoute && !viewerOwn) ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid profile timeline request');
    }
    final path = ownRoute
        ? '/api/v1/posts/mine/page'
        : '/api/v1/posts/by/${Uri.encodeComponent(authorId)}/page';
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var whole = false;
    final raw = await _api.readExactSession(
      '$path?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeDiscussionJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed profile timeline page');
    }
    final next = raw['nextCursor'];
    final items = raw['items'] as List;
    if (raw['empty'] is! bool ||
        raw['empty'] != items.isEmpty ||
        (next != null &&
            (next is! String ||
                next.trim().isEmpty ||
                next == cursor ||
                items.isEmpty))) {
      throw const FormatException('Invalid profile timeline continuation');
    }
    final rows = <Post>[], seen = <String>{};
    for (final entry in items) {
      if (entry is! Map<String, dynamic> ||
          entry['id'] is! String ||
          !_scheduledId.hasMatch(entry['id'] as String) ||
          !seen.add(entry['id'] as String) ||
          entry['state'] != 'PUBLISHED' ||
          entry['pendingApproval'] != false ||
          entry['isOwn'] != viewerOwn ||
          entry['canReply'] is! bool ||
          entry['allowReshare'] is! bool ||
          entry['viewerBookmarked'] is! bool ||
          entry['media'] is! List ||
          _signedTimelineInstant(entry['createdAt']) == null ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((key) => entry[key] is! int || (entry[key] as int) < 0)) {
        throw const FormatException('Unconfirmed profile timeline row');
      }
      final byline = entry['authorPage'];
      final operatorWithheld =
          entry['authorId'] == null &&
          entry['authorHandle'] == null &&
          entry['authorDisplayName'] == null;
      if (byline == null) {
        // A previously published Page may no longer resolve. The native
        // projector deliberately withholds every operator field even then.
        // Only that completely neutral shape is accepted without a byline.
        if (!operatorWithheld && entry['authorId'] != authorId) {
          throw const FormatException('Unconfirmed profile timeline author');
        }
      } else if (byline is! Map<String, dynamic> ||
          !operatorWithheld ||
          byline['pageId'] is! String ||
          !_scheduledId.hasMatch(byline['pageId'] as String) ||
          byline['slug'] is! String ||
          (byline['slug'] as String).trim().isEmpty ||
          !_javaTrimNonempty(byline['name']) ||
          byline['verified'] is! bool) {
        // The authorized author timeline can contain a Page byline. Do not
        // infer or reconstruct the deliberately withheld personal operator.
        throw const FormatException('Unconfirmed profile timeline Page byline');
      }
      final post = Post.fromJson(entry);
      if (rows.isNotEmpty && !signedTimelinePostOlder(rows.last, post)) {
        throw const FormatException('Invalid signed profile timeline order');
      }
      rows.add(post);
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  // Page creation uses Java String.trim(), which only discards characters
  // <= U+0020. A native name can therefore be valid even if Dart's display
  // trim sees only Unicode whitespace. Preserve the wire name unchanged.
  static bool _javaTrimNonempty(Object? value) =>
      value is String && value.codeUnits.any((unit) => unit > 0x20);

  /// Posts inside a community.
  Future<CursorPage<Post>> inCommunity(
    String communityId, {
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}',
      query: {'limit': limit, 'cursor': cursor},
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Post.fromJson);
    }
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// Current bounded community window. The legacy endpoint returns a bare array,
  /// no raw continuation, and may omit rows after visibility filtering.
  Future<List<Post>> inCommunityExact(
    String communityId, {
    int limit = 20,
  }) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}?limit=$limit',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed community posts');
    return _communityPostRows(raw, communityId, limit);
  }

  /// Current community timeline: opaque native keyset, no legacy fallback.
  Future<CursorPage<Post>> inCommunityPagedExact(
    String communityId, {
    String? cursor,
    int limit = 20,
  }) async {
    if (limit < 1 || limit > 50 || (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid community timeline request');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/page?$query',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed community timeline page');
    }
    final next = raw['nextCursor'];
    final posts = _communityPostRows(
      raw['items'],
      communityId,
      limit,
      signed: true,
    );
    if (raw['empty'] is! bool ||
        raw['empty'] != posts.isEmpty ||
        (next != null &&
            (next is! String ||
                next.trim().isEmpty ||
                next == cursor ||
                posts.isEmpty))) {
      throw const FormatException('Invalid community timeline continuation');
    }
    return CursorPage(items: posts, nextCursor: next as String?);
  }

  static bool communityPostOlder(Post previous, Post post) =>
      signedTimelinePostOlder(previous, post);

  static bool signedTimelinePostOlder(Post previous, Post post) =>
      post.createdAt.isBefore(previous.createdAt) ||
      (post.createdAt == previous.createdAt &&
          post.id.compareTo(previous.id) < 0);

  static DateTime? _signedTimelineInstant(Object? raw) {
    if (raw is! String || !_scheduledInstant.hasMatch(raw)) return null;
    final fraction = raw.substring(19, raw.length - 1);
    if (fraction.length > 10 ||
        (fraction.length > 7 &&
            fraction.substring(7).contains(RegExp(r'[1-9]')))) {
      return null;
    }
    final date = DateTime.tryParse(raw);
    return date != null &&
            date.toIso8601String().substring(0, 19) == raw.substring(0, 19)
        ? date
        : null;
  }

  static List<Post> _communityPostRows(
    Object? raw,
    String communityId,
    int limit, {
    bool signed = false,
  }) {
    if (raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community post list');
    }
    final rows = <Post>[], ids = <String>{};
    for (final entry in raw) {
      if (entry is! Map<String, dynamic> ||
          entry['id'] is! String ||
          (entry['id'] as String).isEmpty ||
          !ids.add(entry['id'] as String) ||
          entry['communityId'] != communityId ||
          entry['state'] != 'PUBLISHED' ||
          entry['pendingApproval'] != false ||
          entry['isOwn'] is! bool ||
          entry['canReply'] is! bool ||
          entry['allowReshare'] is! bool ||
          entry['viewerBookmarked'] is! bool ||
          entry['media'] is! List ||
          entry['createdAt'] is! String ||
          DateTime.tryParse(entry['createdAt'] as String) == null ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((key) => entry[key] is! int || (entry[key] as int) < 0)) {
        throw const FormatException('Unconfirmed community post entry');
      }
      final post = Post.fromJson(entry);
      if (signed &&
          (!_scheduledId.hasMatch(post.id) ||
              _signedTimelineInstant(entry['createdAt']) == null ||
              (rows.isNotEmpty && !communityPostOlder(rows.last, post)))) {
        throw const FormatException('Invalid signed community post order');
      }
      rows.add(post);
    }
    return List.unmodifiable(rows);
  }

  /// An author's posts that carry photos or video, newest first — the profile's Media tab.
  ///
  /// Cursor-paged (`PagePostView`), unlike [byAuthor]'s time-keyed list, and filtered by the same audience
  /// gate: the viewer only gets media posts they could already see on the Posts tab.
  Future<CursorPage<Post>> mediaByAuthor(
    String authorId, {
    String? cursor,
    int limit = 24,
  }) => _profilePostPage(
    '/api/v1/posts/by/${Uri.encodeComponent(authorId)}/media',
    cursor: cursor,
    limit: limit,
  );

  /// Posts a person has been tagged in — the profile's Tagged tab. The server applies the person's own
  /// tag review, so a tag they have not approved does not appear here for anybody else.
  Future<CursorPage<Post>> taggedIn(
    String userId, {
    String? cursor,
    int limit = 20,
  }) => _profilePostPage(
    '/api/v1/posts/tagged/${Uri.encodeComponent(userId)}',
    cursor: cursor,
    limit: limit,
  );

  Future<CursorPage<Post>> _profilePostPage(
    String path, {
    String? cursor,
    required int limit,
  }) async {
    if (limit < 1 || limit > 100 || (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid profile post window');
    }
    var whole = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final raw = await _api.readExactSession(
      '$path?$query',
      fresh: true,
      onHeaders: (headers) => whole = _wholeDiscussionJson(headers),
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed profile post page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid profile post continuation');
    }
    final rows = <Post>[], seen = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty ||
          !seen.add(row['id'] as String) ||
          row['media'] is! List ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String) == null ||
          row['isOwn'] is! bool ||
          row['canReply'] is! bool ||
          row['allowReshare'] is! bool ||
          row['viewerBookmarked'] is! bool ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((key) => row[key] is! int || (row[key] as int) < 0)) {
        throw const FormatException('Unconfirmed profile post row');
      }
      rows.add(Post.fromJson(row));
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  Future<CursorPage<Post>> _page(
    String path, {
    String? cursor,
    required int limit,
  }) async {
    final json = await _api.get(
      path,
      query: {'limit': limit, 'cursor': cursor},
    );
    if (json is Map<String, dynamic>) {
      return CursorPage.fromJson(json, Post.fromJson);
    }
    return CursorPage.fromArray(json, Post.fromJson);
  }

  /// Current exact bounded window of a published page's posts. The legacy
  /// response supplies no raw continuation, so never synthesize a timestamp
  /// from a filtered row or claim that this is the complete timeline.
  Future<List<Post>> byPage(String pageId, {int limit = 20}) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/page/${Uri.encodeComponent(pageId)}?limit=$limit',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed page timeline');
    return _pagePostRows(raw, pageId, limit);
  }

  /// Current published page timeline uses an opaque signed continuation. No
  /// legacy timestamp fallback when the selected current response is uncertain.
  Future<CursorPage<Post>> byPagePaged(
    String pageId, {
    String? cursor,
    int limit = 20,
  }) async {
    if (limit < 1 || limit > 50 || (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid page timeline request');
    }
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/page/${Uri.encodeComponent(pageId)}/page?$query',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed current page timeline');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid page timeline continuation');
    }
    final posts = _pagePostRows(raw['items'], pageId, limit);
    return CursorPage<Post>(items: posts, nextCursor: next as String?);
  }

  static List<Post> _pagePostRows(Object? raw, String pageId, int limit) {
    if (raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed page timeline rows');
    }
    final posts = <Post>[], ids = <String>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_scheduledId.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['authorId'] != null ||
          row['authorPage'] is! Map<String, dynamic> ||
          (row['authorPage'] as Map)['pageId'] != pageId ||
          (row['authorPage'] as Map)['slug'] is! String ||
          ((row['authorPage'] as Map)['slug'] as String).isEmpty ||
          (row['authorPage'] as Map)['name'] is! String ||
          ((row['authorPage'] as Map)['name'] as String).trim().isEmpty ||
          (row['authorPage'] as Map)['verified'] is! bool ||
          row['communityId'] != null ||
          row['state'] != 'PUBLISHED' ||
          row['audience'] != 'PUBLIC' ||
          row['pendingApproval'] != false ||
          row['isOwn'] is! bool ||
          row['canReply'] is! bool ||
          row['allowReshare'] is! bool ||
          row['viewerBookmarked'] is! bool ||
          row['media'] is! List ||
          row['createdAt'] is! String ||
          !_scheduledInstant.hasMatch(row['createdAt'] as String) ||
          DateTime.tryParse(row['createdAt'] as String) == null ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((key) => row[key] is! int || (row[key] as int) < 0)) {
        throw const FormatException('Unconfirmed page timeline entry');
      }
      posts.add(Post.fromJson(row));
    }
    return List.unmodifiable(posts);
  }

  /// The moderation queue for a community: posts held for approval.
  Future<List<Post>> communityPendingExact(
    String communityId, {
    int limit = 25,
  }) async {
    if (limit < 1 || limit > 50) {
      throw const FormatException('Invalid review queue limit');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending?limit=$limit',
      fresh: true,
      onHeaders: (h) => complete = _wholeDiscussionJson(h),
    );
    if (!complete || raw is! List || raw.length > limit) {
      throw const FormatException('Unconfirmed community post review queue');
    }
    final posts = <Post>[], ids = <String>{};
    for (final row in raw) {
      if (row is! Map<String, dynamic> ||
          row['communityId'] != communityId ||
          row['id'] is! String ||
          !_pendingQueueId.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['state'] != 'PENDING_APPROVAL' ||
          row['pendingApproval'] != true ||
          row['authorPage'] != null ||
          row['authorId'] is! String ||
          !_pendingQueueId.hasMatch(row['authorId'] as String) ||
          row['isOwn'] is! bool ||
          row['createdAt'] is! String ||
          DateTime.tryParse(row['createdAt'] as String)?.isUtc != true ||
          (row['body'] != null && row['body'] is! String) ||
          row['media'] is! List ||
          (row['media'] as List).any(
            (asset) => asset is! Map<String, dynamic>,
          ) ||
          !const {
            'PUBLIC',
            'FOLLOWERS',
            'FRIENDS',
            'CLOSE_FRIENDS',
            'PRIVATE',
            'CUSTOM',
          }.contains(row['audience']) ||
          !const {'POST', 'REPOST', 'QUOTE'}.contains(row['kind']) ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((k) => row[k] is! int || (row[k] as int) < 0) ||
          const [
            'viewerBookmarked',
            'canReply',
            'allowReshare',
          ].any((k) => row[k] is! bool)) {
        throw const FormatException('Unconfirmed community post review row');
      }
      posts.add(Post.fromJson(row));
    }
    return List.unmodifiable(posts);
  }

  Future<void> decideCommunityPostExact(
    String communityId,
    String postId, {
    required bool approve,
  }) async {
    if (!_pendingQueueId.hasMatch(postId) ||
        communityId.isEmpty ||
        !await _api.postExactSessionNoContent(
          '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending/${Uri.encodeComponent(postId)}/${approve ? 'approve' : 'reject'}',
        )) {
      throw const FormatException('Unconfirmed community post review decision');
    }
  }

  Future<List<Post>> communityPending(String communityId, {int limit = 30}) =>
      _list(
        '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending',
        limit: limit,
      );

  Future<void> approveCommunityPost(
    String communityId,
    String postId,
  ) => _api.post(
    '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending/${Uri.encodeComponent(postId)}/approve',
  );

  Future<void> rejectCommunityPost(
    String communityId,
    String postId, {
    String? reason,
  }) => _api.post(
    '/api/v1/posts/community/${Uri.encodeComponent(communityId)}/pending/${Uri.encodeComponent(postId)}/reject',
    body: reason == null ? null : {'reason': reason},
  );

  // ------------------------------------------------------- event discussion
  static bool _wholeDiscussionJson(Map<String, String> headers) {
    final h = {
      for (final entry in headers.entries) entry.key.toLowerCase(): entry.value,
    };
    return _wholeScheduledJson(h) && !h.containsKey('x-next-cursor');
  }

  static const _discussionAudiences = {
    'PUBLIC',
    'FOLLOWERS',
    'FRIENDS',
    'CLOSE_FRIENDS',
    'PRIVATE',
  };
  static Post _discussionEntry(Object? raw) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_scheduledId.hasMatch(raw['id'] as String) ||
        raw['authorId'] is! String ||
        (raw['authorId'] as String).isEmpty ||
        raw['authorPage'] != null ||
        raw['communityId'] != null ||
        raw['kind'] != 'POST' ||
        raw['state'] != 'PUBLISHED' ||
        raw['pendingApproval'] != false ||
        raw['allowReshare'] != false ||
        raw['isOwn'] is! bool ||
        raw['viewerBookmarked'] is! bool ||
        raw['canReply'] is! bool ||
        !_discussionAudiences.contains(raw['audience']) ||
        raw['createdAt'] is! String ||
        !_scheduledInstant.hasMatch(raw['createdAt'] as String) ||
        DateTime.tryParse(raw['createdAt'] as String) == null ||
        raw['media'] is! List ||
        (raw['body'] != null && raw['body'] is! String) ||
        const [
          'reactionCount',
          'commentCount',
          'shareCount',
        ].any((key) => raw[key] is! int || (raw[key] as int) < 0)) {
      throw const FormatException('Unconfirmed event discussion entry');
    }
    return Post.fromJson(raw);
  }

  /// Exact signed current scoped thread. An empty page may still have more;
  /// a missing/null continuation is the only end, never a guessed timestamp.
  Future<CursorPage<Post>> eventDiscussion(
    String eventId, {
    String? cursor,
    int limit = 20,
  }) async {
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/discussion?$query',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit) {
      throw const FormatException('Unconfirmed event discussion');
    }
    final next = raw['nextCursor'], total = raw['totalCount'];
    if (next != null &&
            (next is! String || next.trim().isEmpty || next == cursor) ||
        total != null && (total is! int || total < 0)) {
      throw const FormatException('Invalid discussion continuation');
    }
    final items = <Post>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      final post = _discussionEntry(row);
      if (!ids.add(post.id)) {
        throw const FormatException('Duplicate discussion entry');
      }
      items.add(post);
    }
    return CursorPage(
      items: items,
      nextCursor: next as String?,
      totalCount: total as int?,
    );
  }

  static String _discussionBody(String body) {
    // Java String.strip uses Character.isWhitespace (not Dart's wider
    // trim set). Compare the actual submitted string's canonical receipt.
    const whitespace =
        r'[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]';
    return body
        .replaceFirst(RegExp('^$whitespace+'), '')
        .replaceFirst(RegExp('$whitespace+\$'), '')
        .replaceAll(RegExp(r'\n{3,}'), '\n\n');
  }

  static bool validDiscussionBody(String body) =>
      body.length <= 5000 && _discussionBody(body).isNotEmpty;

  /// One exact 201 scoped to the selected event route. PostView has no
  /// eventId field, so independently assert own identity/body/standing
  /// without inventing a separate event pairing proof.
  Future<Post> postToEventDiscussion(
    String eventId,
    String body, {
    required String owner,
  }) async {
    final expected = _discussionBody(body);
    if (owner.isEmpty || expected.isEmpty || body.length > 5000) {
      throw const FormatException('Invalid discussion body');
    }
    var complete = false;
    final raw = await _api.postExactSession(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/discussion',
      expectedStatus: 201,
      body: {'body': body, 'mediaAssetIds': <String>[]},
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['media'] is! List ||
        (raw['media'] as List).isNotEmpty ||
        raw['originalPost'] != null ||
        raw['poll'] != null ||
        raw['scheduledFor'] != null ||
        raw['archivedAt'] != null) {
      throw const FormatException('Unconfirmed discussion creation');
    }
    final post = _discussionEntry(raw);
    if (!post.isOwn ||
        post.authorId != owner ||
        post.body != expected ||
        post.media.isNotEmpty) {
      throw const FormatException('Unconfirmed discussion creation');
    }
    return post;
  }

  /// Host/cohost removal requires its exact empty 204. A missing/repeated
  /// entry is not an acknowledgement of this particular request.
  Future<void> removeFromEventDiscussion(String eventId, String postId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/events/${Uri.encodeComponent(eventId)}/discussion/${Uri.encodeComponent(postId)}',
      requireEmptyBody: true,
    )) {
      throw const FormatException('Unconfirmed discussion removal');
    }
  }

  // ----------------------------------------------------------- community pins
  /// A community's pinned posts, most recently pinned first. A bare array — at most a handful.
  Future<List<Post>> communityPins(String communityId) =>
      _list('/api/v1/communities/${Uri.encodeComponent(communityId)}/pins');

  Future<List<Post>> communityPinsExact(String communityId) async {
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/pins',
      fresh: true,
      onHeaders: (headers) => complete = _wholeDiscussionJson(headers),
    );
    if (!complete) throw const FormatException('Unconfirmed community pins');
    return _communityPostRows(raw, communityId, 10);
  }

  /// Pins a post (moderator or owner; idempotent) and returns the pinned list after the change. At the cap the
  /// server answers `VALIDATION_FAILED` with field `postId` code `TOO_MANY_PINS`.
  Future<List<Post>> pinInCommunity(String communityId, String postId) async {
    final json = await _api.put(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/pins/${Uri.encodeComponent(postId)}',
    );
    return (json is List ? json : const [])
        .whereType<Map<String, dynamic>>()
        .map(Post.fromJson)
        .toList(growable: false);
  }

  Future<void> unpinInCommunity(
    String communityId,
    String postId,
  ) => _api.delete(
    '/api/v1/communities/${Uri.encodeComponent(communityId)}/pins/${Uri.encodeComponent(postId)}',
  );

  /// A community moderator removes a published post from the community (V1078). [reason] is one of
  /// `CommunityRemovalReason` and is shown to the author; [note] is for co-moderators only (the moderation log)
  /// and is sent only when non-blank. Idempotent server-side; 403 when the moderator does not outrank the
  /// author, 404 for a post that is gone, held, or by somebody in a block with the moderator.
  Future<void> removeFromCommunity(
    String communityId,
    String postId, {
    required String reason,
    String? note,
  }) {
    final trimmed = note?.trim() ?? '';
    return _api.delete(
      '/api/v1/communities/${Uri.encodeComponent(communityId)}/posts/${Uri.encodeComponent(postId)}',
      body: {'reason': reason, if (trimmed.isNotEmpty) 'note': trimmed},
    );
  }

  // ---------------------------------------------------------------- bookmarks

  /// Ordinary save explicitly preserves any existing collection. All server
  /// replicas must support preserveExisting before this client rolls out.
  Future<BookmarkWriteReceipt> bookmark(
    String postId, {
    String? collection,
  }) async {
    final preserve = collection == null;
    final label = collection?.trim();
    final expected = label == null || label.isEmpty ? null : label;
    var complete = false;
    final raw = await _api.putExactSession(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark',
      body: preserve ? {'preserveExisting': true} : {'collection': expected},
      onHeaders: (headers) => complete = _wholeScheduledJson(headers),
    );
    final receipt = complete
        ? BookmarkWriteReceipt.parseExact(
            raw,
            expectedPost: postId,
            expectedCollection: expected,
            preserveExisting: preserve,
          )
        : null;
    if (receipt == null) throw _bookmarkUnconfirmed();
    return receipt;
  }

  Future<void> removeBookmark(String postId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/bookmark',
      requireEmptyBody: true,
    )) {
      throw _bookmarkUnconfirmed();
    }
  }

  /// Read-only reconciliation of the current viewer's exact visible post.
  Future<bool?> readBookmarkState(String postId) async {
    var complete = false;
    try {
      final raw = await _api.readExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}',
        onHeaders: (headers) => complete = _wholeScheduledJson(headers),
      );
      if (!complete ||
          raw is! Map<String, dynamic> ||
          raw['id'] != postId ||
          raw['viewerBookmarked'] is! bool) {
        return null;
      }
      return raw['viewerBookmarked'] as bool;
    } catch (_) {
      return null;
    }
  }

  static ApiException _bookmarkUnconfirmed() => ApiException(
    status: 409,
    code: 'BOOKMARK_UNCONFIRMED',
    message: 'The bookmark outcome could not be confirmed.',
  );

  // ----------------------------------------------------------------- hashtags

  /// Canonical tag matching the native full scanner: only an optional
  /// single leading sigil, letters/digits/underscore, and letter-attached
  /// non-spacing or spacing combining marks; at least one letter.
  static String? canonicalHashtag(String raw) {
    const whitespace =
        r'[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]';
    var value = raw
        .replaceFirst(RegExp('^$whitespace+'), '')
        .replaceFirst(RegExp('$whitespace+\$'), '');
    if (value.startsWith('#')) value = value.substring(1);
    if (value.isEmpty ||
        value.length > 100 ||
        !RegExp(
          r'^(?:\p{L}[\p{Mn}\p{Mc}]*|\p{Nd}|_)+$',
          unicode: true,
        ).hasMatch(value) ||
        !RegExp(r'\p{L}', unicode: true).hasMatch(value)) {
      return null;
    }
    return value.toLowerCase();
  }

  Future<bool> _setHashtagFollowing(String tag, bool desired) async {
    if (canonicalHashtag(tag) != tag) {
      throw const FormatException('Invalid hashtag target');
    }
    final path = '/api/v1/hashtags/${Uri.encodeComponent(tag)}/follow';
    var complete = false;
    void headers(Map<String, String> h) => complete = _wholeDiscussionJson(h);
    final raw = desired
        ? await _api.putExactSession(path, onHeaders: headers)
        : await _api.deleteExactSessionJson(path, onHeaders: headers);
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['tag'] != tag ||
        raw['following'] != desired) {
      throw const FormatException('Unconfirmed hashtag follow receipt');
    }
    return desired;
  }

  Future<bool> followHashtag(String tag) => _setHashtagFollowing(tag, true);
  Future<bool> unfollowHashtag(String tag) => _setHashtagFollowing(tag, false);

  /// One page of the tags the caller follows (`{tag, followedAt}`), newest first.
  Future<CursorPage<String>> followedHashtags({
    String? cursor,
    int limit = 50,
  }) async {
    if (limit < 1 || limit > 100 || (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid followed hashtags window');
    }
    var complete = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final raw = await _api.readExactSession(
      '/api/v1/users/me/hashtags?$query',
      fresh: true,
      onHeaders: (h) => complete = _wholeDiscussionJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed followed hashtags page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid followed hashtags continuation');
    }
    final tags = <String>[], seen = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['tag'] is! String ||
          canonicalHashtag(row['tag'] as String) != row['tag'] ||
          !seen.add(row['tag'] as String) ||
          row['followedAt'] is! String ||
          DateTime.tryParse(row['followedAt'] as String) == null) {
        throw const FormatException('Unconfirmed followed hashtag');
      }
      tags.add(row['tag'] as String);
    }
    return CursorPage(
      items: List.unmodifiable(tags),
      nextCursor: next as String?,
    );
  }

  /// Current signed-in header. Unknown is never false or a zero count.
  Future<HashtagSummary> hashtag(String tag) async {
    if (canonicalHashtag(tag) != tag) {
      throw const FormatException('Invalid hashtag target');
    }
    var complete = false;
    final raw = await _api.readExactSession(
      '/api/v1/hashtags/${Uri.encodeComponent(tag)}',
      fresh: true,
      onHeaders: (h) => complete = _wholeDiscussionJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        raw['tag'] != tag ||
        raw['following'] is! bool ||
        raw['postCount'] is! int ||
        (raw['postCount'] as int) < 0) {
      throw const FormatException('Unconfirmed hashtag summary');
    }
    return HashtagSummary(
      tag: tag,
      following: raw['following'] as bool,
      postCount: raw['postCount'] as int,
    );
  }

  /// Signed current viewer/tag timeline. Gate-trimmed short/empty pages
  /// may continue; never derive an unsigned timestamp cursor.
  Future<CursorPage<Post>> hashtagPosts(
    String tag, {
    String? cursor,
    int limit = 20,
  }) async {
    if (canonicalHashtag(tag) != tag ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && cursor.trim().isEmpty)) {
      throw const FormatException('Invalid hashtag page request');
    }
    var complete = false;
    final query = Uri(
      queryParameters: {'limit': '$limit', 'cursor': ?cursor},
    ).query;
    final raw = await _api.readExactSession(
      '/api/v1/hashtags/${Uri.encodeComponent(tag)}/posts?$query',
      fresh: true,
      onHeaders: (h) => complete = _wholeDiscussionJson(h),
    );
    if (!complete ||
        raw is! Map<String, dynamic> ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit) {
      throw const FormatException('Unconfirmed hashtag page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String || next.trim().isEmpty || next == cursor)) {
      throw const FormatException('Invalid hashtag continuation');
    }
    final posts = <Post>[], ids = <String>{};
    for (final row in raw['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !_scheduledId.hasMatch(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['state'] != 'PUBLISHED' ||
          row['pendingApproval'] != false ||
          row['archivedAt'] != null ||
          row['scheduledFor'] != null ||
          !const {'POST', 'REPOST', 'QUOTE'}.contains(row['kind']) ||
          !const {
            'PUBLIC',
            'FOLLOWERS',
            'FRIENDS',
            'CLOSE_FRIENDS',
            'PRIVATE',
            'CUSTOM',
          }.contains(row['audience']) ||
          (row['body'] != null && row['body'] is! String) ||
          row['createdAt'] is! String ||
          !_scheduledInstant.hasMatch(row['createdAt'] as String) ||
          DateTime.tryParse(row['createdAt'] as String)?.isUtc != true ||
          row['media'] is! List ||
          (row['media'] as List).any(
            (asset) => asset is! Map<String, dynamic>,
          ) ||
          row['entities'] is! List ||
          !(row['entities'] as List).any(
            (e) =>
                e is Map<String, dynamic> &&
                e['kind'] == 'HASHTAG' &&
                e['hashtag'] == tag,
          ) ||
          const [
            'reactionCount',
            'commentCount',
            'shareCount',
          ].any((k) => row[k] is! int || (row[k] as int) < 0) ||
          const [
            'viewerBookmarked',
            'canReply',
            'allowReshare',
            'isOwn',
          ].any((k) => row[k] is! bool)) {
        throw const FormatException('Unconfirmed hashtag page row');
      }
      final page = row['authorPage'], author = row['authorId'];
      if (page == null
          ? author is! String || !_scheduledId.hasMatch(author)
          : author != null ||
                page is! Map<String, dynamic> ||
                page['pageId'] is! String ||
                !_scheduledId.hasMatch(page['pageId'] as String) ||
                page['slug'] is! String ||
                (page['slug'] as String).isEmpty ||
                page['name'] is! String ||
                (page['name'] as String).trim().isEmpty ||
                page['verified'] is! bool ||
                row['authorHandle'] != null ||
                row['authorDisplayName'] != null) {
        throw const FormatException('Unconfirmed hashtag post author');
      }
      posts.add(Post.fromJson(row));
    }
    return CursorPage(
      items: List.unmodifiable(posts),
      nextCursor: next as String?,
    );
  }

  // ------------------------------------------------------------------- shares

  /// Reposts, optionally as a quote when [comment] is given.
  /// A quote is a new own PostView tied to the selected immediate original.
  /// An uncertain receipt is not a successful ordinary post or a reason to retry.
  Future<Post> quoteExact(
    String postId, {
    required String body,
    required String audience,
    required String owner,
    required String idempotencyKey,
  }) async {
    if (body.trim().isEmpty || body.length > 5000 || audience == 'CUSTOM') {
      throw ApiException(
        status: 400,
        code: 'QUOTE_INVALID',
        message: 'A quote requires text and a supported audience.',
      );
    }
    var complete = false;
    try {
      final raw = await _api.postExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}/share',
        expectedStatus: 201,
        idempotencyKey: idempotencyKey,
        body: {'body': body, 'audience': audience},
        onHeaders: (headers) => complete = _wholeScheduledJson(headers),
      );
      if (!_exactCreateReceipt(
            raw,
            complete,
            owner,
            null,
            null,
            null,
            audience,
            body,
          ) ||
          raw is! Map<String, dynamic> ||
          raw['kind'] != 'QUOTE' ||
          raw['originalPost'] is! Map<String, dynamic> ||
          (raw['originalPost'] as Map<String, dynamic>)['id'] != postId) {
        throw _unconfirmedCreate();
      }
      return Post.fromJson(raw);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw _unconfirmedCreate();
    }
  }

  /// A plain repost may return an existing own repost (still 201), so the
  /// receipt confirms the requested state but not a new insertion or root count.
  Future<Post> repostExact(
    String postId, {
    required String expectedRoot,
    required String owner,
    required String idempotencyKey,
  }) async {
    var complete = false;
    try {
      final raw = await _api.postExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}/share',
        expectedStatus: 201,
        idempotencyKey: idempotencyKey,
        onHeaders: (headers) => complete = _wholeScheduledJson(headers),
      );
      if (!complete ||
          raw is! Map<String, dynamic> ||
          raw['id'] is! String ||
          !_scheduledId.hasMatch(raw['id'] as String) ||
          raw['isOwn'] != true ||
          raw['authorId'] != owner ||
          raw['kind'] != 'REPOST' ||
          raw['state'] != 'PUBLISHED' ||
          raw['pendingApproval'] != false ||
          raw['authorPage'] != null ||
          raw['communityId'] != null ||
          raw['scheduledFor'] != null ||
          raw['archivedAt'] != null ||
          raw['body'] != null ||
          !const [
            'PUBLIC',
            'FOLLOWERS',
            'FRIENDS',
            'CLOSE_FRIENDS',
            'PRIVATE',
            'CUSTOM',
          ].contains(raw['audience']) ||
          raw['originalPost'] is! Map<String, dynamic> ||
          (raw['originalPost'] as Map<String, dynamic>)['id'] != expectedRoot) {
        throw _unconfirmedCreate();
      }
      return Post.fromJson(raw);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw _unconfirmedCreate();
    }
  }

  /// The share count belongs to this exact visible post, not the newly
  /// returned repost wrapper. Unknown is not zero.
  Future<int?> readShareCount(String postId) =>
      _readPostCount(postId, 'shareCount');

  Future<int?> readCommentCount(String postId) =>
      _readPostCount(postId, 'commentCount');

  Future<int?> _readPostCount(String postId, String field) async {
    var complete = false;
    try {
      final raw = await _api.readExactSession(
        '/api/v1/posts/${Uri.encodeComponent(postId)}',
        onHeaders: (headers) => complete = _wholeScheduledJson(headers),
      );
      if (!complete ||
          raw is! Map<String, dynamic> ||
          raw['id'] != postId ||
          raw[field] is! int ||
          (raw[field] as int) < 0) {
        return null;
      }
      return raw[field] as int;
    } catch (_) {
      return null;
    }
  }

  Future<Post?> share(String postId, {String? comment}) async {
    final json = await _api.post(
      '/api/v1/posts/${Uri.encodeComponent(postId)}/share',
      body: comment == null ? null : {'body': comment},
    );
    return json is Map<String, dynamic> ? Post.fromJson(json) : null;
  }

  Future<void> removeShare(String postId) =>
      _api.delete('/api/v1/posts/${Uri.encodeComponent(postId)}/share');

  Future<List<Post>> _list(
    String path, {
    DateTime? before,
    int limit = 20,
  }) async {
    final json = await _api.get(
      path,
      query: {
        'limit': limit,
        if (before != null) 'before': before.toUtc().toIso8601String(),
      },
    );
    final items = json is List
        ? json
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items
        .whereType<Map<String, dynamic>>()
        .map(Post.fromJson)
        .toList(growable: false);
  }
}
