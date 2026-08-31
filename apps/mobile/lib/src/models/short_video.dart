import 'media.dart';

/// One short video — the API's `ShortVideoView`.
///
/// Every short video **is also a post**, which is why [postId] is here and is load-bearing rather than
/// informational: reactions, comments, bookmarks, reposts and reporting all go through the ordinary post
/// endpoints using that id. The client must not look for parallel short-video versions of those — there
/// are none, deliberately, so that a reel and a post cannot drift into two different moderation stories.
class ShortVideo {
  ShortVideo({
    required this.id,
    required this.postId,
    required this.authorId,
    this.authorHandle,
    this.authorDisplayName,
    this.authorAvatarMediaId,
    this.caption,
    required this.hashtags,
    this.media,
    this.cover,
    required this.durationMs,
    required this.viewCount,
    required this.completionCount,
    required this.reactionCount,
    required this.commentCount,
    this.viewerReaction,
    required this.viewerBookmarked,
    required this.viewerFollowsAuthor,
    required this.resumeAtMs,
    required this.audience,
    required this.createdAt,
  });

  final String id;

  /// The post this video is also. Use for reactions, comments, bookmarks and reports.
  final String postId;
  final String authorId;
  final String? authorHandle;
  final String? authorDisplayName;
  final String? authorAvatarMediaId;
  final String? caption;
  final List<String> hashtags;
  final MediaAsset? media;
  final MediaAsset? cover;
  final int durationMs;
  final int viewCount;
  final int completionCount;
  int reactionCount;
  int commentCount;
  String? viewerReaction;
  bool viewerBookmarked;
  bool viewerFollowsAuthor;

  /// Where this viewer stopped last time, so a rewatch resumes rather than restarting.
  final int resumeAtMs;
  final String audience;
  final DateTime createdAt;

  String get authorTitle => (authorDisplayName != null && authorDisplayName!.isNotEmpty)
      ? authorDisplayName!
      : (authorHandle != null ? '@$authorHandle' : 'Someone');

  Duration get duration => Duration(milliseconds: durationMs);

  factory ShortVideo.fromJson(Map<String, dynamic> json) => ShortVideo(
        id: json['id'] as String,
        postId: json['postId'] as String? ?? '',
        authorId: json['authorId'] as String? ?? '',
        authorHandle: json['authorHandle'] as String?,
        authorDisplayName: json['authorDisplayName'] as String?,
        authorAvatarMediaId: json['authorAvatarMediaId'] as String?,
        caption: json['caption'] as String?,
        hashtags: (json['hashtags'] as List<dynamic>? ?? const [])
            .whereType<String>()
            .toList(growable: false),
        media: json['media'] is Map<String, dynamic>
            ? MediaAsset.fromJson(json['media'] as Map<String, dynamic>)
            : null,
        cover: json['cover'] is Map<String, dynamic>
            ? MediaAsset.fromJson(json['cover'] as Map<String, dynamic>)
            : null,
        durationMs: (json['durationMs'] as num?)?.toInt() ?? 0,
        viewCount: (json['viewCount'] as num?)?.toInt() ?? 0,
        completionCount: (json['completionCount'] as num?)?.toInt() ?? 0,
        reactionCount: (json['reactionCount'] as num?)?.toInt() ?? 0,
        commentCount: (json['commentCount'] as num?)?.toInt() ?? 0,
        viewerReaction: json['viewerReaction'] as String?,
        viewerBookmarked: json['viewerBookmarked'] as bool? ?? false,
        viewerFollowsAuthor: json['viewerFollowsAuthor'] as bool? ?? false,
        resumeAtMs: (json['resumeAtMs'] as num?)?.toInt() ?? 0,
        audience: json['audience'] as String? ?? 'PUBLIC',
        createdAt: _date(json['createdAt']) ?? DateTime.now(),
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;

/// The watch events `POST /shortvideos/{id}/watch` accepts.
///
/// This is the telemetry a future ranking model is trained on, and the immersive feed is documented as
/// strictly chronological precisely because this data has only just started being collected. So these
/// are reported honestly or not at all — a fabricated completion is a poisoned training example, not a
/// harmless metric.
enum WatchEvent {
  start('START'),
  quarter('QUARTER'),
  half('HALF'),
  threeQuarter('THREE_QUARTER'),
  complete('COMPLETE'),
  replay('REPLAY'),
  skip('SKIP'),
  pause('PAUSE'),
  resume('RESUME');

  const WatchEvent(this.wire);

  final String wire;
}
