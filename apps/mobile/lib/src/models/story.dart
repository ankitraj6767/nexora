import 'media.dart';

/// One author's entry in the story tray — the API's `StoryTrayEntryView`.
///
/// The tray is grouped by author and carries [unwatchedCount] so the ring can be drawn without
/// fetching each author's stories first. That grouping is why the tray is one call rather than N.
class StoryTrayEntry {
  const StoryTrayEntry({
    required this.authorId,
    this.authorHandle,
    this.authorDisplayName,
    this.authorAvatarMediaId,
    required this.storyCount,
    required this.unwatchedCount,
    this.newestAt,
    required this.isSelf,
  });

  final String authorId;
  final String? authorHandle;
  final String? authorDisplayName;
  final String? authorAvatarMediaId;
  final int storyCount;
  final int unwatchedCount;
  final DateTime? newestAt;
  final bool isSelf;

  bool get hasUnwatched => unwatchedCount > 0;

  String get title => isSelf
      ? 'Your story'
      : ((authorDisplayName != null && authorDisplayName!.isNotEmpty)
          ? authorDisplayName!
          : (authorHandle != null ? '@$authorHandle' : 'Someone'));

  factory StoryTrayEntry.fromJson(Map<String, dynamic> json) => StoryTrayEntry(
        authorId: json['authorId'] as String,
        authorHandle: json['authorHandle'] as String?,
        authorDisplayName: json['authorDisplayName'] as String?,
        authorAvatarMediaId: json['authorAvatarMediaId'] as String?,
        storyCount: (json['storyCount'] as num?)?.toInt() ?? 0,
        unwatchedCount: (json['unwatchedCount'] as num?)?.toInt() ?? 0,
        newestAt: _date(json['newestAt']),
        isSelf: json['isSelf'] as bool? ?? false,
      );
}

/// A sticker overlaid on a story. Positions are fractions of the frame, not pixels, so the same story
/// renders identically on a phone and a tablet.
class StorySticker {
  const StorySticker({
    required this.kind,
    required this.x,
    required this.y,
    this.scale,
    this.rotation,
    this.text,
    this.targetUserId,
    this.pollQuestion,
    this.pollOptions,
  });

  /// `TEXT` | `MENTION` | `POLL` | `LOCATION` | `MUSIC`.
  final String kind;
  final double x;
  final double y;
  final double? scale;
  final double? rotation;
  final String? text;
  final String? targetUserId;
  final String? pollQuestion;
  final List<String>? pollOptions;

  factory StorySticker.fromJson(Map<String, dynamic> json) => StorySticker(
        kind: json['kind'] as String? ?? 'TEXT',
        x: (json['x'] as num?)?.toDouble() ?? 0.5,
        y: (json['y'] as num?)?.toDouble() ?? 0.5,
        scale: (json['scale'] as num?)?.toDouble(),
        rotation: (json['rotation'] as num?)?.toDouble(),
        text: json['text'] as String?,
        targetUserId: json['targetUserId'] as String?,
        pollQuestion: json['pollQuestion'] as String?,
        pollOptions: (json['pollOptions'] as List<dynamic>?)
            ?.whereType<String>()
            .toList(growable: false),
      );

  Map<String, Object?> toJson() => {
        'kind': kind,
        'x': x,
        'y': y,
        if (scale != null) 'scale': scale,
        if (rotation != null) 'rotation': rotation,
        if (text != null) 'text': text,
        if (targetUserId != null) 'targetUserId': targetUserId,
        if (pollQuestion != null) 'pollQuestion': pollQuestion,
        if (pollOptions != null) 'pollOptions': pollOptions,
      };
}

/// One story — the API's `StoryView`.
///
/// [expiresAt] is stored absolute at creation rather than derived from the live configuration, so
/// shortening the platform's story duration cannot retroactively expire a story somebody is midway
/// through watching. The client honours the server's value and never recomputes it from [createdAt].
class Story {
  Story({
    required this.id,
    required this.authorId,
    this.authorHandle,
    this.authorDisplayName,
    this.authorAvatarMediaId,
    required this.kind,
    this.textBody,
    this.background,
    this.media,
    required this.stickers,
    required this.audience,
    required this.createdAt,
    this.expiresAt,
    this.archivedAt,
    required this.viewCount,
    required this.viewerHasViewed,
  });

  final String id;
  final String authorId;
  final String? authorHandle;
  final String? authorDisplayName;
  final String? authorAvatarMediaId;

  /// `PHOTO` | `VIDEO` | `TEXT`.
  final String kind;
  final String? textBody;

  /// A background token for a text story, resolved against the design palette rather than being a raw
  /// colour, so a text story respects light and dark themes.
  final String? background;
  final MediaAsset? media;
  final List<StorySticker> stickers;
  final String audience;
  final DateTime createdAt;
  final DateTime? expiresAt;
  final DateTime? archivedAt;
  final int viewCount;
  bool viewerHasViewed;

  bool get isText => kind == 'TEXT';
  bool get isVideo => kind == 'VIDEO';

  /// How long this frame should be shown. A video runs for its own duration; anything else gets a
  /// fixed beat.
  Duration get displayDuration {
    final ms = media?.durationMs;
    if (isVideo && ms != null && ms > 0) {
      return Duration(milliseconds: ms.clamp(1000, 60000));
    }
    return const Duration(seconds: 5);
  }

  String get authorTitle => (authorDisplayName != null && authorDisplayName!.isNotEmpty)
      ? authorDisplayName!
      : (authorHandle != null ? '@$authorHandle' : 'Someone');

  factory Story.fromJson(Map<String, dynamic> json) => Story(
        id: json['id'] as String,
        authorId: json['authorId'] as String? ?? '',
        authorHandle: json['authorHandle'] as String?,
        authorDisplayName: json['authorDisplayName'] as String?,
        authorAvatarMediaId: json['authorAvatarMediaId'] as String?,
        kind: json['kind'] as String? ?? 'TEXT',
        textBody: json['textBody'] as String?,
        background: json['background'] as String?,
        media: json['media'] is Map<String, dynamic>
            ? MediaAsset.fromJson(json['media'] as Map<String, dynamic>)
            : null,
        stickers: (json['stickers'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(StorySticker.fromJson)
            .toList(growable: false),
        audience: json['audience'] as String? ?? 'FOLLOWERS',
        createdAt: _date(json['createdAt']) ?? DateTime.now(),
        expiresAt: _date(json['expiresAt']),
        archivedAt: _date(json['archivedAt']),
        viewCount: (json['viewCount'] as num?)?.toInt() ?? 0,
        viewerHasViewed: json['viewerHasViewed'] as bool? ?? false,
      );
}

/// Somebody who watched a story, for the author's own viewer list.
class StoryViewer {
  const StoryViewer({
    required this.userId,
    this.handle,
    this.displayName,
    this.avatarMediaId,
    this.viewedAt,
    this.reaction,
  });

  final String userId;
  final String? handle;
  final String? displayName;
  final String? avatarMediaId;
  final DateTime? viewedAt;
  final String? reaction;

  String get title => (displayName != null && displayName!.isNotEmpty)
      ? displayName!
      : (handle != null ? '@$handle' : 'Someone');

  factory StoryViewer.fromJson(Map<String, dynamic> json) => StoryViewer(
        userId: json['userId'] as String? ?? '',
        handle: json['handle'] as String?,
        displayName: json['displayName'] as String?,
        avatarMediaId: json['avatarMediaId'] as String?,
        viewedAt: _date(json['viewedAt']),
        reaction: json['reaction'] as String?,
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
