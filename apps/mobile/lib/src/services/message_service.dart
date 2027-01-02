import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../core/local_store.dart';
import '../models/conversation.dart';
import '../models/document_original.dart';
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
  MessageService(this._api, [this._store, this._viewerId, this._canSend]);

  final NexoraApiClient _api;
  final String? Function()? _viewerId;
  final bool Function()? _canSend;
  int _inboxSequence = 0;

  /// Where the inbox's first page is kept for offline display. Optional so a unit test can build the
  /// service with only an API client.
  final LocalStore? _store;

  // ----------------------------------------------------------- conversations

  /// The inbox. A bare array, so pagination is by passing the oldest row's timestamp as `before`.
  ///
  /// The first page's visible rows are cached for the current viewer, so [cachedInbox] can show them offline.
  /// The original unfiltered rows are returned for cursor paging.
  Future<List<Conversation>> inbox({DateTime? before, int limit = 30}) async {
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final store = _store;
    final generation = store?.privatePageGeneration;
    final sequence = before == null ? ++_inboxSequence : _inboxSequence;
    final json = await _api.get(
      '/api/v1/conversations',
      query: {
        'limit': limit,
        if (before != null) 'before': before.toUtc().toIso8601String(),
      },
    );
    final rows = _array(json).toList(growable: false);
    final conversations = rows
        .map(Conversation.fromJson)
        .toList(growable: false);
    if (before == null &&
        store != null &&
        generation != null &&
        viewer != null &&
        viewer == _viewerId?.call() &&
        session == _api.sessionGeneration &&
        sequence == _inboxSequence &&
        generation == store.privatePageGeneration) {
      // Pagination uses the original server page, but pending incoming
      // requests are not part of the durable ordinary inbox.
      store
          .writeCachedInbox(
            [
              for (var i = 0; i < rows.length; i++)
                if (!conversations[i].isIncomingRequest) rows[i],
            ],
            viewerId: viewer,
            generation: generation,
          )
          .ignore();
    }
    return conversations;
  }

  /// Newest-first, caller-bound signed inbox. Cache only a valid first page
  /// and never persist held incoming request rows in ordinary inbox history.
  Future<CursorPage<Conversation>> inboxPage({
    String? cursor,
    int limit = 30,
  }) async {
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final store = _store;
    final generation = store?.privatePageGeneration;
    final sequence = cursor == null ? ++_inboxSequence : _inboxSequence;
    final json = await _api.get(
      '/api/v1/conversations/page',
      query: {'limit': limit, 'cursor': ?cursor},
    );
    if (json is! Map<String, dynamic> ||
        json['items'] is! List ||
        !json.containsKey('nextCursor')) {
      throw const FormatException('Invalid inbox page.');
    }
    final next = json['nextCursor'];
    if (next != null &&
        (next is! String || next.isEmpty || next.length > 8192)) {
      throw const FormatException('Invalid inbox cursor.');
    }
    final rows = <Map<String, dynamic>>[];
    final conversations = <Conversation>[];
    final ids = <String>{};
    for (final row in json['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty ||
          !ids.add(row['id'] as String)) {
        throw const FormatException('Invalid inbox item.');
      }
      rows.add(row);
      conversations.add(Conversation.fromJson(row));
    }
    if (cursor == null &&
        store != null &&
        generation != null &&
        viewer != null &&
        viewer == _viewerId?.call() &&
        session == _api.sessionGeneration &&
        sequence == _inboxSequence &&
        generation == store.privatePageGeneration) {
      store
          .writeCachedInbox(
            [
              for (var i = 0; i < rows.length; i++)
                if (!conversations[i].isIncomingRequest) rows[i],
            ],
            viewerId: viewer,
            generation: generation,
          )
          .ignore();
    }
    return CursorPage(items: conversations, nextCursor: next as String?);
  }

  /// A fresh bounded picker read for an explicit link share. It never writes
  /// the inbox cache or replaces the ordinary pagination sequence.
  Future<List<Conversation>> recentShareTargetsExact() async {
    var whole = false;
    final json = await _api.readExactSession(
      '/api/v1/conversations/page?limit=20',
      fresh: true,
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole ||
        json is! Map<String, dynamic> ||
        json['items'] is! List ||
        (json['items'] as List).length > 20 ||
        !json.containsKey('nextCursor') ||
        !json.containsKey('totalCount') ||
        json['totalCount'] != null) {
      throw _conversationUnconfirmed();
    }
    final next = json['nextCursor'];
    if (next != null && (next is! String || next.trim().isEmpty)) {
      throw _conversationUnconfirmed();
    }
    final ids = <String>{};
    final rows = <Conversation>[];
    for (final raw in json['items'] as List) {
      final row = _conversationReceipt(raw);
      if (!ids.add(row.id)) throw _conversationUnconfirmed();
      if (raw is! Map<String, dynamic> || raw['readOnly'] is! bool) {
        throw _conversationUnconfirmed();
      }
      final request = raw['request'];
      if (request != null &&
          (request is! Map<String, dynamic> ||
              request['incoming'] is! bool ||
              !const ['PENDING', 'ACCEPTED'].contains(request['state']))) {
        throw _conversationUnconfirmed();
      }
      rows.add(row);
    }
    return List.unmodifiable(rows);
  }

  /// A fresh signed search, never the cached ordinary inbox and never a
  /// local search over message bodies. The server's existing projection
  /// decides which title/participant match is readable by this caller.
  Future<CursorPage<Conversation>> searchInboxExact(
    String viewer,
    String query, {
    String? cursor,
    int limit = 20,
  }) async {
    final q = query.trim(),
        epoch = _api.credentialEpoch,
        session = _api.sessionGeneration;
    bool current() =>
        _api.hasSession &&
        _viewerId?.call() == viewer &&
        _api.credentialEpoch == epoch &&
        _api.sessionGeneration == session;
    if (viewer.isEmpty ||
        !current() ||
        q.isEmpty ||
        q.runes.length > 200 ||
        limit < 1 ||
        limit > 50 ||
        (cursor != null && (cursor.trim().isEmpty || cursor.length > 8192))) {
      throw const FormatException('Invalid current conversation search');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/conversations/search?q=${Uri.encodeQueryComponent(q)}&limit=$limit${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}',
      fresh: true,
      onHeaders: (h) => whole = _wholeConversationJson(h),
    );
    if (!current() ||
        !whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        !raw.containsKey('nextCursor') ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null) {
      throw const FormatException('Unconfirmed conversation search');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String ||
            next.trim().isEmpty ||
            next.length > 8192 ||
            next == cursor)) {
      throw const FormatException('Invalid conversation search continuation');
    }
    final rows = <Conversation>[], ids = <String>{};
    for (final item in raw['items'] as List) {
      if (item is! Map<String, dynamic> ||
          item['id'] is! String ||
          !_conversationUuid.hasMatch(item['id'] as String) ||
          !ids.add(item['id'] as String) ||
          !const {'DIRECT', 'GROUP'}.contains(item['type']) ||
          (item['type'] == 'DIRECT' && item['title'] != null) ||
          (item['type'] == 'GROUP' &&
              (item['title'] is! String ||
                  (item['title'] as String).trim().isEmpty)) ||
          item['participants'] is! List ||
          item['unreadCount'] is! int ||
          (item['unreadCount'] as int) < 0 ||
          const [
            'unreadCapped',
            'muted',
            'readOnly',
          ].any((key) => item[key] is! bool) ||
          !const {'ADMIN', 'MEMBER'}.contains(item['ownRole']) ||
          !const {
            'ALL',
            'MENTIONS',
            'NONE',
          }.contains(item['notificationLevel']) ||
          !_searchInstant(item['createdAt']) ||
          (item['lastMessageAt'] != null &&
              !_searchInstant(item['lastMessageAt'])) ||
          (item['mutedUntil'] != null && !_searchInstant(item['mutedUntil']))) {
        throw const FormatException('Unconfirmed conversation search row');
      }
      final request = item['request'];
      // Only an already accepted recipient-side request may be projected;
      // outgoing metadata is deliberately absent and held requests never search.
      if (request != null &&
          (request is! Map<String, dynamic> ||
              request['incoming'] != true ||
              request['state'] != 'ACCEPTED' ||
              request['requestId'] is! String ||
              !_conversationUuid.hasMatch(request['requestId'] as String))) {
        throw const FormatException(
          'Unconfirmed conversation request visibility',
        );
      }
      final participants = <String>{};
      for (final participant in item['participants'] as List) {
        if (participant is! Map<String, dynamic> ||
            participant['userId'] is! String ||
            !_conversationUuid.hasMatch(participant['userId'] as String) ||
            !participants.add(participant['userId'] as String) ||
            participant['admin'] is! bool ||
            participant['left'] != false ||
            !_searchInstant(participant['joinedAt']) ||
            (participant['handle'] != null &&
                participant['handle'] is! String) ||
            (participant['displayName'] != null &&
                participant['displayName'] is! String)) {
          throw const FormatException(
            'Unconfirmed conversation search participant',
          );
        }
      }
      if (!participants.contains(viewer)) {
        throw const FormatException(
          'Unconfirmed current conversation membership',
        );
      }
      final preview = item['lastMessage'];
      if (preview != null &&
          (preview is! Map<String, dynamic> ||
              preview['id'] is! String ||
              !_conversationUuid.hasMatch(preview['id'] as String) ||
              preview['conversationId'] != item['id'] ||
              preview['deletedForEveryone'] is! bool ||
              preview['fromBlockedAccount'] is! bool ||
              (preview['senderId'] != null &&
                  (preview['senderId'] is! String ||
                      !_conversationUuid.hasMatch(
                        preview['senderId'] as String,
                      ))) ||
              (preview['body'] != null && preview['body'] is! String) ||
              !_searchInstant(preview['sentAt']))) {
        throw const FormatException('Unconfirmed conversation preview');
      }
      final row = Conversation.fromJson(item);
      if (row.isIncomingRequest) {
        throw const FormatException('Unconfirmed conversation visibility');
      }
      rows.add(row);
    }
    return CursorPage(
      items: List.unmodifiable(rows),
      nextCursor: next as String?,
    );
  }

  static bool _searchInstant(Object? raw) {
    if (raw is! String ||
        !RegExp(
          r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
        ).hasMatch(raw)) {
      return false;
    }
    final time = DateTime.tryParse(raw);
    return time != null &&
        time.isUtc &&
        time.toIso8601String().substring(0, 19) == raw.substring(0, 19);
  }

  /// The last inbox page fetched online, or null when there is none. A row that no longer parses is
  /// skipped rather than failing the whole list.
  Future<List<Conversation>?> cachedInbox() async {
    final store = _store;
    final viewer = _viewerId?.call();
    final session = _api.sessionGeneration;
    final generation = store?.privatePageGeneration;
    if (store == null || viewer == null) return null;
    final raw = await store.readCachedInbox(viewerId: viewer);
    if (raw == null ||
        viewer != _viewerId?.call() ||
        session != _api.sessionGeneration ||
        generation != store.privatePageGeneration) {
      return null;
    }
    final result = <Conversation>[];
    for (final row in raw.whereType<Map<String, dynamic>>()) {
      try {
        final conversation = Conversation.fromJson(row);
        if (!conversation.isIncomingRequest) result.add(conversation);
      } catch (_) {
        // Yesterday's shape meeting today's parser; the rest of the list is still worth showing.
      }
    }
    return result;
  }

  Future<Conversation> byId(String conversationId) async {
    final json = await _api.get(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}',
    );
    return Conversation.fromJson(json as Map<String, dynamic>);
  }

  /// Member management depends on the current viewer's ordinary exact
  /// conversation receipt, not a partial body or a refreshed old credential.
  Future<Conversation> ownedDetails(
    String conversationId, {
    bool fresh = false,
  }) async {
    var whole = false;
    final json = await _api.readExactSession(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}',
      fresh: fresh,
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole || json is! Map<String, dynamic>) {
      throw _conversationUnconfirmed();
    }
    final request = json['request'];
    if (request != null &&
        (request is! Map<String, dynamic> ||
            !const ['PENDING', 'ACCEPTED'].contains(request['state']) ||
            request['incoming'] is! bool)) {
      throw _conversationUnconfirmed();
    }
    return _conversationReceipt(json, id: conversationId);
  }

  /// Opens (or finds) the direct conversation with one account.
  ///
  /// Idempotent from either side, and that is not a nicety: the defect it guards against splits one
  /// history into two threads and presents as a UI glitch that loses messages.
  Future<Conversation> openDirect(String userId) async {
    final json = await _conversationPost(
      '/api/v1/conversations/direct',
      200,
      body: {'userId': userId},
    );
    final conversation = _conversationReceipt(json, type: 'DIRECT');
    final viewer = _viewerId?.call();
    final active = conversation.participants.where((p) => !p.left).toList();
    final hasTarget = active.any((p) => p.userId == userId);
    // An existing direct conversation can have only the caller active
    // after the counterpart left; the server's direct-open response is
    // still authoritative. Never accept a different active counterpart.
    final callerOnly =
        viewer != null && active.length == 1 && active.single.userId == viewer;
    if (!hasTarget && !callerOnly) throw _conversationUnconfirmed();
    return conversation;
  }

  Future<GroupMembershipReceipt> createGroup({
    required String title,
    required List<String> userIds,
  }) async {
    final json = await _conversationPost(
      '/api/v1/conversations/group',
      201,
      body: {'title': title, 'memberIds': userIds},
    );
    return _groupReceipt(json, requested: userIds.length);
  }

  Future<Conversation> rename(String conversationId, String title) async {
    final json = await _conversationPatch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}',
      {'title': title},
    );
    final conversation = _conversationReceipt(
      json,
      id: conversationId,
      type: 'GROUP',
    );
    if (conversation.title != title) throw _conversationUnconfirmed();
    return conversation;
  }

  Future<Object?> _conversationPost(
    String path,
    int status, {
    Object? body,
  }) async {
    var whole = false;
    final json = await _api.postExactSession(
      path,
      expectedStatus: status,
      body: body,
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole) throw _conversationUnconfirmed();
    return json;
  }

  Future<Object?> _conversationPatch(String path, Object body) async {
    var whole = false;
    final json = await _api.patchExactSession(
      path,
      body: body,
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole) throw _conversationUnconfirmed();
    return json;
  }

  static bool _wholeConversationJson(Map<String, String> headers) {
    final type = headers['content-type'];
    return type != null &&
        !type.contains(',') &&
        type.split(';').first.trim().toLowerCase() == 'application/json' &&
        !headers.containsKey('content-range') &&
        !headers.containsKey('x-next-cursor');
  }

  static final _conversationUuid = RegExp(
    r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$',
  );

  static Conversation _conversationReceipt(
    Object? json, {
    String? id,
    String? type,
  }) {
    if (json is! Map<String, dynamic> ||
        json['id'] is! String ||
        !_conversationUuid.hasMatch(json['id'] as String) ||
        (id != null && json['id'] != id) ||
        !const ['DIRECT', 'GROUP'].contains(json['type']) ||
        (type != null && json['type'] != type) ||
        json['participants'] is! List) {
      throw _conversationUnconfirmed();
    }
    return Conversation.fromJson(json);
  }

  static GroupMembershipReceipt _groupReceipt(
    Object? json, {
    required int requested,
    String? id,
  }) {
    if (json is! Map<String, dynamic> ||
        json['omittedMembers'] is! int ||
        (json['omittedMembers'] as int) < 0 ||
        (json['omittedMembers'] as int) > requested) {
      throw _conversationUnconfirmed();
    }
    final conversation = _conversationReceipt(
      json['conversation'],
      id: id,
      type: 'GROUP',
    );
    if (!conversation.isOwnAdmin || conversation.isIncomingRequest) {
      throw _conversationUnconfirmed();
    }
    return GroupMembershipReceipt(
      conversation: conversation,
      omittedMembers: json['omittedMembers'] as int,
    );
  }

  static ApiException _conversationUnconfirmed() => ApiException(
    status: 409,
    code: 'CONVERSATION_OUTCOME_UNCONFIRMED',
    message:
        'The conversation change could not be confirmed. Refresh before retrying.',
  );

  /// Null means the caller's exact unread conversation count is unavailable.
  /// A transport or dependency error cannot represent a confirmed zero.
  Future<int?> unreadCount() async {
    final viewer = _viewerId?.call();
    if (_viewerId != null && viewer == null) return null;
    final session = _api.sessionGeneration;
    try {
      var whole = false;
      final json = await _api.readExactSession(
        '/api/v1/conversations/unread-count',
        onHeaders: (headers) => whole = _wholeConversationJson(headers),
      );
      if (!whole ||
          json is! Map<String, dynamic> ||
          session != _api.sessionGeneration ||
          viewer != _viewerId?.call()) {
        return null;
      }
      final count = json['conversations'];
      return count is int && count >= 0 && count <= 9007199254740991
          ? count
          : null;
    } catch (_) {
      return null;
    }
  }

  // ----------------------------------------------------------------- search

  /// Searches the text of the caller's own messages, newest first (`GET /messages/search`).
  ///
  /// The server decides what is findable: conversations the caller is in, messages from after they joined,
  /// nothing unsent, hidden, in a block, or in an unaccepted request. The cursor is bound to the caller and the
  /// query, so it is passed back untouched and never reused for a different query.
  Future<CursorPage<Message>> search(
    String query, {
    String? conversationId,
    String? cursor,
    int limit = 20,
  }) async {
    final json = await _api.get(
      '/api/v1/messages/search',
      query: {
        'q': query,
        'limit': limit,
        'conversationId': ?conversationId,
        'cursor': ?cursor,
      },
    );
    return CursorPage.fromJson(json as Map<String, dynamic>, Message.fromJson);
  }

  // --------------------------------------------------------------- messages

  /// History, newest last.
  ///
  /// Bounded below by the caller's own `joined_at`, so re-adding a removed group member grants them
  /// nothing retrospective. A client must therefore not treat a short first page as "this is the whole
  /// conversation" — it is the whole conversation *they are entitled to*.
  Future<List<Message>> history(
    String conversationId, {
    DateTime? before,
    int limit = 40,
  }) async {
    final json = await _api.get(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages',
      query: {
        'limit': limit,
        if (before != null) 'before': before.toUtc().toIso8601String(),
      },
    );
    return _array(json).map(Message.fromJson).toList();
  }

  /// Signed, newest-first history. An empty page with a cursor still has more.
  Future<CursorPage<Message>> historyPage(
    String conversationId, {
    String? cursor,
    int limit = 30,
  }) async {
    final json = await _api.get(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/page',
      query: {'limit': limit, 'cursor': ?cursor},
    );
    if (json is! Map<String, dynamic> ||
        json['items'] is! List ||
        !json.containsKey('nextCursor')) {
      throw const FormatException('Invalid message history page.');
    }
    final next = json['nextCursor'];
    if (next != null &&
        (next is! String || next.isEmpty || next.length > 8192)) {
      throw const FormatException('Invalid message history cursor.');
    }
    final rows = <Message>[];
    final ids = <String>{};
    for (final row in json['items'] as List) {
      if (row is! Map<String, dynamic> ||
          row['conversationId'] != conversationId ||
          row['id'] is! String ||
          (row['id'] as String).isEmpty ||
          !ids.add(row['id'] as String)) {
        throw const FormatException('Invalid message history item.');
      }
      rows.add(Message.fromJson(row));
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  /// The server's attachment-bearing history window, not a global asset catalogue.
  Future<CursorPage<Message>> mediaPage(
    String conversationId, {
    String? cursor,
    int limit = 30,
  }) async {
    final owner = _viewerId?.call(),
        epoch = _api.credentialEpoch,
        session = _api.sessionGeneration;
    bool current() =>
        owner != null &&
        owner == _viewerId?.call() &&
        _api.hasSession &&
        epoch == _api.credentialEpoch &&
        session == _api.sessionGeneration;
    if (!current() ||
        !documentUuid.hasMatch(conversationId) ||
        limit < 1 ||
        limit > 30 ||
        (cursor != null && (cursor.trim().isEmpty || cursor.length > 8192))) {
      throw const FormatException('Invalid shared media request');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/media/page?limit=$limit${cursor == null ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}',
      fresh: true,
      onHeaders: (h) => whole = _wholeConversationJson(h),
    );
    if (!current() ||
        !whole ||
        raw is! Map<String, dynamic> ||
        raw['items'] is! List ||
        (raw['items'] as List).length > limit ||
        raw['empty'] != (raw['items'] as List).isEmpty ||
        !raw.containsKey('totalCount') ||
        raw['totalCount'] != null ||
        !raw.containsKey('nextCursor')) {
      throw const FormatException('Unconfirmed shared media page');
    }
    final next = raw['nextCursor'];
    if (next != null &&
        (next is! String ||
            next.trim().isEmpty ||
            next.length > 8192 ||
            next == cursor)) {
      throw const FormatException('Invalid shared media continuation');
    }
    final rows = <Message>[], ids = <String>{};
    for (final item in raw['items'] as List) {
      if (item is! Map<String, dynamic> ||
          item['conversationId'] != conversationId ||
          item['id'] is! String ||
          !documentUuid.hasMatch(item['id'] as String) ||
          !ids.add(item['id'] as String) ||
          item['deletedForEveryone'] != false ||
          item['fromBlockedAccount'] is! bool ||
          item['pendingReview'] is! bool ||
          item['kind'] is! String ||
          item['kind'] == 'SYSTEM' ||
          item['attachments'] is! List ||
          (item['attachments'] as List).isEmpty) {
        throw const FormatException('Unconfirmed shared media row');
      }
      final attachmentIds = <String>{};
      for (final asset in item['attachments'] as List) {
        if (asset is! Map<String, dynamic> ||
            asset['id'] is! String ||
            !documentUuid.hasMatch(asset['id'] as String) ||
            !attachmentIds.add(asset['id'] as String) ||
            !const {
              'IMAGE',
              'VIDEO',
              'GIF',
              'AUDIO',
              'DOCUMENT',
            }.contains(asset['kind']) ||
            !const {
              'PENDING',
              'UPLOADED',
              'PROCESSING',
              'READY',
              'FAILED',
              'REJECTED',
            }.contains(asset['status']) ||
            asset['renditions'] is! List) {
          throw const FormatException('Unconfirmed shared attachment');
        }
      }
      final row = Message.fromJson(item);
      if (row.media.length != attachmentIds.length ||
          !row.hasReceiptTimestamp) {
        throw const FormatException('Unconfirmed shared attachment receipt');
      }
      rows.add(row);
    }
    return CursorPage(items: rows, nextCursor: next as String?);
  }

  /// A live deployment may opt in to durable keyed replay only after all
  /// API replicas support it. Do not rely on startup config or a version.
  /// An absent, stale, malformed or retired response leaves review-only.
  Future<bool> keyedReplayAvailable() async {
    final viewer = _viewerId?.call();
    final epoch = _api.credentialEpoch;
    if (viewer == null || _canSend?.call() == false || !_api.hasSession) {
      return false;
    }
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/meta/config',
        fresh: true,
        onHeaders: (headers) {
          complete =
              _wholeConversationJson(headers) &&
              (headers['age'] == null || headers['age'] == '0') &&
              !headers.containsKey('warning');
        },
      );
      if (!complete ||
          viewer != _viewerId?.call() ||
          epoch != _api.credentialEpoch ||
          _canSend?.call() == false ||
          json is! Map<String, dynamic> ||
          json['capabilities'] is! Map<String, dynamic>) {
        return false;
      }
      return (json['capabilities']
              as Map<String, dynamic>)['keyedMessageReplay'] ==
          true;
    } catch (_) {
      return false;
    }
  }

  /// One HTTP send attempt with its exact authenticated receipt. A transport
  /// failure is ambiguous, never proof that the server did not store it.
  /// Do not auto-replay just because a client key was provided.
  Future<Message> send(
    String conversationId, {
    required String body,
    required String clientId,
    String? replyToMessageId,
    String? mediaAssetId,
    bool requireTextReceipt = false,
  }) async {
    final viewer = _viewerId?.call();
    final epoch = _api.sessionGeneration;
    if (viewer == null ||
        _canSend?.call() == false ||
        !_api.hasSession ||
        clientId.isEmpty ||
        clientId.length > 64) {
      throw _sendUnconfirmed();
    }
    final json = await _conversationPost(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages',
      201,
      body: {
        'body': body,
        'clientId': clientId,
        'replyToMessageId': ?replyToMessageId,
        'mediaAssetId': ?mediaAssetId,
      },
    );
    if (viewer != _viewerId?.call() ||
        _canSend?.call() == false ||
        epoch != _api.sessionGeneration ||
        json is! Map<String, dynamic> ||
        json['message'] is! Map<String, dynamic> ||
        json['delivered'] is! bool) {
      throw _sendUnconfirmed();
    }
    final row = json['message'] as Map<String, dynamic>;
    bool exactAssets(Object? value) =>
        value is List &&
        (mediaAssetId == null
            ? value.isEmpty
            : value.length == 1 &&
                  value.single is Map &&
                  (value.single as Map)['id'] == mediaAssetId);
    if ((requireTextReceipt &&
            (row['kind'] != 'TEXT' ||
                row['deletedForEveryone'] != false ||
                row['editedFlag'] != false ||
                row['fromBlockedAccount'] != false ||
                row['pendingReview'] != false ||
                row['forwarded'] != false ||
                row['replyPreview'] != null ||
                row['storyId'] != null)) ||
        !exactAssets(row['media']) ||
        !exactAssets(row['attachments']) ||
        row['sentAt'] is! String ||
        (row['body'] != null && row['body'] is! String)) {
      throw _sendUnconfirmed();
    }
    final message = Message.fromJson(row);
    if (!message.confirmsAttempt(
      viewerId: viewer,
      conversation: conversationId,
      key: clientId,
      text: body,
      replyId: replyToMessageId,
      assetId: mediaAssetId,
    )) {
      throw _sendUnconfirmed();
    }
    // Never use delivered/requestId to distinguish the recipient's hidden
    // message-request decision from an ordinary sent message.
    return message;
  }

  static ApiException _sendUnconfirmed() => ApiException(
    status: 0,
    code: 'MESSAGE_SEND_UNCONFIRMED',
    message: 'Review the conversation before sending again.',
  );

  /// Unsends for everyone. The server clears the stored body rather than flagging it, so there is no
  /// copy left for a client to render.
  Future<void> unsend(String conversationId, String messageId) => _api.delete(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}',
  );

  /// Hides one message for the caller only. The other participant still sees their own copy, which is
  /// exactly the difference between this and [unsend] and must be stated in the UI.
  Future<void> deleteForMe(
    String conversationId,
    String messageId,
  ) => _api.post(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}/hide',
  );

  Future<Message> edit(
    String conversationId,
    String messageId, {
    required String body,
  }) async {
    final json = await _api.patch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}',
      body: {'body': body},
    );
    return Message.fromJson(json as Map<String, dynamic>);
  }

  Future<void> markDelivered(
    String conversationId,
    String messageId,
  ) => _api.post(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/messages/${Uri.encodeComponent(messageId)}/delivered',
  );

  /// Marks read through a message.
  ///
  /// Reciprocal by design: with read receipts off, the caller's own unread badge still clears but
  /// nothing is announced to anybody else. So a client must not render "seen" from its own call — only
  /// from a receipt it actually received.
  ///
  /// `MarkReadRequest` requires `throughMessageId`, so nothing is sent without one.
  Future<void> markRead(
    String conversationId, {
    String? throughMessageId,
  }) async {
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
    final items = json is Map<String, dynamic>
        ? json['items'] as List<dynamic>? ?? const []
        : const [];
    return items
        .whereType<Map<String, dynamic>>()
        .map(ForwardOutcome.fromJson)
        .toList(growable: false);
  }

  // -------------------------------------------------------------- membership

  Future<GroupMembershipReceipt> addMembers(
    String conversationId,
    List<String> userIds,
  ) async {
    final json = await _conversationPost(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members',
      200,
      body: {'memberIds': userIds},
    );
    return _groupReceipt(json, requested: userIds.length, id: conversationId);
  }

  /// Removes a member. An admin cannot remove another admin.
  Future<void> removeMember(String conversationId, String memberId) async {
    if (!await _api.deleteExactSessionNoContent(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members/${Uri.encodeComponent(memberId)}',
    )) {
      throw _conversationUnconfirmed();
    }
  }

  Future<void> _confirmConversationPost(String path) async {
    final epoch = _api.credentialEpoch;
    if (!_api.hasSession) throw _conversationUnconfirmed();
    await _api.postExactSession(path, expectedStatus: 204);
    if (!_api.hasSession || epoch != _api.credentialEpoch) {
      throw _conversationUnconfirmed();
    }
  }

  Future<void> promote(
    String conversationId,
    String memberId,
  ) => _confirmConversationPost(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/members/${Uri.encodeComponent(memberId)}/promote',
  );

  Future<void> leave(String conversationId) => _confirmConversationPost(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/leave',
  );

  Future<void> setMuted(
    String conversationId, {
    required bool muted,
    DateTime? until,
  }) async {
    if (muted && (until == null || !until.isAfter(DateTime.now()))) {
      throw _conversationUnconfirmed();
    }
    final json = await _conversationPatch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/mute',
      {'until': muted ? until!.toUtc().toIso8601String() : null},
    );
    final conversation = _conversationReceipt(json, id: conversationId);
    if (muted
        ? conversation.mutedUntil == null ||
              !conversation.mutedUntil!.isAfter(DateTime.now())
        : conversation.mutedUntil != null) {
      throw _conversationUnconfirmed();
    }
  }

  Future<void> setNotificationLevel(String conversationId, String level) async {
    final json = await _conversationPatch(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/notification-level',
      {'level': level},
    );
    final conversation = _conversationReceipt(json, id: conversationId);
    if (conversation.notificationLevel != level) {
      throw _conversationUnconfirmed();
    }
  }

  // ------------------------------------------------------------------ typing

  /// Announces typing. Also the REST fallback for the `TYPING` frame.
  ///
  /// Whether anything is actually published depends on the caller's own typing-indicator setting, and
  /// the server decides. A client that draws its own indicator locally would defeat that setting.
  Future<void> startTyping(String conversationId) => _api.post(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing',
  );

  Future<void> stopTyping(String conversationId) => _api.delete(
    '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing',
  );

  Future<List<String>> whoIsTyping(String conversationId) async {
    final json = await _api.get(
      '/api/v1/conversations/${Uri.encodeComponent(conversationId)}/typing',
    );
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
  Future<List<MessageRequest>> requests() async {
    final viewer = _viewerId?.call();
    if (viewer == null) {
      throw _requestUnconfirmed();
    }
    final session = _api.sessionGeneration;
    var whole = false;
    final json = await _api.readExactSession(
      '/api/v1/message-requests',
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole ||
        viewer != _viewerId?.call() ||
        session != _api.sessionGeneration) {
      throw _requestUnconfirmed();
    }
    if (json is! List) {
      throw const FormatException('Invalid message requests list.');
    }
    final rows = <MessageRequest>[];
    final ids = <String>{};
    for (final row in json) {
      if (row is! Map<String, dynamic>) {
        throw const FormatException('Invalid message request.');
      }
      final request = MessageRequest.fromJson(row, viewerId: viewer);
      if (!ids.add(request.requestId)) {
        throw const FormatException('Duplicate message request.');
      }
      rows.add(request);
    }
    return rows;
  }

  /// Null means the exact count is unavailable, not that there are no requests.
  Future<int?> requestCount() async {
    try {
      var complete = false;
      final json = await _api.readExactSession(
        '/api/v1/message-requests/count',
        onHeaders: (headers) {
          final type = headers['content-type'];
          complete =
              type != null &&
              !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() ==
                  'application/json' &&
              !headers.containsKey('content-range');
        },
      );
      if (!complete || json is! Map<String, dynamic>) return null;
      final pending = json['pending'];
      return pending is int && pending >= 0 && pending <= 9007199254740991
          ? pending
          : null;
    } catch (_) {
      return null;
    }
  }

  static ApiException _requestUnconfirmed() => ApiException(
    status: 409,
    code: 'REQUEST_OUTCOME_UNCONFIRMED',
    message:
        'The message request could not be confirmed. Refresh the request list before retrying.',
  );

  /// Accepting releases the held backlog with one notification. Confirm the
  /// receipt names exactly the incoming request and conversation we presented.
  Future<String> acceptRequest(MessageRequest request) async {
    if (!_api.hasSession || _viewerId?.call() != request.viewerId) {
      throw _requestUnconfirmed();
    }
    final epoch = _api.credentialEpoch;
    var whole = false;
    final json = await _api.postExactSession(
      '/api/v1/message-requests/${Uri.encodeComponent(request.requestId)}/accept',
      expectedStatus: 200,
      onHeaders: (headers) => whole = _wholeConversationJson(headers),
    );
    if (!whole ||
        epoch != _api.credentialEpoch ||
        _viewerId?.call() != request.viewerId ||
        json is! Map<String, dynamic> ||
        json['id'] != request.conversationId ||
        json['type'] != 'DIRECT') {
      throw _requestUnconfirmed();
    }
    final receipt = json['request'];
    if (receipt is! Map<String, dynamic> ||
        receipt['requestId'] != request.requestId ||
        receipt['state'] != 'ACCEPTED' ||
        receipt['incoming'] != true) {
      throw _requestUnconfirmed();
    }
    return request.conversationId;
  }

  /// Declining is silent and permanent. An exact 204 in the same credential
  /// scope is the receipt; a stale response or redirect cannot imply success.
  Future<void> declineRequest(MessageRequest request) async {
    if (!_api.hasSession || _viewerId?.call() != request.viewerId) {
      throw _requestUnconfirmed();
    }
    final epoch = _api.credentialEpoch;
    await _api.postExactSession(
      '/api/v1/message-requests/${Uri.encodeComponent(request.requestId)}/decline',
      expectedStatus: 204,
    );
    if (!_api.hasSession ||
        epoch != _api.credentialEpoch ||
        _viewerId?.call() != request.viewerId) {
      throw _requestUnconfirmed();
    }
  }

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
    final unique = userIds
        .where((id) => id.isNotEmpty)
        .toSet()
        .take(200)
        .toList(growable: false);
    if (unique.isEmpty) return const {};
    try {
      final json = await _api.post(
        '/api/v1/presence/query',
        body: {'userIds': unique},
      );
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
        : (json is Map<String, dynamic>
              ? (json['items'] as List<dynamic>? ?? const [])
              : const []);
    return items.whereType<Map<String, dynamic>>();
  }
}
