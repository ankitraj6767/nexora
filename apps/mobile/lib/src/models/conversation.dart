import 'message.dart';

/// One conversation — the API's `ConversationView`.
///
/// [title] is null for a direct conversation (its name is "whoever the other person is", which differs
/// per viewer), so the inbox derives a label from [participants]. `GET /conversations` returns a bare
/// array rather than a paged envelope, so pagination is by passing the last row's [lastMessageAt] as
/// `before`.
class Conversation {
  const Conversation({
    required this.id,
    required this.type,
    this.title,
    required this.participants,
    this.lastMessage,
    required this.unreadCount,
    required this.unreadCapped,
    this.lastMessageAt,
    this.createdAt,
    required this.muted,
    this.mutedUntil,
    this.notificationLevel,
    this.ownRole,
    required this.isRequest,
    this.isIncomingRequest = false,
    this.readOnly = false,
    this.readOnlyKnown = false,
  });

  final String id;

  /// `DIRECT` | `GROUP`.
  final String type;
  final String? title;
  final List<Participant> participants;
  final Message? lastMessage;
  final int unreadCount;

  /// True when the server stopped counting rather than reporting an exact number. A badge must render
  /// "99+" in that case instead of the capped figure, which would otherwise claim precision it doesn't
  /// have.
  final bool unreadCapped;
  final DateTime? lastMessageAt;
  final DateTime? createdAt;
  final bool muted;
  final DateTime? mutedUntil;

  /// `ALL` | `MENTIONS` | `NONE`.
  final String? notificationLevel;

  /// The viewer's own role in a group: `ADMIN` | `MEMBER`.
  final String? ownRole;

  /// True while this is still a pending message request rather than an accepted conversation.
  final bool isRequest;

  /// Only a received, unresolved request belongs in the separate queue.
  /// Outgoing requests render as ordinary conversations, without revealing a decline.
  final bool isIncomingRequest;

  /// A direct conversation with a block between the two people, in either direction. History stays readable;
  /// nothing can be sent, so the composer is replaced by a notice. Says nothing about who blocked whom.
  final bool readOnly;

  /// This exact response supplied the read-only flag, independently of legacy defaults.
  final bool readOnlyKnown;

  bool get hasUnread => unreadCount > 0;
  bool get isGroup => type == 'GROUP';
  bool get isOwnAdmin => ownRole == 'ADMIN';

  String get unreadLabel => unreadCapped || unreadCount > 99 ? '99+' : '$unreadCount';

  /// A label for the row: the group title, or the other participants joined for a direct thread.
  ///
  /// Excludes the viewer for a direct conversation. Without that, every direct thread in the inbox
  /// reads "You, Priya" — technically accurate and useless as a distinguishing label.
  String displayTitle({String? viewerId}) {
    if (title != null && title!.isNotEmpty) return title!;
    final others = participants
        .where((p) => viewerId == null || p.userId != viewerId)
        .map((p) => p.title)
        .toList();
    if (others.isNotEmpty) return others.join(', ');
    if (participants.isNotEmpty) return participants.map((p) => p.title).join(', ');
    return 'Conversation';
  }

  /// The other party in a direct conversation, for opening their profile from the header.
  Participant? counterpart({required String viewerId}) {
    if (isGroup) return null;
    for (final participant in participants) {
      if (participant.userId != viewerId) return participant;
    }
    return null;
  }

  factory Conversation.fromJson(Map<String, dynamic> json) {
    final lastMessage = json['lastMessage'];
    final rawRequest = json['request'];
    final request = rawRequest is Map<String, dynamic> ? rawRequest : null;
    final isRequest = rawRequest != null && request?['state'] != 'ACCEPTED';
    return Conversation(
      id: json['id'] as String,
      type: json['type'] as String? ?? 'DIRECT',
      title: json['title'] as String?,
      participants: (json['participants'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(Participant.fromJson)
          .toList(growable: false),
      lastMessage: lastMessage is Map<String, dynamic>
          ? Message.fromJson({...lastMessage, 'conversationId': json['id']})
          : null,
      unreadCount: (json['unreadCount'] as num?)?.toInt() ?? 0,
      unreadCapped: json['unreadCapped'] as bool? ?? false,
      lastMessageAt: _date(json['lastMessageAt']),
      createdAt: _date(json['createdAt']),
      muted: json['muted'] as bool? ?? false,
      mutedUntil: _date(json['mutedUntil']),
      notificationLevel: json['notificationLevel'] as String?,
      ownRole: json['ownRole'] as String?,
      isRequest: isRequest,
      isIncomingRequest: isRequest && request?['incoming'] != false,
      readOnly: json['readOnly'] as bool? ?? false,
      readOnlyKnown: json['readOnly'] is bool,
    );
  }
}

/// A group mutation's actual receipt. Omitted members are a count only;
/// the server intentionally does not say which account was unavailable.
class GroupMembershipReceipt {
  const GroupMembershipReceipt({required this.conversation, required this.omittedMembers});
  final Conversation conversation;
  final int omittedMembers;
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
