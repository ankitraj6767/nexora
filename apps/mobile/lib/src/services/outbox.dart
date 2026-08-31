import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';

import '../core/api_exception.dart';
import '../core/local_store.dart';
import 'post_service.dart';

/// One post waiting to be sent.
@immutable
class OutboxEntry {
  const OutboxEntry({
    required this.key,
    required this.body,
    required this.audience,
    required this.createdAt,
    this.replySettings,
    this.communityId,
    this.communityName,
    this.attempts = 0,
    this.lastError,
  });

  /// The idempotency key. Generated once, when the post is queued, and **never regenerated** — that is
  /// what makes a retry safe rather than a duplicate.
  final String key;

  final String body;
  final String audience;
  final DateTime createdAt;
  final String? replySettings;
  final String? communityId;
  final String? communityName;
  final int attempts;
  final String? lastError;

  OutboxEntry withAttempt({String? error}) => OutboxEntry(
        key: key,
        body: body,
        audience: audience,
        createdAt: createdAt,
        replySettings: replySettings,
        communityId: communityId,
        communityName: communityName,
        attempts: attempts + 1,
        lastError: error,
      );

  Map<String, Object?> toJson() => {
        'key': key,
        'body': body,
        'audience': audience,
        'createdAt': createdAt.toIso8601String(),
        if (replySettings != null) 'replySettings': replySettings,
        if (communityId != null) 'communityId': communityId,
        if (communityName != null) 'communityName': communityName,
        'attempts': attempts,
        if (lastError != null) 'lastError': lastError,
      };

  static OutboxEntry? tryFromJson(Map<String, dynamic> json) {
    final key = json['key'] as String?;
    final body = json['body'] as String?;
    if (key == null || key.isEmpty || body == null) return null;
    return OutboxEntry(
      key: key,
      body: body,
      audience: json['audience'] as String? ?? 'PUBLIC',
      createdAt: DateTime.tryParse(json['createdAt'] as String? ?? '') ?? DateTime.now(),
      replySettings: json['replySettings'] as String?,
      communityId: json['communityId'] as String?,
      communityName: json['communityName'] as String?,
      attempts: (json['attempts'] as num?)?.toInt() ?? 0,
      lastError: json['lastError'] as String?,
    );
  }
}

/// A durable outbox for posts composed without a connection.
///
/// Brief §45: *nothing a user typed is lost.* A composer that shows "couldn't post" and keeps the text on
/// screen loses it the moment the app is killed, which on a phone is whenever the OS decides.
///
/// **The retry is safe because the server deduplicates it.** Each entry carries an `Idempotency-Key`
/// generated once at enqueue time; the server scopes it to `{actor, route, key}`, fingerprints the body,
/// and replays the original response rather than executing again. Without that this class could not exist
/// honestly — the case an outbox must handle is precisely the ambiguous one where the request may have
/// arrived and the response was lost, and a blind retry there creates a second post.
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
  Outbox({required LocalStore store, required PostService posts})
      : _store = store,
        _posts = posts;

  final LocalStore _store;
  final PostService _posts;
  final _random = Random();

  List<OutboxEntry> _entries = const [];
  bool _draining = false;

  /// Posts waiting to be sent, oldest first.
  List<OutboxEntry> get entries => List.unmodifiable(_entries);

  int get pendingCount => _entries.length;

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
  /// Time-ordered so the queue sorts naturally, with randomness so two posts composed in the same
  /// millisecond cannot collide — a collision would make the second post replay the first one's response
  /// and silently vanish.
  String _newKey() {
    final stamp = DateTime.now().toUtc().microsecondsSinceEpoch.toRadixString(36);
    final nonce = _random.nextInt(1 << 32).toRadixString(36);
    return 'post-$stamp-$nonce';
  }

  /// Queues a post. Returns the entry, whose [OutboxEntry.key] identifies it for the life of the queue.
  Future<OutboxEntry> enqueue({
    required String body,
    required String audience,
    String? replySettings,
    String? communityId,
    String? communityName,
  }) async {
    final entry = OutboxEntry(
      key: _newKey(),
      body: body,
      audience: audience,
      createdAt: DateTime.now().toUtc(),
      replySettings: replySettings,
      communityId: communityId,
      communityName: communityName,
    );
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
    notifyListeners();

    try {
      // Iterated over a snapshot: `_entries` is replaced as sends succeed.
      for (final entry in List<OutboxEntry>.from(_entries)) {
        try {
          await _posts.create(
            body: entry.body,
            audience: entry.audience,
            replySettings: entry.replySettings,
            communityId: entry.communityId,
            idempotencyKey: entry.key,
          );
          await remove(entry.key);
        } on ApiException catch (e) {
          if (e.isNetwork) {
            // Still offline. Leave the whole queue intact and stop; nothing is lost.
            _bump(entry, error: null);
            break;
          }
          if (e.status == 503 && e.code == 'IDEMPOTENCY_UNAVAILABLE') {
            // Either the store is down or an earlier attempt is still in flight. Both are "try again
            // shortly" rather than "this post is bad", so the entry stays.
            _bump(entry, error: null);
            break;
          }
          // The server answered and refused on the merits. Retrying is futile, so the entry is dropped
          // from the send queue and the reason is kept for the UI to show.
          _bump(entry, error: e.message);
          await _giveUp(entry.key, e.message);
        } catch (_) {
          _bump(entry, error: null);
          break;
        }
      }
    } finally {
      _draining = false;
      notifyListeners();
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

  Future<void> _persist() =>
      _store.writeQueue(_entries.map((entry) => entry.toJson()).toList(growable: false));

  /// Clears everything, for sign-out.
  Future<void> clear() async {
    _entries = const [];
    failed.clear();
    await _store.writeQueue(const []);
    notifyListeners();
  }
}
