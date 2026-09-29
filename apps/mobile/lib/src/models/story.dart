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

/// A sticker overlaid on a story — the API's `StoryStickerView`. Positions are fractions of the frame, not
/// pixels, so the same story renders identically on a phone and a tablet.
///
/// The payload is per kind: a `MENTION` carries `userId` and the server-resolved `handle`; a `POLL` carries
/// `question` and `options`, plus [poll] with the tally when this viewer may see it.
class StorySticker {
  const StorySticker({
    this.id,
    required this.kind,
    required this.payload,
    required this.positionX,
    required this.positionY,
    this.poll,
  });

  /// Absent on a draft that has not been posted yet.
  final String? id;

  /// `MENTION` | `HASHTAG` | `POLL` | `LOCATION` | `TIME` | `MUSIC_PLACEHOLDER`.
  final String kind;
  final Map<String, Object?> payload;
  final double positionX;
  final double positionY;
  final StoryPollResults? poll;

  bool get isMention => kind == 'MENTION';
  bool get isPoll => kind == 'POLL';

  String? get userId => payload['userId'] as String?;
  String? get handle => payload['handle'] as String?;
  String? get question => payload['question'] as String?;
  List<String> get options =>
      (payload['options'] as List<dynamic>? ?? const []).whereType<String>().toList(growable: false);

  /// Free text for the display-only kinds (`HASHTAG`, `LOCATION`, …), whichever field the kind uses.
  String? get label => (payload['tag'] ?? payload['name'] ?? payload['text']) as String?;

  /// A mention draft. Only the id is sent — the server resolves the handle it shows.
  factory StorySticker.mention({required String userId, double positionX = 0.5, required double positionY}) =>
      StorySticker(
        kind: 'MENTION',
        payload: {'userId': userId},
        positionX: positionX,
        positionY: positionY,
      );

  /// A poll draft, trimmed as the server would. Positioned where the author placed it (`StickerLayout`).
  factory StorySticker.pollDraft({
    required String question,
    required List<String> options,
    double positionX = 0.5,
    double positionY = 0.7,
  }) =>
      StorySticker(
        kind: 'POLL',
        payload: {
          'question': question.trim(),
          'options': options.map((option) => option.trim()).toList(growable: false),
        },
        positionX: positionX,
        positionY: positionY,
      );

  StorySticker withPoll(StoryPollResults results) => StorySticker(
        id: id,
        kind: kind,
        payload: payload,
        positionX: positionX,
        positionY: positionY,
        poll: results,
      );

  factory StorySticker.fromJson(Map<String, dynamic> json) => StorySticker(
        id: json['id'] as String?,
        kind: json['kind'] as String? ?? 'MENTION',
        payload: (json['payload'] as Map<String, dynamic>?) ?? const {},
        positionX: ((json['positionX'] as num?)?.toDouble() ?? 0.5).clamp(0.0, 1.0),
        positionY: ((json['positionY'] as num?)?.toDouble() ?? 0.5).clamp(0.0, 1.0),
        poll: json['poll'] is Map<String, dynamic>
            ? StoryPollResults.fromJson(json['poll'] as Map<String, dynamic>)
            : null,
      );

  /// The create request's `StickerRequest` shape.
  Map<String, Object?> toJson() => {
        'kind': kind,
        'payload': payload,
        'positionX': positionX,
        'positionY': positionY,
      };
}

/// The rules the create screen checks before sending a sticker set. They mirror the server's
/// (`StoryStickerRules`, `StoryService.MAX_STICKERS`), which re-validates everything and is the authority.
class StoryStickerRules {
  const StoryStickerRules._();

  static const pollQuestionMax = 80;
  static const pollOptionMax = 30;
  static const pollOptionsMin = 2;
  static const pollOptionsMax = 4;
  static const maxStickers = 12;

  /// A question and 2–4 distinct, non-blank answers, lengths counted in code points like the server.
  static bool pollIsValid(String question, List<String> options) {
    final q = question.trim();
    if (q.isEmpty || q.runes.length > pollQuestionMax) return false;
    final answers = options.map((option) => option.trim()).toList();
    if (answers.length < pollOptionsMin || answers.length > pollOptionsMax) return false;
    if (answers.any((answer) => answer.isEmpty || answer.runes.length > pollOptionMax)) return false;
    return answers.map((answer) => answer.toLowerCase()).toSet().length == answers.length;
  }

  /// Where the n-th mention sits: stacked from the top, never below the poll's band.
  static double mentionY(int index) => (0.12 + index * 0.08).clamp(0.0, 0.55);
}

/// A story poll's options and, when the server shows it, the tally — `StoryPollResults`.
///
/// [counts] and [totalVotes] are present only for the author and for somebody who has voted; the server
/// decides, so the client never has to hide a tally it was sent.
class StoryPollResults {
  const StoryPollResults({
    required this.options,
    this.counts,
    this.totalVotes,
    this.viewerVote,
    required this.canVote,
  });

  final List<String> options;
  final List<int>? counts;
  final int? totalVotes;
  final int? viewerVote;
  final bool canVote;

  bool get showsResults => counts != null;

  /// Whole-number share of the vote for one option; 0 when nobody has voted.
  int percentFor(int index) {
    final total = totalVotes ?? 0;
    final list = counts;
    if (total <= 0 || list == null || index < 0 || index >= list.length) return 0;
    return (list[index] * 100 / total).round();
  }

  factory StoryPollResults.fromJson(Map<String, dynamic> json) => StoryPollResults(
        options: (json['options'] as List<dynamic>? ?? const []).whereType<String>().toList(growable: false),
        counts: (json['counts'] as List<dynamic>?)
            ?.map((count) => (count as num?)?.toInt() ?? 0)
            .toList(growable: false),
        totalVotes: (json['totalVotes'] as num?)?.toInt(),
        viewerVote: (json['viewerVote'] as num?)?.toInt(),
        canVote: json['canVote'] as bool? ?? false,
      );
}

/// One ring on a profile's highlights row — `StoryHighlightView`.
class StoryHighlight {
  const StoryHighlight({
    required this.id,
    required this.ownerId,
    required this.title,
    required this.position,
    this.audience,
    required this.storyCount,
    this.coverStoryId,
    this.coverKind,
    this.coverMedia,
    this.coverBackground,
  });

  final String id;
  final String ownerId;
  final String title;
  final int position;

  /// Owner only.
  final String? audience;
  final int storyCount;
  final String? coverStoryId;
  final String? coverKind;
  final MediaAsset? coverMedia;
  final String? coverBackground;

  factory StoryHighlight.fromJson(Map<String, dynamic> json) {
    final cover = json['cover'] as Map<String, dynamic>?;
    return StoryHighlight(
      id: json['id'] as String,
      ownerId: json['ownerId'] as String? ?? '',
      title: json['title'] as String? ?? '',
      position: (json['position'] as num?)?.toInt() ?? 0,
      audience: json['audience'] as String?,
      storyCount: (json['storyCount'] as num?)?.toInt() ?? 0,
      coverStoryId: cover?['storyId'] as String?,
      coverKind: cover?['kind'] as String?,
      coverMedia: cover?['media'] is Map<String, dynamic>
          ? MediaAsset.fromJson(cover!['media'] as Map<String, dynamic>)
          : null,
      coverBackground: cover?['background'] as String?,
    );
  }
}

/// One highlight with the stories in it the caller may see — `StoryHighlightDetail`.
class StoryHighlightDetail {
  const StoryHighlightDetail({required this.highlight, required this.stories});

  final StoryHighlight highlight;
  final List<Story> stories;

  factory StoryHighlightDetail.fromJson(Map<String, dynamic> json) => StoryHighlightDetail(
        highlight: StoryHighlight.fromJson(json['highlight'] as Map<String, dynamic>),
        stories: (json['stories'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(Story.fromJson)
            .toList(growable: false),
      );
}

/// Pure ordering helpers for the highlight manager, kept here so they can be unit tested.
class HighlightOrder {
  const HighlightOrder._();

  /// [ids] with the entry at [from] moved one step by [delta] (−1 earlier, +1 later). Out of range is a no-op.
  static List<String> move(List<String> ids, int from, int delta) {
    final to = from + delta;
    if (from < 0 || from >= ids.length || to < 0 || to >= ids.length) return List.of(ids);
    final next = List.of(ids);
    final moved = next.removeAt(from);
    next.insert(to, moved);
    return next;
  }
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
    this.reactionCount = 0,
    this.viewerReaction,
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
  /// Mutable so a poll vote can swap in the fresh tally the server returns.
  List<StorySticker> stickers;
  final String audience;
  final DateTime createdAt;
  final DateTime? expiresAt;
  final DateTime? archivedAt;
  final int viewCount;
  bool viewerHasViewed;

  /// Mutable so the viewer can apply a reaction optimistically and roll it back on failure.
  int reactionCount;
  String? viewerReaction;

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
        reactionCount: (json['reactionCount'] as num?)?.toInt() ?? 0,
        viewerReaction: json['viewerReaction'] as String?,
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
