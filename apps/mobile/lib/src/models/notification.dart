/// A notification — the API's `NotificationView`.
///
/// `actorId` is absent for a system notification, which is a real distinction rather than missing
/// data. The list carries bare actor ids by design (a stored name would go stale), so a screen that
/// wants to render "@handle liked your post" resolves the id through `/users/summaries` separately.
class AppNotification {
  const AppNotification({
    required this.id,
    required this.category,
    this.actorId,
    this.groupId,
    this.targetType,
    this.targetId,
    required this.read,
    required this.createdAt,
  });

  final String id;
  final String category;
  final String? actorId;
  final String? groupId;
  final String? targetType;
  final String? targetId;
  final bool read;
  final DateTime createdAt;

  factory AppNotification.fromJson(Map<String, dynamic> json) {
    return AppNotification(
      id: json['id'] as String,
      category: json['category'] as String? ?? 'UNKNOWN',
      actorId: json['actorId'] as String?,
      groupId: json['groupId'] as String?,
      targetType: json['targetType'] as String?,
      targetId: json['targetId'] as String?,
      read: json['read'] as bool? ?? false,
      createdAt: DateTime.tryParse(json['createdAt'] as String? ?? '') ?? DateTime.now(),
    );
  }
}
