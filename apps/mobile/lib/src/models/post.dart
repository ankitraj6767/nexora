/// The API's `PostView`, thinned to what the mobile feed renders.
///
/// The engagement counts are the same ones every reader receives — there is no separate analytics
/// call — and `viewerReaction` drives the optimistic reaction toggle in the feed.
class Post {
  Post({
    required this.id,
    required this.authorId,
    required this.authorHandle,
    required this.authorDisplayName,
    required this.body,
    required this.audience,
    required this.reactionCount,
    required this.commentCount,
    required this.shareCount,
    this.viewerReaction,
    required this.isOwn,
    this.editedAt,
    required this.createdAt,
    this.communityId,
    required this.pendingApproval,
  });

  final String id;
  final String authorId;
  final String authorHandle;
  final String authorDisplayName;
  final String body;
  final String audience;
  int reactionCount;
  final int commentCount;
  final int shareCount;

  /// The viewer's own reaction key, mutated optimistically by the feed then reconciled from the API.
  String? viewerReaction;
  final bool isOwn;
  final DateTime? editedAt;
  final DateTime createdAt;
  final String? communityId;
  final bool pendingApproval;

  factory Post.fromJson(Map<String, dynamic> json) {
    return Post(
      id: json['id'] as String,
      authorId: json['authorId'] as String? ?? '',
      authorHandle: json['authorHandle'] as String? ?? '',
      authorDisplayName: json['authorDisplayName'] as String? ?? '',
      body: json['body'] as String? ?? '',
      audience: json['audience'] as String? ?? 'PUBLIC',
      reactionCount: (json['reactionCount'] as num?)?.toInt() ?? 0,
      commentCount: (json['commentCount'] as num?)?.toInt() ?? 0,
      shareCount: (json['shareCount'] as num?)?.toInt() ?? 0,
      viewerReaction: json['viewerReaction'] as String?,
      isOwn: json['isOwn'] as bool? ?? false,
      editedAt: _date(json['editedAt']),
      createdAt: _date(json['createdAt']) ?? DateTime.now(),
      communityId: json['communityId'] as String?,
      pendingApproval: json['pendingApproval'] as bool? ?? false,
    );
  }
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
