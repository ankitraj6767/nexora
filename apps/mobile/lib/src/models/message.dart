import 'media.dart';

/// Local delivery state of a message, which is **not** a server field.
///
/// The server knows `sentAt`, `readBy` and whether it was delivered. It does not know about a bubble
/// that is still in flight from this device, or one whose send failed — those exist only here, and
/// conflating them with server state is how a failed message ends up looking sent.
enum MessageStatus { sending, sent, delivered, read, failed }

/// One message — the API's `MessageView`, plus the local-only [status] and [failureMessage].
class Message {
  Message({
    required this.id,
    required this.conversationId,
    required this.senderId,
    required this.senderHandle,
    required this.senderDisplayName,
    required this.body,
    required this.sentAt,
    this.recordedSentAt,
    this.hasReceiptTimestamp = false,
    this.mayDiscloseRecordedTime = false,
    required this.kind,
    this.clientId,
    this.replyToMessageId,
    this.replyPreview,
    required this.media,
    required this.readBy,
    required this.reactionCount,
    this.ownReaction,
    required this.deletedForEveryone,
    required this.editedFlag,
    required this.pendingReview,
    this.status,
    this.failureMessage,
    this.forwarded = false,
    this.storyId,
    this.fromBlockedAccount = false,
  });

  final String id;
  final String conversationId;
  final String senderId;
  final String senderHandle;
  final String senderDisplayName;

  /// Empty once unsent for everyone. The server actually clears the column rather than flagging it, so
  /// there is no copy of the text left to leak through a client that ignores [deletedForEveryone].
  final String body;
  final DateTime sentAt;

  /// The exact server instant, never the local ordering fallback or optimistic clock.
  final DateTime? recordedSentAt;
  final bool hasReceiptTimestamp;

  /// All native visibility flags were present and permitted timing disclosure for this text row.
  final bool mayDiscloseRecordedTime;

  /// `TEXT` | `IMAGE` | `VIDEO` | `GIF` | `AUDIO` (a voice note) | `DOCUMENT` | `SYSTEM`.
  final String kind;

  /// The sender's own idempotency handle, echoed back. Used to match a confirmation to the optimistic
  /// bubble that produced it, so a slow network shows one message rather than two.
  final String? clientId;
  final String? replyToMessageId;
  final String? replyPreview;
  final List<MediaAsset> media;

  /// User ids that have read through this message. Empty is normal: a reader with read receipts off
  /// never appears here, and their own unread badge still clears.
  final List<String> readBy;
  int reactionCount;
  String? ownReaction;
  final bool deletedForEveryone;
  final bool editedFlag;
  final bool pendingReview;

  /// Forwarded from another message. Only the flag: where it came from belongs to a conversation this
  /// reader may not be in, so the server does not say.
  final bool forwarded;

  /// For a `STORY_REPLY`, the story it answers. Only the id: whether the story is still watchable is the
  /// story gate's call, so the bubble links to it and lets the viewer say "unavailable" if it is not.
  final String? storyId;

  /// A group message from an account the **viewer** blocked (`MessageView.fromBlockedAccount`, set one way
  /// only). The conversation renders it collapsed behind "Show"; always false in a direct conversation, which
  /// is read-only instead. Absent from an older server, which reads as false.
  final bool fromBlockedAccount;

  /// Whether the bubble starts collapsed: never the viewer's own message, a tombstone or a system line, which
  /// carry nothing to hide.
  bool collapsesAsBlocked({required String viewerId}) =>
      fromBlockedAccount &&
      senderId != viewerId &&
      !deletedForEveryone &&
      kind != 'SYSTEM';

  bool get isStoryReply => kind == 'STORY_REPLY';

  /// A voice note: the server derives the kind from what the asset verifiably is.
  bool get isVoiceNote =>
      kind == 'AUDIO' || (media.length == 1 && media.first.isAudio);

  /// Local-only. Null for anything that came from the server, which is by definition at least `sent`.
  MessageStatus? status;
  String? failureMessage;

  bool get isOptimistic =>
      status == MessageStatus.sending || status == MessageStatus.failed;

  /// An own, authoritative message can reconcile only the exact immutable
  /// attempt. Another participant may legitimately use the same client key.
  bool confirmsAttempt({
    required String viewerId,
    required String conversation,
    required String key,
    required String text,
    String? replyId,
    String? assetId,
  }) =>
      !isOptimistic &&
      !deletedForEveryone &&
      !editedFlag &&
      _messageUuid.hasMatch(id) &&
      hasReceiptTimestamp &&
      senderId == viewerId &&
      conversationId == conversation &&
      clientId == key &&
      body == text.trim() &&
      replyToMessageId == replyId &&
      (assetId == null
          ? media.isEmpty
          : media.length == 1 && media.single.id == assetId);

  String get senderTitle =>
      senderDisplayName.isNotEmpty ? senderDisplayName : '@$senderHandle';

  /// The status to render, resolving the local value against what the server reported.
  MessageStatus resolvedStatus({required String viewerId}) {
    final local = status;
    if (local != null) return local;
    if (readBy.any((id) => id != viewerId)) return MessageStatus.read;
    return MessageStatus.sent;
  }

  factory Message.fromJson(Map<String, dynamic> json) => Message(
    id: json['id'] as String,
    conversationId: json['conversationId'] as String? ?? '',
    senderId: json['senderId'] as String? ?? '',
    senderHandle: json['senderHandle'] as String? ?? '',
    senderDisplayName: json['senderDisplayName'] as String? ?? '',
    body: json['body'] as String? ?? '',
    sentAt: _date(json['sentAt']) ?? DateTime.now(),
    recordedSentAt: _serverInstant(json['sentAt']),
    hasReceiptTimestamp: _validReceiptInstant(json['sentAt']),
    mayDiscloseRecordedTime:
        json['kind'] == 'TEXT' &&
        json['deletedForEveryone'] == false &&
        json['fromBlockedAccount'] == false &&
        json['pendingReview'] == false &&
        json['forwarded'] == false,
    kind: json['kind'] as String? ?? 'TEXT',
    clientId: json['clientId'] as String?,
    replyToMessageId: json['replyToMessageId'] as String?,
    replyPreview: json['replyPreview'] is Map<String, dynamic>
        ? (json['replyPreview'] as Map<String, dynamic>)['body'] as String?
        : json['replyPreview'] as String?,
    // `attachments` is every asset in order; `media` is the legacy first-only field. Prefer the former.
    media: json['kind'] == 'DOCUMENT'
        ? _documentMedia(json)
        : ((json['attachments'] is List &&
                              (json['attachments'] as List).isNotEmpty
                          ? json['attachments']
                          : json['media'])
                      as List<dynamic>? ??
                  const [])
              .whereType<Map<String, dynamic>>()
              .map(MediaAsset.fromJson)
              .toList(growable: false),
    readBy: (json['readBy'] as List<dynamic>? ?? const [])
        .map(
          (entry) => entry is Map<String, dynamic>
              ? (entry['userId'] as String? ?? '')
              : '$entry',
        )
        .where((id) => id.isNotEmpty)
        .toList(growable: false),
    reactionCount: (json['reactionCount'] as num?)?.toInt() ?? 0,
    ownReaction: json['ownReaction'] as String?,
    deletedForEveryone: json['deletedForEveryone'] as bool? ?? false,
    editedFlag: json['editedFlag'] as bool? ?? false,
    pendingReview: json['pendingReview'] as bool? ?? false,
    forwarded: json['forwarded'] as bool? ?? false,
    storyId: json['storyId'] as String?,
    fromBlockedAccount: json['fromBlockedAccount'] as bool? ?? false,
  );

  /// A local bubble for a message this device has just sent, before the server has confirmed it.
  factory Message.optimistic({
    required String clientId,
    required String conversationId,
    required String senderId,
    required String body,
    String? replyToMessageId,
    String kind = 'TEXT',
  }) => Message(
    // The client id doubles as the local key. It is not a server id and must never be sent
    // anywhere expecting one, which is why it is prefixed rather than looking like a UUID.
    id: 'local:$clientId',
    conversationId: conversationId,
    senderId: senderId,
    senderHandle: '',
    senderDisplayName: '',
    body: body,
    sentAt: DateTime.now().toUtc(),
    kind: kind,
    clientId: clientId,
    replyToMessageId: replyToMessageId,
    replyPreview: null,
    media: const [],
    readBy: const [],
    reactionCount: 0,
    deletedForEveryone: false,
    editedFlag: false,
    pendingReview: false,
    status: MessageStatus.sending,
  );
}

final _messageUuid = RegExp(r'^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$');

final _serverInstantPattern = RegExp(
  r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.(\d{1,9}))?Z$',
);

bool _validReceiptInstant(Object? data) {
  if (data is! String || !_serverInstantPattern.hasMatch(data)) return false;
  final parsed = DateTime.tryParse(data);
  return parsed != null &&
      parsed.toIso8601String().substring(0, 19) == data.substring(0, 19);
}

DateTime? _serverInstant(Object? data) {
  if (data is! String) return null;
  final match = _serverInstantPattern.firstMatch(data);
  if (match == null || match.end != data.length) return null;
  final fraction = match.group(1) ?? '';
  if (fraction.length > 6 && fraction.substring(6).contains(RegExp(r'[1-9]'))) {
    return null;
  }
  final parsed = DateTime.tryParse(data);
  return parsed != null &&
          parsed.toIso8601String().substring(0, 19) == data.substring(0, 19)
      ? parsed
      : null;
}

/// One target of a forward — `ForwardResult.Item`.
class ForwardOutcome {
  const ForwardOutcome({
    required this.conversationId,
    required this.sent,
    this.errorCode,
  });

  final String conversationId;
  final bool sent;

  /// The refusal a send there would have produced, e.g. `MESSAGE_NOT_PERMITTED`, when not sent.
  final String? errorCode;

  factory ForwardOutcome.fromJson(Map<String, dynamic> json) => ForwardOutcome(
    conversationId: json['conversationId'] as String? ?? '',
    sent: json['sent'] as bool? ?? false,
    errorCode: json['errorCode'] as String?,
  );
}

/// A participant in a conversation.
class Participant {
  const Participant({
    required this.userId,
    this.handle,
    this.displayName,
    required this.admin,
    required this.left,
    this.joinedAt,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final bool admin;
  final bool left;
  final DateTime? joinedAt;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null && handle!.isNotEmpty ? '@$handle' : 'Someone');

  factory Participant.fromJson(Map<String, dynamic> json) => Participant(
    userId: json['userId'] as String? ?? '',
    handle: json['handle'] as String?,
    displayName: json['displayName'] as String?,
    admin: json['admin'] as bool? ?? false,
    left: json['left'] as bool? ?? false,
    joinedAt: _date(json['joinedAt']),
  );
}

/// A stranger's first message, held in a silent queue — derived from the API's native `ConversationView`.
///
/// "Silent" is the operative word and it is a product decision worth preserving in the client: a
/// pending request produces **no notification**, so this list is the only place it surfaces. Declining
/// is silent and permanent; the sender cannot tell the difference between declined and unread, which is
/// the entire safety property.
class MessageRequest {
  const MessageRequest({
    required this.requestId,
    required this.conversationId,
    required this.senderId,
    required this.viewerId,
    this.senderHandle,
    this.senderDisplayName,
    this.preview,
    this.createdAt,
    required this.messageCount,
  });

  final String requestId;
  final String conversationId;
  final String senderId;
  final String viewerId;
  final String? senderHandle;
  final String? senderDisplayName;
  final String? preview;
  final DateTime? createdAt;
  final int messageCount;

  String get title =>
      (senderDisplayName != null && senderDisplayName!.isNotEmpty)
      ? senderDisplayName!
      : (senderHandle != null && senderHandle!.isNotEmpty
            ? '@$senderHandle'
            : 'Someone');

  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
  );

  factory MessageRequest.fromJson(
    Map<String, dynamic> json, {
    required String viewerId,
  }) {
    final conversationId = json['id'];
    final request = json['request'];
    if (json['type'] != 'DIRECT' ||
        conversationId is! String ||
        !_uuid.hasMatch(conversationId) ||
        request is! Map<String, dynamic> ||
        request['state'] != 'PENDING' ||
        request['incoming'] != true) {
      throw const FormatException('Invalid incoming message request.');
    }
    final requestId = request['requestId'];
    if (requestId is! String || !_uuid.hasMatch(requestId)) {
      throw const FormatException('Missing native message request identifier.');
    }
    final rawParticipants = json['participants'];
    if (rawParticipants is! List) {
      throw const FormatException('Missing request participants.');
    }
    final members = rawParticipants
        .whereType<Map<String, dynamic>>()
        .map(Participant.fromJson)
        .where((participant) => !participant.left)
        .toList(growable: false);
    final counterpart = members
        .where((participant) => participant.userId != viewerId)
        .toList();
    if (members.length != 2 ||
        counterpart.length != 1 ||
        !members.any((participant) => participant.userId == viewerId) ||
        !_uuid.hasMatch(counterpart.single.userId)) {
      throw const FormatException(
        'Request participants do not identify this viewer.',
      );
    }
    final sender = counterpart.single;
    final lastMessage = json['lastMessage'];
    final preview =
        lastMessage is Map<String, dynamic> &&
            lastMessage['conversationId'] == conversationId &&
            lastMessage['senderId'] == sender.userId &&
            lastMessage['deletedForEveryone'] != true &&
            lastMessage['body'] is String
        ? lastMessage['body'] as String
        : null;
    final unread = json['unreadCount'];
    return MessageRequest(
      requestId: requestId,
      conversationId: conversationId,
      senderId: sender.userId,
      viewerId: viewerId,
      senderHandle: sender.handle,
      senderDisplayName: sender.displayName,
      preview: preview,
      createdAt: _date(json['lastMessageAt']) ?? _date(json['createdAt']),
      // Pending rows normally count held unread messages. A capped value is
      // not an exact count, and no count is preferable to invented precision.
      messageCount:
          unread is int && unread >= 0 && json['unreadCapped'] == false
          ? unread
          : 0,
    );
  }
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;

// Documents always travel alone. Do not turn a malformed multi-asset
// envelope into a valid singleton by dropping invalid entries.
List<MediaAsset> _documentMedia(Map<String, dynamic> json) {
  if (json['deletedForEveryone'] != false ||
      json['pendingReview'] != false ||
      json['fromBlockedAccount'] is! bool) {
    return const [];
  }
  final raw = json.containsKey('attachments')
      ? json['attachments']
      : json['media'];
  if (raw is! List || raw.length != 1 || raw.single is! Map<String, dynamic>) {
    return const [];
  }
  final item = raw.single as Map<String, dynamic>;
  if (item['kind'] != 'DOCUMENT' ||
      item['id'] is! String ||
      item['status'] is! String ||
      item['contentType'] is! String) {
    return const [];
  }
  // Decode only the fields a document actually uses, not image metadata.
  return [
    MediaAsset.fromJson({
      'id': item['id'],
      'kind': item['kind'],
      'status': item['status'],
      'contentType': item['contentType'],
      'renditions': item['renditions'],
    }),
  ];
}
