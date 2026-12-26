import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/comment.dart';
import '../models/message.dart';
import '../models/post.dart';
import 'comment_service.dart';
import 'message_service.dart';
import 'post_service.dart';

/// What an [OutboxEntry] will do when it drains.
///
/// Persisted by [wire]. An entry written by a build that predates this enum has no `kind` and is read as
/// [post], which is the only kind that build could have queued.
enum OutboxKind {
  post('post'),
  comment('comment'),
  reaction('reaction'),

  /// A direct or group message's text. [OutboxEntry.key] is the message's `clientId`, which is the
  /// server's idempotency handle for sends, and [OutboxEntry.targetId] the conversation.
  message('message');

  const OutboxKind(this.wire);
  final String wire;

  static OutboxKind fromWire(String? value) => OutboxKind.values.firstWhere(
    (kind) => kind.wire == value,
    orElse: () => OutboxKind.post,
  );
}

/// One mutation waiting to be sent: a post, a comment, a reaction, or a text message.
@immutable
class OutboxEntry {
  const OutboxEntry({
    required this.key,
    required this.body,
    required this.audience,
    required this.createdAt,
    this.kind = OutboxKind.post,
    this.replySettings,
    this.communityId,
    this.communityName,
    this.targetType,
    this.targetId,
    this.parentCommentId,
    this.reactionType,
    this.attempts = 0,
    this.lastError,
    this.feeling,
    this.locationName,
    this.replyToMessageId,
    this.messageOwner,
    this.messageNeverAttempted = false,
    this.mediaAssetId,
    this.messageReviewVersion = 0,
    this.messageReplayEligible = false,
    this.postOwner,
    this.postNeverAttempted = false,
    this.reactionOwner,
    this.reactionNeverAttempted = false,
    this.commentOwner,
    this.commentNeverAttempted = false,
    this.commentGifMediaId,
  });

  /// The idempotency key. Generated once, when the entry is queued, and **never regenerated** — that is
  /// what makes a retry safe rather than a duplicate.
  final String key;

  final OutboxKind kind;

  /// The post or comment text. Empty for a reaction.
  final String body;
  final String audience;
  final DateTime createdAt;
  final String? replySettings;
  final String? communityId;
  final String? communityName;

  /// For a comment: `POST`, with [targetId] the post id. For a reaction: the reaction target type.
  final String? targetType;
  final String? targetId;
  final String? parentCommentId;

  /// The reaction to set, or null to remove the viewer's reaction.
  final String? reactionType;

  final int attempts;
  final String? lastError;

  /// A queued post's feeling key and place name. Plain values with nothing to reap, so unlike media they
  /// survive the queue.
  final String? feeling;
  final String? locationName;

  /// For a message: the message it replies to.
  final String? replyToMessageId;
  final String? messageOwner;
  final String? mediaAssetId;

  /// Only an explicitly never-dispatched entry can drain. Legacy entries
  /// without a marker may already have landed; they are not replayable.
  final bool messageNeverAttempted;

  /// Only newly recorded, explicitly observed ambiguous outcomes may be
  /// considered for manual replay. Older persisted records and crashes
  /// before an observed outcome remain review-only.
  final int messageReviewVersion;
  final bool messageReplayEligible;

  /// Only a queue entry with explicit own identity and a durable never-attempted
  /// marker may perform its first dispatch. Legacy or attempted posts never replay.
  final String? postOwner;
  final bool postNeverAttempted;
  final String? reactionOwner;
  final bool reactionNeverAttempted;
  final String? commentOwner;
  final bool commentNeverAttempted;

  /// Immutable selected media ID only. GIF comments are review-only once
  /// persisted, never queued for automatic first delivery or replay.
  final String? commentGifMediaId;

  OutboxEntry withAttempt({
    String? error,
    bool? replayEligible,
    bool increment = true,
  }) => OutboxEntry(
    key: key,
    kind: kind,
    body: body,
    audience: audience,
    createdAt: createdAt,
    replySettings: replySettings,
    communityId: communityId,
    communityName: communityName,
    targetType: targetType,
    targetId: targetId,
    parentCommentId: parentCommentId,
    reactionType: reactionType,
    attempts: attempts + (increment ? 1 : 0),
    lastError: error,
    feeling: feeling,
    locationName: locationName,
    replyToMessageId: replyToMessageId,
    messageOwner: messageOwner,
    mediaAssetId: mediaAssetId,
    messageReviewVersion: messageReviewVersion,
    messageReplayEligible: replayEligible ?? messageReplayEligible,
    postOwner: postOwner,
    reactionOwner: reactionOwner,
    commentOwner: commentOwner,
    commentGifMediaId: commentGifMediaId,
  );

  Map<String, Object?> toJson() => {
    'key': key,
    'kind': kind.wire,
    'body': body,
    'audience': audience,
    'createdAt': createdAt.toIso8601String(),
    if (replySettings != null) 'replySettings': replySettings,
    if (communityId != null) 'communityId': communityId,
    if (communityName != null) 'communityName': communityName,
    if (targetType != null) 'targetType': targetType,
    if (targetId != null) 'targetId': targetId,
    if (parentCommentId != null) 'parentCommentId': parentCommentId,
    if (reactionType != null) 'reactionType': reactionType,
    'attempts': attempts,
    if (lastError != null) 'lastError': lastError,
    if (feeling != null) 'feeling': feeling,
    if (locationName != null) 'locationName': locationName,
    if (replyToMessageId != null) 'replyToMessageId': replyToMessageId,
    if (kind == OutboxKind.message) 'messageOwner': messageOwner,
    if (kind == OutboxKind.message)
      'messageNeverAttempted': messageNeverAttempted,
    if (mediaAssetId != null) 'mediaAssetId': mediaAssetId,
    if (kind == OutboxKind.message)
      'messageReviewVersion': messageReviewVersion,
    if (kind == OutboxKind.message)
      'messageReplayEligible': messageReplayEligible,
    if (kind == OutboxKind.post) 'postOwner': postOwner,
    if (kind == OutboxKind.post) 'postNeverAttempted': postNeverAttempted,
    if (kind == OutboxKind.reaction) 'reactionOwner': reactionOwner,
    if (kind == OutboxKind.reaction)
      'reactionNeverAttempted': reactionNeverAttempted,
    if (kind == OutboxKind.comment) 'commentOwner': commentOwner,
    if (kind == OutboxKind.comment)
      'commentNeverAttempted': commentNeverAttempted,
    if (kind == OutboxKind.comment && commentGifMediaId != null)
      'commentGifMediaId': commentGifMediaId,
  };

  static OutboxEntry? tryFromJson(Map<String, dynamic> json) {
    final key = json['key'] as String?;
    final body = json['body'] as String?;
    if (key == null || key.isEmpty || body == null) return null;
    final kind = OutboxKind.fromWire(json['kind'] as String?);
    final targetId = json['targetId'] as String?;
    // A comment or reaction with no target cannot be sent anywhere; dropping it on read is better than
    // carrying an entry that fails every drain.
    if (kind != OutboxKind.post && (targetId == null || targetId.isEmpty)) {
      return null;
    }
    return OutboxEntry(
      key: key,
      kind: kind,
      body: body,
      audience: json['audience'] as String? ?? 'PUBLIC',
      createdAt:
          DateTime.tryParse(json['createdAt'] as String? ?? '') ??
          DateTime.now(),
      replySettings: json['replySettings'] as String?,
      communityId: json['communityId'] as String?,
      communityName: json['communityName'] as String?,
      targetType: json['targetType'] as String?,
      targetId: targetId,
      parentCommentId: json['parentCommentId'] as String?,
      reactionType: json['reactionType'] as String?,
      attempts: (json['attempts'] as num?)?.toInt() ?? 0,
      lastError: json['lastError'] as String?,
      feeling: json['feeling'] as String?,
      locationName: json['locationName'] as String?,
      replyToMessageId: json['replyToMessageId'] as String?,
      messageOwner: json['messageOwner'] as String?,
      messageNeverAttempted:
          json['messageNeverAttempted'] == true && json['mediaAssetId'] == null,
      mediaAssetId: json['mediaAssetId'] as String?,
      messageReviewVersion:
          json['messageReviewVersion'] is int &&
              json['messageReviewVersion'] == 1
          ? 1
          : 0,
      messageReplayEligible: json['messageReplayEligible'] == true,
      commentOwner: json['commentOwner'] is String
          ? json['commentOwner'] as String
          : null,
      commentGifMediaId:
          kind == OutboxKind.comment && json['commentGifMediaId'] is String
          ? json['commentGifMediaId'] as String
          : null,
      commentNeverAttempted:
          json['commentGifMediaId'] == null &&
          json['commentNeverAttempted'] == true &&
          json['commentOwner'] is String &&
          (json['commentOwner'] as String).isNotEmpty &&
          json['attempts'] == 0,
      reactionOwner: json['reactionOwner'] is String
          ? json['reactionOwner'] as String
          : null,
      reactionNeverAttempted:
          json['reactionNeverAttempted'] == true &&
          json['reactionOwner'] is String &&
          (json['reactionOwner'] as String).isNotEmpty &&
          json['attempts'] == 0,
      postOwner: json['postOwner'] is String
          ? json['postOwner'] as String
          : null,
      postNeverAttempted:
          json['postNeverAttempted'] == true &&
          json['postOwner'] is String &&
          json['attempts'] == 0,
    );
  }
}

/// A durable outbox for posts, comments, reactions and text messages made without a connection.
///
/// Messages keep their immutable clientId, owner, conversation and payload.
/// A never-attempted offline message can drain once; an attempted send is
/// persisted as review-only until exact own receipt/history reconciliation.
///
/// Brief §45: *nothing a user typed is lost.* A composer that shows "couldn't post" and keeps the text on
/// screen loses it the moment the app is killed, which on a phone is whenever the OS decides.
///
/// Posts retain their original queue key, but the generic response cache does
/// not provide an atomic durable create-once guarantee. A never-attempted
/// post drains once; an attempted ambiguous post remains review-only.
/// Comments still use the existing generic keyed interceptor.
///
/// **Reactions need no key, because they are a state rather than an event.** `PUT /reactions/…` sets the
/// viewer's reaction and `DELETE` clears it; sending either twice converges. So a newer reaction on the same
/// target *replaces* the queued one instead of queueing behind it — only the final state is worth sending.
///
/// ## What is deliberately not queued
///
/// **Anything with media for automatic dispatch.** GIF comment attempt review keeps only the immutable own ID, never queued bytes or a replay. The bytes would have to be persisted too, and an asset id from a previous
/// session may already have been reaped by the media pipeline. Restoring text and asking for the photo
/// again is honest; restoring a broken attachment is not.
///
/// **Anything the server *refused*.** A 4xx means the request arrived and was rejected on its merits — a
/// body over the limit, a suspended account, a community that requires approval the author does not have.
/// Retrying that produces the same refusal for ever. Only a transport failure, where no response was
/// received at all, is queued.
class Outbox extends ChangeNotifier {
  // Fields are private but the constructor parameters are public, so an initializing formal cannot be
  // used without exposing the private names as parameter names. Same trade-off as NexoraApiClient.
  // ignore_for_file: prefer_initializing_formals
  Outbox({
    required LocalStore store,
    required PostService posts,
    CommentService? comments,
    ReactionService? reactions,
    MessageService? messages,
    int Function()? sessionGeneration,
    int Function()? credentialEpoch,
    String? Function()? messageOwner,
    bool Function()? messageCanDispatch,
  }) : _store = store,
       _posts = posts,
       _comments = comments,
       _reactions = reactions,
       _messages = messages,
       _sessionGeneration = sessionGeneration,
       _credentialEpoch = credentialEpoch,
       _messageOwner = messageOwner,
       _messageCanDispatch = messageCanDispatch;

  final LocalStore _store;
  final PostService _posts;
  final CommentService? _comments;
  final ReactionService? _reactions;
  final MessageService? _messages;
  final int Function()? _sessionGeneration;
  final int Function()? _credentialEpoch;
  final String? Function()? _messageOwner;
  final bool Function()? _messageCanDispatch;

  bool _ownedMessage(OutboxEntry e) =>
      e.kind == OutboxKind.message &&
      e.messageOwner != null &&
      e.messageOwner == _messageOwner?.call();
  bool _ownedPost(OutboxEntry e) =>
      e.kind == OutboxKind.post &&
      e.postOwner != null &&
      e.postOwner!.isNotEmpty &&
      e.postOwner == _messageOwner?.call();
  bool _ownedReaction(OutboxEntry e) =>
      e.kind == OutboxKind.reaction &&
      e.reactionOwner != null &&
      e.reactionOwner!.isNotEmpty &&
      e.reactionOwner == _messageOwner?.call();
  bool _ownedComment(OutboxEntry e) =>
      e.kind == OutboxKind.comment &&
      e.commentOwner != null &&
      e.commentOwner!.isNotEmpty &&
      e.commentOwner == _messageOwner?.call();
  bool _dispatchable(OutboxEntry e) => switch (e.kind) {
    OutboxKind.message => _ownedMessage(e) && e.messageNeverAttempted,
    OutboxKind.post => _ownedPost(e) && e.postNeverAttempted,
    OutboxKind.reaction => _ownedReaction(e) && e.reactionNeverAttempted,
    OutboxKind.comment =>
      _ownedComment(e) &&
          e.commentNeverAttempted &&
          e.commentGifMediaId == null,
  };
  final _random = Random();

  /// Each queued message as the server stored it, the moment it drains — so an open conversation can swap
  /// its optimistic bubble (matched by `clientId`) for the real one without refetching the history.
  final _sentMessages = StreamController<Message>.broadcast();

  Stream<Message> get sentMessages => _sentMessages.stream;
  final _reactionReceipts = StreamController<ReactionQueueReceipt>.broadcast();
  Stream<ReactionQueueReceipt> get reactionReceipts => _reactionReceipts.stream;
  final _commentReceipts = StreamController<CommentQueueReceipt>.broadcast();
  Stream<CommentQueueReceipt> get commentReceipts => _commentReceipts.stream;

  List<OutboxEntry> _entries = const [];
  bool _draining = false;
  int _generation = 0;
  Future<void> _queueWrites = Future.value();
  final _manualReplays = <String, Object>{};
  final _postInFlight = <String>{};
  final _reactionInFlight = <String>{};
  final _commentInFlight = <String>{};

  /// Everything waiting to be sent, oldest first.
  List<OutboxEntry> get entries =>
      List.unmodifiable(_entries.where(_dispatchable));

  int get pendingCount => _entries
      .where(
        (entry) =>
            _dispatchable(entry) ||
            (_ownedPost(entry) && _postInFlight.contains(entry.key)) ||
            (_ownedComment(entry) && _commentInFlight.contains(entry.key)),
      )
      .length;

  /// Queued posts only — what the feed's "waiting to send" notice counts.
  int get pendingPostCount => _entries
      .where(
        (entry) =>
            _ownedPost(entry) &&
            (entry.postNeverAttempted || _postInFlight.contains(entry.key)),
      )
      .length;

  List<OutboxEntry> get reviewedPosts => List.unmodifiable(
    _entries.where(
      (entry) =>
          _ownedPost(entry) &&
          !entry.postNeverAttempted &&
          !_postInFlight.contains(entry.key),
    ),
  );

  Future<void> discardReviewedPost(OutboxEntry entry) async {
    if (!_ownedPost(entry) ||
        entry.postNeverAttempted ||
        _postInFlight.contains(entry.key) ||
        !_entries.any((e) => identical(e, entry))) {
      return;
    }
    await remove(entry.key);
  }

  /// Comments queued against one post, so the thread can show them as pending rather than missing.
  List<OutboxEntry> pendingCommentsFor(String postId) => _entries
      .where(
        (entry) =>
            _ownedComment(entry) &&
            entry.commentNeverAttempted &&
            entry.commentGifMediaId == null &&
            entry.targetId == postId,
      )
      .toList(growable: false);

  List<OutboxEntry> reviewedCommentsFor(String postId) => _entries
      .where(
        (entry) =>
            _ownedComment(entry) &&
            !entry.commentNeverAttempted &&
            !_commentInFlight.contains(entry.key) &&
            entry.targetId == postId,
      )
      .toList(growable: false);

  Future<void> discardReviewedComment(OutboxEntry entry) async {
    if (_currentComment(entry) &&
        !entry.commentNeverAttempted &&
        !_commentInFlight.contains(entry.key)) {
      await remove(entry.key);
    }
  }

  /// The reaction queued for a target, if any. `reactionType == null` on the result means "remove".
  OutboxEntry? pendingReactionFor(String targetType, String targetId) =>
      _entries
          .where(
            (entry) =>
                _ownedReaction(entry) &&
                entry.reactionNeverAttempted &&
                entry.targetType == targetType &&
                entry.targetId == targetId,
          )
          .firstOrNull;

  OutboxEntry? reviewedReactionFor(String targetType, String targetId) =>
      _entries
          .where(
            (e) =>
                _ownedReaction(e) &&
                !e.reactionNeverAttempted &&
                e.targetType == targetType &&
                e.targetId == targetId,
          )
          .firstOrNull;

  /// Messages waiting to send in one conversation, oldest first.
  List<OutboxEntry> pendingMessagesFor(String conversationId) => _entries
      .where(
        (entry) =>
            _ownedMessage(entry) &&
            entry.messageNeverAttempted &&
            entry.targetId == conversationId,
      )
      .toList(growable: false);

  /// Unconfirmed own messages, retained for read-only review, never automatic replay.
  List<OutboxEntry> failedMessagesFor(String conversationId) => _entries
      .where(
        (entry) =>
            _ownedMessage(entry) &&
            !entry.messageNeverAttempted &&
            entry.targetId == conversationId,
      )
      .toList(growable: false);

  bool get isDraining => _draining;

  /// Loads the persisted queue. Called once at startup.
  Future<void> load() async {
    final raw = await _store.readQueue();
    _entries = raw
        .whereType<Map<String, dynamic>>()
        .map(OutboxEntry.tryFromJson)
        .whereType<OutboxEntry>()
        .toList(growable: false);
    if (_entries.isNotEmpty) notifyListeners();
  }

  /// Generates a key that satisfies the server's grammar: 8–128 chars of `[A-Za-z0-9-_:.]`.
  ///
  /// Time-ordered so the queue sorts naturally, with randomness so two entries made in the same
  /// millisecond cannot collide — a collision would make the second replay the first one's response and
  /// silently vanish.
  String _newKey(String prefix) {
    final stamp = DateTime.now().toUtc().microsecondsSinceEpoch.toRadixString(
      36,
    );
    final nonce = _random.nextInt(1 << 32).toRadixString(36);
    return '$prefix-$stamp-$nonce';
  }

  /// Queues a post. Returns the entry, whose [OutboxEntry.key] identifies it for the life of the queue.
  Future<OutboxEntry> enqueue({
    required String body,
    required String audience,
    String? replySettings,
    String? communityId,
    String? communityName,
    String? feeling,
    String? locationName,
  }) async {
    final owner = _messageOwner?.call();
    if (owner == null ||
        owner.isEmpty ||
        _messageCanDispatch?.call() == false) {
      throw StateError('Post queue owner unavailable');
    }
    return _add(
      OutboxEntry(
        key: _newKey('post'),
        postOwner: owner,
        postNeverAttempted: true,
        body: body,
        audience: audience,
        createdAt: DateTime.now().toUtc(),
        replySettings: replySettings,
        communityId: communityId,
        communityName: communityName,
        feeling: feeling,
        locationName: locationName,
      ),
    );
  }

  /// Queues only a never-dispatched own comment and retains its immutable payload.
  Future<OutboxEntry> enqueueComment({
    required String postId,
    required String body,
    String? parentCommentId,
    String? expectedOwner,
  }) => _rememberComment(
    postId: postId,
    body: body,
    parentCommentId: parentCommentId,
    expectedOwner: expectedOwner,
    neverAttempted: true,
  );

  Future<OutboxEntry> rememberCommentForReview({
    required String postId,
    required String body,
    String? parentCommentId,
    required String expectedOwner,
    String? gifMediaId,
  }) => _rememberComment(
    postId: postId,
    body: body,
    parentCommentId: parentCommentId,
    expectedOwner: expectedOwner,
    neverAttempted: false,
    gifMediaId: gifMediaId,
  );

  Future<OutboxEntry> _rememberComment({
    required String postId,
    required String body,
    required String? parentCommentId,
    required String? expectedOwner,
    required bool neverAttempted,
    String? gifMediaId,
  }) async {
    final owner = _messageOwner?.call();
    if (owner == null ||
        owner.isEmpty ||
        (expectedOwner != null && owner != expectedOwner)) {
      throw StateError('No current comment owner');
    }
    if (gifMediaId != null &&
        (neverAttempted ||
            !RegExp(
              r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
            ).hasMatch(gifMediaId))) {
      throw StateError('GIF comments require a valid review-only asset');
    }
    final normalized = body.trim().replaceAll(RegExp(r'\n{3,}'), '\n\n');
    if (_entries.any(
      (e) =>
          _ownedComment(e) &&
          !e.commentNeverAttempted &&
          ((gifMediaId != null && e.commentGifMediaId == gifMediaId) ||
              (e.commentGifMediaId == gifMediaId &&
                  e.targetId == postId &&
                  e.parentCommentId == parentCommentId &&
                  e.body.trim().replaceAll(RegExp(r'\n{3,}'), '\n\n') ==
                      normalized)),
    )) {
      throw StateError('Identical comment needs review before another send');
    }
    final entry = OutboxEntry(
      key: _newKey('comment'),
      kind: OutboxKind.comment,
      body: body,
      audience: 'PUBLIC',
      createdAt: DateTime.now().toUtc(),
      targetType: 'POST',
      targetId: postId,
      parentCommentId: parentCommentId,
      commentOwner: owner,
      commentNeverAttempted: neverAttempted,
      commentGifMediaId: gifMediaId,
    );
    final generation = _generation,
        session = _sessionGeneration?.call(),
        epoch = _credentialEpoch?.call();
    if (!neverAttempted) _commentInFlight.add(entry.key);
    try {
      await _add(entry);
      if (generation != _generation ||
          session != _sessionGeneration?.call() ||
          epoch != _credentialEpoch?.call() ||
          !_currentComment(entry)) {
        throw StateError('Comment owner retired');
      }
      return entry;
    } catch (_) {
      if (generation == _generation) _commentInFlight.remove(entry.key);
      rethrow;
    }
  }

  bool _currentComment(OutboxEntry e) =>
      _ownedComment(e) && _entries.any((candidate) => identical(e, candidate));

  bool mayDispatchComment(OutboxEntry e) =>
      _currentComment(e) &&
      !e.commentNeverAttempted &&
      _commentInFlight.contains(e.key) &&
      _messageCanDispatch?.call() != false;

  void finishCommentAttempt(OutboxEntry e) {
    if (_commentInFlight.remove(e.key)) notifyListeners();
  }

  Future<bool> completeComment(OutboxEntry e, Comment result) async {
    if (!_currentComment(e) ||
        e.commentNeverAttempted ||
        result.authorId != e.commentOwner ||
        !result.isOwn ||
        result.postId != e.targetId ||
        result.parentCommentId != e.parentCommentId ||
        result.gifUnavailable ||
        result.gif?.id != e.commentGifMediaId ||
        result.body != e.body.trim().replaceAll(RegExp(r'\n{3,}'), '\n\n')) {
      return false;
    }
    final generation = _generation,
        session = _sessionGeneration?.call(),
        epoch = _credentialEpoch?.call();
    await remove(e.key);
    if (generation != _generation ||
        session != _sessionGeneration?.call() ||
        epoch != _credentialEpoch?.call() ||
        !_ownedComment(e)) {
      return false;
    }
    if (!_commentReceipts.isClosed) {
      _commentReceipts.add(
        CommentQueueReceipt(
          owner: e.commentOwner!,
          epoch: epoch,
          comment: result,
        ),
      );
    }
    return true;
  }

  /// A known rejection can leave the editor text recoverable after the original
  /// UI hands off; automatic retry is never a safe response.
  Future<void> retainCommentFailure(OutboxEntry entry, Object error) async {
    if (!_currentComment(entry) || entry.commentNeverAttempted) return;
    final replacement = entry.withAttempt(
      increment: false,
      error: error is ApiException ? error.message : null,
    );
    _entries = _entries
        .map((e) => identical(e, entry) ? replacement : e)
        .toList(growable: false);
    try {
      await _persist();
    } catch (_) {}
    notifyListeners();
  }

  Future<void> refuseComment(OutboxEntry entry) async {
    if (_currentComment(entry) && !entry.commentNeverAttempted) {
      await remove(entry.key);
    }
  }

  /// Queues the viewer's reaction on a target, replacing any reaction already queued for it.
  ///
  /// [reactionType] null means "remove my reaction". Replacing rather than appending is correct because the
  /// server call is a state set: `LIKE` then `LOVE` then nothing, sent in order, ends exactly where sending
  /// only "nothing" does — and costs three requests on a connection that has only just come back.
  Future<OutboxEntry> enqueueReaction({
    required String targetType,
    required String targetId,
    String? reactionType,
    String? expectedOwner,
  }) => _rememberReaction(
    targetType: targetType,
    targetId: targetId,
    reactionType: reactionType,
    expectedOwner: expectedOwner,
    neverAttempted: true,
  );

  Future<OutboxEntry> rememberReactionForReview({
    required String targetType,
    required String targetId,
    required String? reactionType,
    required String expectedOwner,
  }) => _rememberReaction(
    targetType: targetType,
    targetId: targetId,
    reactionType: reactionType,
    expectedOwner: expectedOwner,
    neverAttempted: false,
  );

  Future<OutboxEntry> _rememberReaction({
    required String targetType,
    required String targetId,
    required String? reactionType,
    required String? expectedOwner,
    required bool neverAttempted,
  }) async {
    final owner = _messageOwner?.call();
    if (owner == null ||
        owner.isEmpty ||
        (expectedOwner != null && owner != expectedOwner) ||
        reviewedReactionFor(targetType, targetId) != null) {
      throw StateError('Current reaction owner or unresolved review');
    }
    final generation = _generation;
    final session = _sessionGeneration?.call();
    final epoch = _credentialEpoch?.call();
    _entries = _entries
        .where(
          (e) =>
              !(_ownedReaction(e) &&
                  e.reactionNeverAttempted &&
                  e.targetType == targetType &&
                  e.targetId == targetId),
        )
        .toList(growable: false);
    final entry = OutboxEntry(
      key: _newKey('reaction'),
      kind: OutboxKind.reaction,
      body: '',
      audience: 'PUBLIC',
      createdAt: DateTime.now().toUtc(),
      targetType: targetType,
      targetId: targetId,
      reactionType: reactionType,
      reactionOwner: owner,
      reactionNeverAttempted: neverAttempted,
    );
    if (!neverAttempted) _reactionInFlight.add(entry.key);
    try {
      await _add(entry);
      if (generation != _generation ||
          session != _sessionGeneration?.call() ||
          epoch != _credentialEpoch?.call() ||
          !_currentReaction(entry)) {
        throw StateError('Reaction owner retired');
      }
      return entry;
    } catch (_) {
      if (generation == _generation) _reactionInFlight.remove(entry.key);
      rethrow;
    }
  }

  bool _currentReaction(OutboxEntry e) =>
      _ownedReaction(e) && _entries.any((candidate) => identical(e, candidate));

  bool mayDispatchReaction(OutboxEntry e) =>
      _currentReaction(e) &&
      !e.reactionNeverAttempted &&
      _reactionInFlight.contains(e.key) &&
      _messageCanDispatch?.call() != false;

  void finishReactionAttempt(OutboxEntry e) {
    if (_reactionInFlight.remove(e.key)) notifyListeners();
  }

  Future<bool> completeReaction(OutboxEntry e, ReactionSummary result) async {
    if (!_currentReaction(e) ||
        e.reactionNeverAttempted ||
        result.viewerReaction != e.reactionType) {
      return false;
    }
    final generation = _generation;
    final session = _sessionGeneration?.call();
    final epoch = _credentialEpoch?.call();
    await remove(e.key);
    if (generation != _generation ||
        session != _sessionGeneration?.call() ||
        epoch != _credentialEpoch?.call() ||
        !_ownedReaction(e)) {
      return false;
    }
    if (!_reactionReceipts.isClosed) {
      _reactionReceipts.add(
        ReactionQueueReceipt(
          owner: e.reactionOwner!,
          targetType: e.targetType!,
          targetId: e.targetId!,
          epoch: epoch,
          summary: result,
        ),
      );
    }
    return true;
  }

  /// Only a definite refusal may retire an attempted desired-state intent.
  Future<void> refuseReaction(OutboxEntry e) async {
    if (_currentReaction(e) && !e.reactionNeverAttempted) await remove(e.key);
  }

  /// No resend: current exact own state may reconcile a previously attempted intent.
  Future<ReactionSummary?> reconcileReaction(OutboxEntry entry) async {
    if (!_currentReaction(entry) ||
        entry.reactionNeverAttempted ||
        _reactionInFlight.contains(entry.key) ||
        _messageCanDispatch?.call() == false) {
      return null;
    }
    final generation = _generation;
    final session = _sessionGeneration?.call();
    final epoch = _credentialEpoch?.call();
    try {
      final summary = await _reactions?.summaryExact(
        targetType: entry.targetType!,
        targetId: entry.targetId!,
      );
      if (generation != _generation ||
          session != _sessionGeneration?.call() ||
          epoch != _credentialEpoch?.call() ||
          !_currentReaction(entry) ||
          summary == null) {
        return null;
      }
      if (summary.viewerReaction == entry.reactionType) {
        if (!await completeReaction(entry, summary)) return null;
      }
      return summary;
    } catch (_) {
      return null;
    }
  }

  /// Only called before the first dispatch, when the device is offline.
  Future<OutboxEntry> enqueueMessage({
    required String conversationId,
    required String body,
    required String clientId,
    String? replyToMessageId,
  }) => _rememberMessage(
    conversationId: conversationId,
    body: body,
    clientId: clientId,
    replyToMessageId: replyToMessageId,
    neverAttempted: true,
  );

  /// Persist the immutable text before dispatch. If the app is killed or
  /// the receipt is ambiguous, this entry remains review-only, not queued.
  Future<OutboxEntry> rememberMessageForReview({
    required String conversationId,
    required String body,
    required String clientId,
    String? replyToMessageId,
    String? mediaAssetId,
  }) => _rememberMessage(
    conversationId: conversationId,
    body: body,
    clientId: clientId,
    replyToMessageId: replyToMessageId,
    mediaAssetId: mediaAssetId,
    neverAttempted: false,
  );

  Future<OutboxEntry> _rememberMessage({
    required String conversationId,
    required String body,
    required String clientId,
    String? replyToMessageId,
    String? mediaAssetId,
    required bool neverAttempted,
  }) async {
    final owner = _messageOwner?.call();
    if (owner == null) throw StateError('No current message owner');
    final existing = _entries
        .where((entry) => entry.key == clientId && _ownedMessage(entry))
        .firstOrNull;
    if (existing != null) {
      if (existing.targetId != conversationId ||
          existing.body != body ||
          existing.replyToMessageId != replyToMessageId ||
          existing.mediaAssetId != mediaAssetId) {
        throw StateError('Message key belongs to different text');
      }
      return existing;
    }
    final entry = OutboxEntry(
      key: clientId,
      kind: OutboxKind.message,
      body: body,
      audience: 'PUBLIC',
      createdAt: DateTime.now().toUtc(),
      targetType: 'CONVERSATION',
      targetId: conversationId,
      replyToMessageId: replyToMessageId,
      messageOwner: owner,
      messageNeverAttempted: neverAttempted,
      mediaAssetId: mediaAssetId,
      messageReviewVersion: 1,
    );
    // Do not mark an in-flight online bubble failed until its receipt arrives.
    _entries = [..._entries, entry];
    await _persist();
    if (neverAttempted) notifyListeners();
    return entry;
  }

  bool canConsiderManualReplay(OutboxEntry entry) =>
      _ownedMessage(entry) &&
      !entry.messageNeverAttempted &&
      entry.messageReviewVersion == 1 &&
      entry.messageReplayEligible &&
      _messageCanDispatch?.call() != false &&
      _entries.any((e) => identical(e, entry)) &&
      !_manualReplays.containsKey(entry.key);

  /// A confirmed 4xx is terminal (especially a 409). Only an actual
  /// ambiguous result of this attempt can enable a later explicit review.
  Future<void> recordMessageFailure(OutboxEntry attempt, Object error) async {
    if (!_ownedMessage(attempt) ||
        attempt.messageReviewVersion != 1 ||
        !_entries.any((e) => identical(e, attempt))) {
      return;
    }
    final eligible =
        error is ApiException &&
        (error.status == 0 ||
            error.status >= 500 ||
            (error.status >= 200 &&
                error.status < 300 &&
                error.code == 'UNCONFIRMED'));
    final replacement = attempt.withAttempt(
      replayEligible: eligible,
      increment: false,
    );
    _entries = _entries
        .map((e) => identical(e, attempt) ? replacement : e)
        .toList(growable: false);
    try {
      await _persist();
    } catch (_) {
      // No durable outcome marker means there is no replay eligibility.
      _entries = _entries
          .map(
            (e) => identical(e, replacement)
                ? attempt.withAttempt(replayEligible: false, increment: false)
                : e,
          )
          .toList(growable: false);
    }
    notifyListeners();
  }

  /// This is never called from drain, reconnect, startup or a timer.
  /// The conversation offers it only after an explicit read-only review;
  /// we independently recheck the exact live server capability immediately
  /// before dispatch and disarm the durable marker before touching the network.
  Future<Message?> manuallyReplayReviewed(OutboxEntry entry) async {
    final messages = _messages;
    if (messages == null || !canConsiderManualReplay(entry)) return null;
    final generation = _generation;
    final session = _sessionGeneration?.call();
    final credential = _credentialEpoch?.call();
    final token = Object();
    _manualReplays[entry.key] = token;
    bool current() =>
        generation == _generation &&
        session == _sessionGeneration?.call() &&
        credential == _credentialEpoch?.call() &&
        _ownedMessage(entry) &&
        _messageCanDispatch?.call() != false &&
        identical(_manualReplays[entry.key], token);
    OutboxEntry? dispatch;
    var dispatched = false;
    try {
      if (!await messages.keyedReplayAvailable() ||
          !current() ||
          !_entries.any((e) => identical(e, entry))) {
        return null;
      }
      final armed = entry.withAttempt(replayEligible: false);
      dispatch = armed;
      _entries = _entries
          .map((e) => identical(e, entry) ? armed : e)
          .toList(growable: false);
      await _persist();
      if (!current() || !_entries.any((e) => identical(e, armed))) return null;
      dispatched = true;
      final receipt = await messages.send(
        armed.targetId!,
        body: armed.body,
        clientId: armed.key,
        replyToMessageId: armed.replyToMessageId,
        mediaAssetId: armed.mediaAssetId,
      );
      if (!current()) return null;
      await reconcileMessage(receipt);
      return current() ? receipt : null;
    } catch (error) {
      if (current() && dispatch != null && dispatched) {
        await recordMessageFailure(dispatch, error);
      }
      rethrow;
    } finally {
      if (identical(_manualReplays[entry.key], token)) {
        _manualReplays.remove(entry.key);
        notifyListeners();
      }
    }
  }

  /// Accept an exact current-owner history/echo/HTTP confirmation only.
  Future<void> reconcileMessage(Message receipt) async {
    final entry = _entries
        .where(
          (e) =>
              _ownedMessage(e) &&
              receipt.confirmsAttempt(
                viewerId: e.messageOwner!,
                conversation: e.targetId!,
                key: e.key,
                text: e.body,
                replyId: e.replyToMessageId,
                assetId: e.mediaAssetId,
              ),
        )
        .firstOrNull;
    if (entry == null) return;
    _entries = _entries
        .where((e) => !identical(e, entry))
        .toList(growable: false);
    await _persist();
    notifyListeners();
  }

  /// Puts a refused entry back in the queue and tries to send it, for a "Retry" the person chose. The key
  /// is unchanged, so this is still safe against a duplicate.
  Future<void> retryFailed(String key) async {
    final entry = failed.where((candidate) => candidate.key == key).firstOrNull;
    if (entry == null ||
        entry.kind == OutboxKind.message ||
        entry.kind == OutboxKind.post ||
        entry.kind == OutboxKind.reaction ||
        entry.kind == OutboxKind.comment) {
      return;
    }
    failed.remove(entry);
    await _add(
      OutboxEntry(
        key: entry.key,
        kind: entry.kind,
        body: entry.body,
        audience: entry.audience,
        createdAt: entry.createdAt,
        replySettings: entry.replySettings,
        communityId: entry.communityId,
        communityName: entry.communityName,
        targetType: entry.targetType,
        targetId: entry.targetId,
        parentCommentId: entry.parentCommentId,
        reactionType: entry.reactionType,
        feeling: entry.feeling,
        locationName: entry.locationName,
        replyToMessageId: entry.replyToMessageId,
      ),
    );
    await drain();
  }

  /// Forgets a refused entry the person chose to discard.
  void discardFailed(String key) {
    final before = failed.length;
    failed.removeWhere((entry) => entry.key == key);
    if (failed.length != before) notifyListeners();
  }

  Future<OutboxEntry> _add(OutboxEntry entry) async {
    _entries = [..._entries, entry];
    await _persist();
    notifyListeners();
    return entry;
  }

  Future<void> remove(String key) async {
    _entries = _entries
        .where((entry) => entry.key != key)
        .toList(growable: false);
    await _persist();
    notifyListeners();
  }

  /// Attempts to send everything queued, oldest first.
  ///
  /// Stops at the first transport failure rather than working through the rest: if one send could not reach
  /// the server, neither can the next, and hammering a dead connection wastes battery. Ordering is also
  /// preserved that way, which matters because these are somebody's posts in the order they wrote them.
  Future<void> drain() async {
    if (_draining || !_entries.any(_dispatchable)) return;
    _draining = true;
    final generation = _generation;
    final session = _sessionGeneration?.call();
    bool retired() =>
        generation != _generation || session != _sessionGeneration?.call();
    notifyListeners();

    try {
      // Iterated over a snapshot: `_entries` is replaced as sends succeed.
      for (final entry in List<OutboxEntry>.from(_entries)) {
        if (retired()) return;
        // The queue may have changed since the snapshot was taken, even when
        // the account did not. Never dispatch a removed or replaced entry.
        if (!_entries.any((candidate) => identical(candidate, entry)) ||
            !_dispatchable(entry)) {
          continue;
        }
        if (entry.kind == OutboxKind.comment) {
          if (_comments == null || _messageCanDispatch?.call() == false) {
            continue;
          }
          final reviewed = entry.withAttempt();
          _commentInFlight.add(reviewed.key);
          _entries = _entries
              .map((e) => identical(e, entry) ? reviewed : e)
              .toList(growable: false);
          try {
            await _persist();
            if (retired() ||
                !_currentComment(reviewed) ||
                _messageCanDispatch?.call() == false) {
              return;
            }
            final result = await _comments.createExact(
              reviewed.targetId!,
              body: reviewed.body,
              parentCommentId: reviewed.parentCommentId,
              owner: reviewed.commentOwner!,
              idempotencyKey: reviewed.key,
            );
            if (retired() || !_currentComment(reviewed)) return;
            if (!await completeComment(reviewed, result)) return;
          } catch (error) {
            if (retired() || !_currentComment(reviewed)) return;
            await retainCommentFailure(reviewed, error);
            break;
          } finally {
            if (generation == _generation) {
              _commentInFlight.remove(reviewed.key);
            }
          }
          continue;
        }
        if (entry.kind == OutboxKind.reaction) {
          if (_reactions == null || _messageCanDispatch?.call() == false) {
            continue;
          }
          final reviewed = entry.withAttempt();
          _reactionInFlight.add(reviewed.key);
          _entries = _entries
              .map((e) => identical(e, entry) ? reviewed : e)
              .toList(growable: false);
          try {
            await _persist();
            if (retired() ||
                !_currentReaction(reviewed) ||
                _messageCanDispatch?.call() == false) {
              return;
            }
            final result = await _reactions.setReactionExact(
              targetType: reviewed.targetType!,
              targetId: reviewed.targetId!,
              reactionType: reviewed.reactionType,
            );
            if (retired() || !_currentReaction(reviewed)) return;
            if (!await completeReaction(reviewed, result)) return;
          } catch (error) {
            if (retired() || !_currentReaction(reviewed)) return;
            if (reactionDefiniteRefusal(error)) {
              await refuseReaction(reviewed);
            } else {
              // A concurrent prior attempt may still finish. Never replay.
              break;
            }
          } finally {
            if (generation == _generation) {
              _reactionInFlight.remove(reviewed.key);
            }
          }
          continue;
        }
        if (entry.kind == OutboxKind.post) {
          if (_messageCanDispatch?.call() == false) continue;
          final reviewed = entry.withAttempt();
          _postInFlight.add(reviewed.key);
          _entries = _entries
              .map((e) => identical(e, entry) ? reviewed : e)
              .toList(growable: false);
          try {
            // Durable attempt marker precedes the first HTTP request.
            await _persist();
            if (retired() ||
                !_ownedPost(reviewed) ||
                _messageCanDispatch?.call() == false) {
              return;
            }
            await _send(reviewed, retired);
            if (retired() || !_ownedPost(reviewed)) return;
            _entries = _entries
                .where((e) => !identical(e, reviewed))
                .toList(growable: false);
            await _persist();
          } catch (error) {
            if (retired() || !_ownedPost(reviewed)) return;
            final replacement = reviewed.withAttempt(
              error: error is ApiException ? error.message : null,
              increment: false,
            );
            _entries = _entries
                .map((e) => identical(e, reviewed) ? replacement : e)
                .toList(growable: false);
            try {
              await _persist();
            } catch (_) {}
            // Similar to messages, no automatic replay and no new key.
            break;
          } finally {
            if (generation == _generation) _postInFlight.remove(reviewed.key);
          }
          continue;
        }
        if (entry.kind == OutboxKind.message) {
          if (_messages == null || _messageCanDispatch?.call() == false) {
            continue;
          }
          // Commit review-only before touching the network. Even a crash
          // between this write and the response must not re-dispatch it.
          final reviewed = entry.withAttempt(replayEligible: false);
          var dispatched = false;
          _entries = _entries
              .map((e) => identical(e, entry) ? reviewed : e)
              .toList(growable: false);
          try {
            await _persist();
            if (retired() ||
                !_ownedMessage(reviewed) ||
                _messageCanDispatch?.call() == false) {
              return;
            }
            dispatched = true;
            await _send(reviewed, retired);
            if (retired()) return;
            _entries = _entries
                .where((e) => !identical(e, reviewed))
                .toList(growable: false);
            await _persist();
          } catch (error) {
            if (retired()) return;
            if (dispatched) await recordMessageFailure(reviewed, error);
            // Keep the exact text and key for read-only reconciliation.
            break;
          }
          continue;
        }
        try {
          final sent = await _send(entry, retired);
          if (retired()) return;
          if (!sent) {
            // No service wired for this kind (a unit test's partial outbox). Left queued, not dropped.
            continue;
          }
          await remove(entry.key);
        } on ApiException catch (e) {
          if (retired() || e.code == 'SESSION_SCOPE_RETIRED') return;
          if (e.isNetwork) {
            // Still offline. Leave the whole queue intact and stop; nothing is lost.
            _bump(entry, error: null);
            break;
          }
          if (e.status == 503 && e.code == 'IDEMPOTENCY_UNAVAILABLE') {
            // Either the store is down or an earlier attempt is still in flight. Both are "try again
            // shortly" rather than "this entry is bad", so it stays.
            _bump(entry, error: null);
            break;
          }
          if (entry.kind == OutboxKind.reaction) {
            // A refused reaction (the post was deleted, the author blocked the viewer) has no text to
            // recover, so it is dropped rather than parked in [failed] where it would only be noise.
            await remove(entry.key);
            continue;
          }
          // The server answered and refused on the merits. Retrying is futile, so the entry is dropped
          // from the send queue and the reason is kept for the UI to show.
          _bump(entry, error: e.message);
          await _giveUp(entry.key, e.message);
        } catch (_) {
          if (retired()) return;
          _bump(entry, error: null);
          break;
        }
      }
    } finally {
      // clear() lets the next account start its own drain immediately. The
      // retired drain must not mark the new account's operation idle.
      if (generation == _generation) {
        _draining = false;
        notifyListeners();
      }
    }
  }

  /// Sends one entry. Returns false when this outbox has no service for its kind.
  Future<bool> _send(OutboxEntry entry, bool Function() retired) async {
    switch (entry.kind) {
      case OutboxKind.post:
        await _posts.create(
          body: entry.body,
          audience: entry.audience,
          replySettings: entry.replySettings,
          communityId: entry.communityId,
          feeling: entry.feeling,
          location: entry.locationName == null
              ? null
              : PostLocation(name: entry.locationName),
          idempotencyKey: entry.key,
          exactOwner: entry.postOwner!,
        );
        return true;
      case OutboxKind.comment:
        return false; // Handled by the exact current-owner dispatch lane.
      case OutboxKind.reaction:
        return false; // Handled by the exact owner-bound lane in drain.
      case OutboxKind.message:
        final messages = _messages;
        if (messages == null) return false;
        final sent = await messages.send(
          entry.targetId!,
          body: entry.body,
          clientId: entry.key,
          replyToMessageId: entry.replyToMessageId,
        );
        if (!retired() && !_sentMessages.isClosed) _sentMessages.add(sent);
        return true;
    }
  }

  /// Entries the server refused, which will never send. Surfaced so the text is still recoverable.
  final List<OutboxEntry> failed = [];

  Future<void> _giveUp(String key, String reason) async {
    final entry = _entries
        .where((candidate) => candidate.key == key)
        .firstOrNull;
    if (entry != null) failed.add(entry.withAttempt(error: reason));
    await remove(key);
  }

  void _bump(OutboxEntry entry, {String? error}) {
    _entries = _entries
        .map(
          (candidate) => candidate.key == entry.key
              ? candidate.withAttempt(error: error)
              : candidate,
        )
        .toList(growable: false);
    _persist();
  }

  Future<void> _persist() {
    final snapshot = _entries
        .map((entry) => entry.toJson())
        .toList(growable: false);
    final write = _queueWrites.then((_) => _store.writeQueue(snapshot));
    _queueWrites = write.catchError((Object _) {});
    return write;
  }

  /// Clears everything, for sign-out.
  Future<void> clear() async {
    _generation++;
    _draining = false;
    _entries = const [];
    _manualReplays.clear();
    _postInFlight.clear();
    _reactionInFlight.clear();
    _commentInFlight.clear();
    failed.clear();
    await _persist();
    notifyListeners();
  }

  @override
  void dispose() {
    _sentMessages.close();
    _reactionReceipts.close();
    _commentReceipts.close();
    super.dispose();
  }
}

/// A read or write receipt for one current authenticated viewer and target.
class ReactionQueueReceipt {
  const ReactionQueueReceipt({
    required this.owner,
    required this.targetType,
    required this.targetId,
    required this.epoch,
    required this.summary,
  });
  final String owner;
  final String targetType;
  final String targetId;
  final int? epoch;
  final ReactionSummary summary;
}

bool reactionDefiniteRefusal(Object error) =>
    error is ApiException &&
    error.status >= 400 &&
    error.status < 500 &&
    !const [408, 409, 425, 429].contains(error.status);

class CommentQueueReceipt {
  const CommentQueueReceipt({
    required this.owner,
    required this.epoch,
    required this.comment,
  });
  final String owner;
  final int? epoch;
  final Comment comment;
}
