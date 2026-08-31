/// One conversation — the API's `ConversationView`, thinned for the inbox list.
///
/// `title` is null for a direct conversation (its name is "whoever the other person is", which differs
/// per viewer), so the inbox derives a label from [participantNames]. `GET /conversations` returns a
/// bare array, not a paged envelope.
class Conversation {
  const Conversation({
    required this.id,
    required this.type,
    this.title,
    required this.participantNames,
    this.lastMessagePreview,
    required this.unreadCount,
    required this.unreadCapped,
    this.lastMessageAt,
  });

  final String id;
  final String type; // DIRECT | GROUP
  final String? title;
  final List<String> participantNames;
  final String? lastMessagePreview;
  final int unreadCount;
  final bool unreadCapped;
  final DateTime? lastMessageAt;

  bool get hasUnread => unreadCount > 0;

  /// A label for the row: the group title, or the other participants joined for a direct thread.
  String get displayTitle {
    if (title != null && title!.isNotEmpty) return title!;
    if (participantNames.isNotEmpty) return participantNames.join(', ');
    return 'Conversation';
  }

  factory Conversation.fromJson(Map<String, dynamic> json) {
    final participants = (json['participants'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map((p) => (p['displayName'] as String?) ?? (p['handle'] as String?) ?? 'Someone')
        .toList();

    final lastMessage = json['lastMessage'] as Map<String, dynamic>?;

    return Conversation(
      id: json['id'] as String,
      type: json['type'] as String? ?? 'DIRECT',
      title: json['title'] as String?,
      participantNames: participants,
      lastMessagePreview: lastMessage?['body'] as String?,
      unreadCount: (json['unreadCount'] as num?)?.toInt() ?? 0,
      unreadCapped: json['unreadCapped'] as bool? ?? false,
      lastMessageAt: json['lastMessageAt'] is String && (json['lastMessageAt'] as String).isNotEmpty
          ? DateTime.tryParse(json['lastMessageAt'] as String)
          : null,
    );
  }
}
