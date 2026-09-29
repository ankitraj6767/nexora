import '../core/api_client.dart';
import '../core/local_store.dart';
import '../models/conversation.dart';
import '../models/cursor_page.dart';
import '../models/message.dart';
import '../models/presence.dart';

/// Conversations, messages and the message-request queue.
///
/// HTTP is the source of truth here even though a socket exists. The realtime gateway is **one delivery
/// path that reuses this module**, not a parallel implementation — a message sent over HTTP arrives as a
/// frame, and a message sent as a frame is readable over HTTP. So history, membership and receipts are
/// always read here, and the socket only pushes what changed.
class MessageService {
  MessageService(this._api, [this._store]);

  final NexoraApiClient _api;

  /// Where the inbox's first page is kept for offline display. Optional so a unit test can build the
  /// service with only an API client.
  final LocalStore? _store;

  // ----------------------------------------------------------- conversations

  /// The inbox. A bare array, so pagination is by passing the oldest row's timestamp as `before`.
  ///
  /// The first page is also written to [LocalStore] as it arrived, so [cachedInbox] can show it offline.
  Future<List<Conversation>> inbox({DateTime? before, int limit = 30}) async {
    final json = await _api.get('/api/v1/conversations', query: {
      'limit': limit,
      if (before != null) 'before': before.toUtc().toIso8601String(),
    });
    final rows = _array(json).toList(growable: false);
    if (before == null) _store?.writeCachedInbox(rows).ignore();
    return rows.map(Conversation.fromJson).toList(growable: false);
  }

  /// The last inbox page fetched online, or null when there is none. A row that no longer parses is
  /// skipped rather than failing the whole list.
  Future<List<Conversation>?> cachedInbox() async {
    final raw = await _store?.readCachedInbox();
    if (raw == null) return null;
    final result = <Conversation>[];
    for (final row in raw.whereType<Map<String, dynamic>>()) {
      try {
        result.add(Conversation.fromJson(row));
      } catch (_) {
        // Yesterday's shape meeting today's parser; the rest of the list is still worth showing.
      }
    }
    return result;
  }

  Future<Conversation> byId(String conversationId) async {
    final json = await _api.get('/api/v1/conversations/${Uri.encodeComponent(conversationId)}');
    return Conversation.fromJson(json as Map<String, dynamic>);
  }

  /// Opens (or finds) the direct conversation with one account.
  ///
  /// Idempotent from either side, and that is not a nicety: the defect it guards against splits one
  /// history into two threads and presents as a UI glitch that loses messages.
  Future<Conversation> openDirect(String userId) async {
    final json = await _api.post('/api/v1/conversations/direct', body: {'userId': userId});
    return Conversation.fromJson(json as Map<String, dynamic>);
  }

  Future<Conversation> createGroup({required String title, required List<String> userIds}) async {
    final json = await _api
        .post('/api/v1/conversations/group', body: {'title': title, 'userIds': userIds});
    return Conversation.fromJson(json as Map<String, dynamic>);
  }

  Future<Conversation> rename(String conversationId, String title) async {
    final json = await _api.patch('/api/v1/conversations/${Uri.encodeComponent(conversationId)}',
        body: {'title': title});
    return Conversation.fromJson(json as Map<String, dynamic>);
  }

  Future<int> unreadCount() async {
    try {
      final json = await _api.get('/api/v1/conversations/unread-count');
      if (json is Map<String, dynamic>) {
        return (json['conversations'] as num?)?.toInt() ?? (json['count'] as num?)?.toInt() ?? 0;
      }
    } catch (_) {
      // Non-fatal: a badge should not fail a screen.
    }
    return 0;
  }

  // ----------------------------------------------------------------- search

  /// Searches the text of the caller's own messages, newest first (`GET /messages/search`).
  ///
  /// The server decides what is findable: conversations the caller is in, messages from after they joined,
  /// nothing unsent, hidden, in a block, or in an unaccepted request. The cursor is bound to the caller and the
  /// query, so it is passed back untouched and never reused for a different query.
  Future<CursorPage<Message>> search(String query,
      {String? conversationId, String? cursor, int limit = 20}) async {
    final json = await _api.get('/api/v1/messages/search', query: {
      'q': query,
      'limit': limit,
      'conversationId': ?conversationId,
      'cursor': ?cursor,
    });
    return CursorPage.fromJson(json as Map<String, dynamic>, Message.fromJson);
  }

  // --------------------------------------------------------------- messages

  /// History, newest last.
  ///
  /// Bounded below by the caller's own `joined_at`, so re-adding a removed group member grants them
  /// nothing retrospective. A client must therefore not treat a short first page as "this is the whole
  /// conversation" — it is the whole conversation *they are entitled to*.
  Future<List<Message>> history(String conversationId, {DateTime? before, int limit = 40}) async {
    final json = await _api.get(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages',
      query: {'limit': limit, if (before != null) 'before': before.toUtc().toIso8601String()},
    );
    return _array(json).map(Message.fromJson).toList();
  }

  /// Sends over HTTP. The socket is preferred when connected; this is the fallback and the path used
  /// for anything with an attachment, since the frame grammar carries no media field.
  ///
  /// [clientId] is the caller's idempotency handle. The same value sent twice produces one message, so a
  /// retry after a timeout cannot double-post.
  ///
  /// The answer's `delivered` flag is deliberately ignored: a first message to a stranger is stored into
  /// a silent request queue rather than delivered, and the sender must not be able to tell the
  /// difference. Surfacing it would turn a safety property into a probe.
  Future<Message> send(
    String conversationId, {
    required String body,
    required String clientId,
    String? replyToMessageId,
    String? mediaAssetId,
  }) async {
    final json = await _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages',
      body: {
        'body': body,
        'clientId': clientId,
        'replyToMessageId': ?replyToMessageId,
        'mediaAssetId': ?mediaAssetId,
      },
    );
    final map = json as Map<String, dynamic>;
    final message = map['message'];
    return Message.fromJson(
        message is Map<String, dynamic> ? message : map);
  }

  /// Unsends for everyone. The server clears the stored body rather than flagging it, so there is no
  /// copy left for a client to render.
  Future<void> unsend(String conversationId, String messageId) => _api.delete(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}');

  /// Hides one message for the caller only. The other participant still sees their own copy, which is
  /// exactly the difference between this and [unsend] and must be stated in the UI.
  Future<void> deleteForMe(String conversationId, String messageId) => _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}/hide');

  Future<Message> edit(String conversationId, String messageId, {required String body}) async {
    final json = await _api.patch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}',
      body: {'body': body},
    );
    return Message.fromJson(json as Map<String, dynamic>);
  }

  Future<void> markDelivered(String conversationId, String messageId) => _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}/delivered');

  /// Marks read through a message.
  ///
  /// Reciprocal by design: with read receipts off, the caller's own unread badge still clears but
  /// nothing is announced to anybody else. So a client must not render "seen" from its own call — only
  /// from a receipt it actually received.
  ///
  /// `MarkReadRequest` requires `throughMessageId`, so nothing is sent without one.
  Future<void> markRead(String conversationId, {String? throughMessageId}) async {
    if (throughMessageId == null) return;
    await _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/read',
      body: {'throughMessageId': throughMessageId},
    );
  }

  /// Forwards one message into up to five conversations the caller is in.
  ///
  /// Each target is an ordinary send — membership, blocks, message requests and the rate limit all apply
  /// per target — and the answer reports every target separately, so one refusal does not fail the rest.
  Future<List<ForwardOutcome>> forward(
    String conversationId,
    String messageId, {
    required List<String> targetConversationIds,
  }) async {
    final json = await _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}/forward',
      body: {'conversationIds': targetConversationIds},
    );
    final items = json is Map<String, dynamic> ? json['items'] as List<dynamic>? ?? const [] : const [];
    return items.whereType<Map<String, dynamic>>().map(ForwardOutcome.fromJson).toList(growable: false);
  }

  // -------------------------------------------------------------- membership

  Future<void> addMembers(String conversationId, List<String> userIds) => _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members',
      body: {'userIds': userIds});

  /// Removes a member. An admin cannot remove another admin, which the server enforces and the UI
  /// reflects by hiding the control rather than letting it fail.
  Future<void> removeMember(String conversationId, String memberId) => _api.delete(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members/${Uri.encodeComponent(memberId)}');

  Future<void> promote(String conversationId, String memberId) => _api.post(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members/${Uri.encodeComponent(memberId)}/promote');

  Future<void> leave(String conversationId) =>
      _api.post('/api/v1/conversations/${Uri.encodeComponent(conversationId)}/leave');

  Future<void> setMuted(String conversationId, {required bool muted, DateTime? until}) => _api.patch(
        '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/mute',
        body: {
          'muted': muted,
          if (until != null) 'until': until.toUtc().toIso8601String(),
        },
      );

  Future<void> setNotificationLevel(String conversationId, String level) => _api.patch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/notification-level',
      body: {'level': level});

  // ------------------------------------------------------------------ typing

  /// Announces typing. Also the REST fallback for the `TYPING` frame.
  ///
  /// Whether anything is actually published depends on the caller's own typing-indicator setting, and
  /// the server decides. A client that draws its own indicator locally would defeat that setting.
  Future<void> startTyping(String conversationId) =>
      _api.post('/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing');

  Future<void> stopTyping(String conversationId) =>
      _api.delete('/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing');

  Future<List<String>> whoIsTyping(String conversationId) async {
    final json = await _api.get('/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing');
    if (json is List) return json.whereType<String>().toList(growable: false);
    if (json is Map<String, dynamic>) {
      return (json['userIds'] as List<dynamic>? ?? const [])
          .whereType<String>()
          .toList(growable: false);
    }
    return const [];
  }

  // -------------------------------------------------------- message requests

  /// The silent queue of first messages from strangers.
  ///
  /// Produces **no notification** by design, so this list is the only place they surface — which is why
  /// the inbox must link to it visibly rather than hiding it behind a filter.
  Future<List<MessageRequest>> requests({int limit = 30}) async {
    final json = await _api.get('/api/v1/message-requests', query: {'limit': limit});
    return _array(json).map(MessageRequest.fromJson).toList(growable: false);
  }

  Future<int> requestCount() async {
    try {
      final json = await _api.get('/api/v1/message-requests/count');
      if (json is Map<String, dynamic>) return (json['count'] as num?)?.toInt() ?? 0;
    } catch (_) {
      // Non-fatal.
    }
    return 0;
  }

  /// Accepting releases the held backlog with one notification.
  Future<void> acceptRequest(String requestId) =>
      _api.post('/api/v1/message-requests/${Uri.encodeComponent(requestId)}/accept');

  /// Declining is silent **and permanent**. The sender cannot distinguish it from unread, which is the
  /// safety property — so the UI must confirm, because there is no undo.
  Future<void> declineRequest(String requestId) =>
      _api.post('/api/v1/message-requests/${Uri.encodeComponent(requestId)}/decline');

  // ---------------------------------------------------------------- presence

  Future<void> heartbeat() async {
    try {
      await _api.post('/api/v1/presence/heartbeat');
    } catch (_) {
      // Presence is ephemeral by design; a missed beat self-heals on the next one.
    }
  }

  Future<void> goOffline() async {
    try {
      await _api.delete('/api/v1/presence');
    } catch (_) {
      // The TTL expires it anyway.
    }
  }

  /// Presence for a set of accounts, subject to each one's own visibility setting.
  Future<Map<String, bool>> presenceOf(List<String> userIds) async =>
      (await presence(userIds)).map((id, value) => MapEntry(id, value.online));

  /// Presence with last-seen and visibility (`POST /presence/query`), at most 200 ids per call as the
  /// server bounds it. Every requested id is answered; one that hides presence maps to [Presence.hidden].
  Future<Map<String, Presence>> presence(List<String> userIds) async {
    final unique = userIds.where((id) => id.isNotEmpty).toSet().take(200).toList(growable: false);
    if (unique.isEmpty) return const {};
    try {
      final json = await _api.post('/api/v1/presence/query', body: {'userIds': unique});
      if (json is Map<String, dynamic>) {
        final result = <String, Presence>{};
        json.forEach((key, value) {
          if (value is Map<String, dynamic>) {
            result[key] = Presence.fromJson(value);
          } else if (value is bool) {
            result[key] = Presence(online: value, visible: true);
          }
        });
        return result;
      }
    } catch (_) {
      // An absent presence dot is better than a wrong one.
    }
    return const {};
  }

  static Iterable<Map<String, dynamic>> _array(Object? json) {
    final items = json is List
        ? json
        : (json is Map<String, dynamic> ? (json['items'] as List<dynamic>? ?? const []) : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}
