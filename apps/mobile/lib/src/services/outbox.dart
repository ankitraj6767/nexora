import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../core/api_exception.dart';
import '../core/local_store.dart';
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

  static OutboxKind fromWire(String? value) =>
      OutboxKind.values.firstWhere((kind) => kind.wire == value, orElse: () => OutboxKind.post);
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

  OutboxEntry withAttempt({String? error}) => OutboxEntry(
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
        attempts: attempts + 1,
        lastError: error,
        feeling: feeling,
        locationName: locationName,
        replyToMessageId: replyToMessageId,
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
      };

  static OutboxEntry? tryFromJson(Map<String, dynamic> json) {
    final key = json['key'] as String?;
    final body = json['body'] as String?;
    if (key == null || key.isEmpty || body == null) return null;
    final kind = OutboxKind.fromWire(json['kind'] as String?);
    final targetId = json['targetId'] as String?;
    // A comment or reaction with no target cannot be sent anywhere; dropping it on read is better than
    // carrying an entry that fails every drain.
    if (kind != OutboxKind.post && (targetId == null || targetId.isEmpty)) return null;
    return OutboxEntry(
      key: key,
      kind: kind,
      body: body,
      audience: json['audience'] as String? ?? 'PUBLIC',
      createdAt: DateTime.tryParse(json['createdAt'] as String? ?? '') ?? DateTime.now(),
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
    );
  }
}

/// A durable outbox for posts, comments, reactions and text messages made without a connection.
///
/// Messages are keyed by their `clientId` rather than an `Idempotency-Key`: the send endpoint deduplicates
/// on that value itself, and it is also what an open conversation matches its optimistic bubble on.
///
/// Brief §45: *nothing a user typed is lost.* A composer that shows "couldn't post" and keeps the text on
/// screen loses it the moment the app is killed, which on a phone is whenever the OS decides.
///
/// **Posts and comments retry safely because the server deduplicates them.** Each entry carries an
/// `Idempotency-Key` generated once at enqueue time; the server scopes it to `{actor, route, key}`,
/// fingerprints the body, and replays the original response rather than executing again. The interceptor
/// that does this has no route allow-list — any authenticated POST/PUT/PATCH/DELETE carrying a key gets the
/// guarantee — so a comment gets the same protection as a post.
///
/// **Reactions need no key, because they are a state rather than an event.** `PUT /reactions/…` sets the
/// viewer's reaction and `DELETE` clears it; sending either twice converges. So a newer reaction on the same
/// target *replaces* the queued one instead of queueing behind it — only the final state is worth sending.
///
/// ## What is deliberately not queued
///
/// **Anything with media.** The bytes would have to be persisted too, and an asset id from a previous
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
  })  : _store = store,
        _posts = posts,
        _comments = comments,
        _reactions = reactions,
        _messages = messages,
        _sessionGeneration = sessionGeneration;

  final LocalStore _store;
  final PostService _posts;
  final CommentService? _comments;
  final ReactionService? _reactions;
  final MessageService? _messages;
  final int Function()? _sessionGeneration;
  final _random = Random();

  /// Each queued message as the server stored it, the moment it drains — so an open conversation can swap
  /// its optimistic bubble (matched by `clientId`) for the real one without refetching the history.
  final _sentMessages = StreamController<Message>.broadcast();

  Stream<Message> get sentMessages => _sentMessages.stream;

  List<OutboxEntry> _entries = const [];
  bool _draining = false;
  int _generation = 0;
  Future<void> _queueWrites = Future.value();

  /// Everything waiting to be sent, oldest first.
  List<OutboxEntry> get entries => List.unmodifiable(_entries);

  int get pendingCount => _entries.length;

  /// Queued posts only — what the feed's "waiting to send" notice counts.
  int get pendingPostCount => _entries.where((entry) => entry.kind == OutboxKind.post).length;

  /// Comments queued against one post, so the thread can show them as pending rather than missing.
  List<OutboxEntry> pendingCommentsFor(String postId) => _entries
      .where((entry) => entry.kind == OutboxKind.comment && entry.targetId == postId)
      .toList(growable: false);

  /// The reaction queued for a target, if any. `reactionType == null` on the result means "remove".
  OutboxEntry? pendingReactionFor(String targetType, String targetId) => _entries
      .where((entry) =>
          entry.kind == OutboxKind.reaction &&
          entry.targetType == targetType &&
          entry.targetId == targetId)
      .firstOrNull;

  /// Messages waiting to send in one conversation, oldest first.
  List<OutboxEntry> pendingMessagesFor(String conversationId) => _entries
      .where((entry) => entry.kind == OutboxKind.message && entry.targetId == conversationId)
      .toList(growable: false);

  /// Messages in one conversation the server refused, kept so the text is recoverable and retryable.
  List<OutboxEntry> failedMessagesFor(String conversationId) => failed
      .where((entry) => entry.kind == OutboxKind.message && entry.targetId == conversationId)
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
    final stamp = DateTime.now().toUtc().microsecondsSinceEpoch.toRadixString(36);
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
  }) =>
      _add(OutboxEntry(
        key: _newKey('post'),
        body: body,
        audience: audience,
        createdAt: DateTime.now().toUtc(),
        replySettings: replySettings,
        communityId: communityId,
        communityName: communityName,
        feeling: feeling,
        locationName: locationName,
      ));

  /// Queues a comment on [postId].
  Future<OutboxEntry> enqueueComment({
    required String postId,
    required String body,
    String? parentCommentId,
  }) =>
      _add(OutboxEntry(
        key: _newKey('comment'),
        kind: OutboxKind.comment,
        body: body,
        audience: 'PUBLIC',
        createdAt: DateTime.now().toUtc(),
        targetType: 'POST',
        targetId: postId,
        parentCommentId: parentCommentId,
      ));

  /// Queues the viewer's reaction on a target, replacing any reaction already queued for it.
  ///
  /// [reactionType] null means "remove my reaction". Replacing rather than appending is correct because the
  /// server call is a state set: `LIKE` then `LOVE` then nothing, sent in order, ends exactly where sending
  /// only "nothing" does — and costs three requests on a connection that has only just come back.
  Future<OutboxEntry> enqueueReaction({
    required String targetType,
    required String targetId,
    String? reactionType,
  }) async {
    _entries = _entries
        .where((entry) => !(entry.kind == OutboxKind.reaction &&
            entry.targetType == targetType &&
            entry.targetId == targetId))
        .toList(growable: false);
    return _add(OutboxEntry(
      key: _newKey('reaction'),
      kind: OutboxKind.reaction,
      body: '',
      audience: 'PUBLIC',
      createdAt: DateTime.now().toUtc(),
      targetType: targetType,
      targetId: targetId,
      reactionType: reactionType,
    ));
  }

  /// Queues a text message for [conversationId].
  ///
  /// [clientId] is the one the optimistic bubble already carries, and it becomes the entry's key. It is the
  /// server's idempotency handle for sends — the same value twice produces one message — so a send that
  /// actually landed before the connection dropped is answered with that message, not a second one. A
  /// clientId already queued is not queued twice.
  Future<OutboxEntry> enqueueMessage({
    required String conversationId,
    required String body,
    required String clientId,
    String? replyToMessageId,
  }) async {
    final existing = _entries.where((entry) => entry.key == clientId).firstOrNull;
    if (existing != null) return existing;
    failed.removeWhere((entry) => entry.key == clientId);
    return _add(OutboxEntry(
      key: clientId,
      kind: OutboxKind.message,
      body: body,
      audience: 'PUBLIC',
      createdAt: DateTime.now().toUtc(),
      targetType: 'CONVERSATION',
      targetId: conversationId,
      replyToMessageId: replyToMessageId,
    ));
  }

  /// Puts a refused entry back in the queue and tries to send it, for a "Retry" the person chose. The key
  /// is unchanged, so this is still safe against a duplicate.
  Future<void> retryFailed(String key) async {
    final entry = failed.where((candidate) => candidate.key == key).firstOrNull;
    if (entry == null) return;
    failed.remove(entry);
    await _add(OutboxEntry(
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
    ));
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
    _entries = _entries.where((entry) => entry.key != key).toList(growable: false);
    await _persist();
    notifyListeners();
  }

  /// Attempts to send everything queued, oldest first.
  ///
  /// Stops at the first transport failure rather than working through the rest: if one send could not reach
  /// the server, neither can the next, and hammering a dead connection wastes battery. Ordering is also
  /// preserved that way, which matters because these are somebody's posts in the order they wrote them.
  Future<void> drain() async {
    if (_draining || _entries.isEmpty) return;
    _draining = true;
    final generation = _generation;
    final session = _sessionGeneration?.call();
    bool retired() => generation != _generation || session != _sessionGeneration?.call();
    notifyListeners();

    try {
      // Iterated over a snapshot: `_entries` is replaced as sends succeed.
      for (final entry in List<OutboxEntry>.from(_entries)) {
        if (retired()) return;
        // The queue may have changed since the snapshot was taken, even when
        // the account did not. Never dispatch a removed or replaced entry.
        if (!_entries.any((candidate) => candidate.key == entry.key)) continue;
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
          location: entry.locationName == null ? null : PostLocation(name: entry.locationName),
          idempotencyKey: entry.key,
        );
        return true;
      case OutboxKind.comment:
        final comments = _comments;
        if (comments == null) return false;
        await comments.create(
          entry.targetId!,
          body: entry.body,
          parentCommentId: entry.parentCommentId,
          idempotencyKey: entry.key,
        );
        return true;
      case OutboxKind.reaction:
        final reactions = _reactions;
        if (reactions == null) return false;
        final type = entry.reactionType;
        if (type == null) {
          await reactions.unreact(targetType: entry.targetType!, targetId: entry.targetId!);
        } else {
          await reactions.react(
              targetType: entry.targetType!, targetId: entry.targetId!, reactionType: type);
        }
        return true;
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
    final entry = _entries.where((candidate) => candidate.key == key).firstOrNull;
    if (entry != null) failed.add(entry.withAttempt(error: reason));
    await remove(key);
  }

  void _bump(OutboxEntry entry, {String? error}) {
    _entries = _entries
        .map((candidate) => candidate.key == entry.key ? candidate.withAttempt(error: error) : candidate)
        .toList(growable: false);
    _persist();
  }

  Future<void> _persist() {
    final snapshot = _entries.map((entry) => entry.toJson()).toList(growable: false);
    final write = _queueWrites.then((_) => _store.writeQueue(snapshot));
    _queueWrites = write.catchError((Object _) {});
    return write;
  }

  /// Clears everything, for sign-out.
  Future<void> clear() async {
    _generation++;
    _draining = false;
    _entries = const [];
    failed.clear();
    await _persist();
    notifyListeners();
  }

  @override
  void dispose() {
    _sentMessages.close();
    super.dispose();
  }
}
