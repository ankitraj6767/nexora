import 'media.dart';

/// A span inside a post body that means something — the API's `EntityView`.
///
/// [start] and [end] are offsets into [Post.body]. Resolved by the server rather than re-parsed on the
/// client, and that is load-bearing: a mention is only a link if the server resolved it to an account
/// the *viewer* may see, so re-deriving `@name` spans locally would render links to accounts the
/// viewer has been blocked by.
class PostEntity {
  const PostEntity({
    required this.kind,
    required this.start,
    required this.end,
    required this.resolved,
    this.targetUserId,
    this.hashtag,
    this.url,
  });

  /// `MENTION` | `HASHTAG` | `LINK`.
  final String kind;
  final int start;
  final int end;
  final bool resolved;
  final String? targetUserId;
  final String? hashtag;
  final String? url;

  factory PostEntity.fromJson(Map<String, dynamic> json) => PostEntity(
        kind: json['kind'] as String? ?? 'LINK',
        start: (json['start'] as num?)?.toInt() ?? 0,
        end: (json['end'] as num?)?.toInt() ?? 0,
        resolved: json['resolved'] as bool? ?? false,
        targetUserId: json['targetUserId'] as String?,
        hashtag: json['hashtag'] as String?,
        url: json['url'] as String?,
      );
}

/// One option of a poll.
class PollOption {
  const PollOption({
    required this.id,
    required this.label,
    required this.voteCount,
    required this.viewerChose,
  });

  final String id;
  final String label;
  final int voteCount;
  final bool viewerChose;

  factory PollOption.fromJson(Map<String, dynamic> json) => PollOption(
        id: json['id'] as String? ?? json['optionId'] as String? ?? '',
        label: json['label'] as String? ?? '',
        voteCount: (json['voteCount'] as num?)?.toInt() ?? 0,
        viewerChose: json['viewerChose'] as bool? ?? false,
      );
}

/// A poll attached to a post.
class Poll {
  const Poll({
    required this.options,
    required this.totalVotes,
    this.closesAt,
    required this.multipleChoice,
    required this.viewerHasVoted,
  });

  final List<PollOption> options;
  final int totalVotes;
  final DateTime? closesAt;
  final bool multipleChoice;
  final bool viewerHasVoted;

  bool get isClosed => closesAt != null && closesAt!.isBefore(DateTime.now().toUtc());

  factory Poll.fromJson(Map<String, dynamic> json) {
    final options = (json['options'] as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(PollOption.fromJson)
        .toList(growable: false);
    return Poll(
      options: options,
      totalVotes: (json['totalVotes'] as num?)?.toInt() ??
          options.fold<int>(0, (sum, option) => sum + option.voteCount),
      closesAt: _date(json['closesAt']),
      multipleChoice: json['multipleChoice'] as bool? ?? false,
      viewerHasVoted:
          json['viewerHasVoted'] as bool? ?? options.any((option) => option.viewerChose),
    );
  }
}

/// The API's `PostView`.
///
/// Mutable where the UI updates optimistically ([reactionCount], [viewerReaction], [commentCount],
/// [viewerBookmarked], [shareCount]) and final everywhere else. That split is deliberate: it makes the
/// set of fields a screen is allowed to lie about temporarily explicit and small, so an optimistic
/// update cannot accidentally fake something security-relevant like [audience] or [isOwn].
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
    required this.kind,
    required this.media,
    required this.entities,
    this.poll,
    required this.viewerBookmarked,
    required this.canReply,
    required this.allowReshare,
    this.replySettings,
    this.locationName,
    this.feeling,
    this.originalPost,
    this.language,
    this.authorPage,
  });

  final String id;

  /// The account that wrote it — empty when a page published it.
  ///
  /// Kept as a non-nullable String for the same reason [authorHandle] is: every existing call site
  /// treats these as strings and an emptiness check is harder to forget than a null check. Read
  /// [authorPage] first, or use [bylineTitle] and [bylineRoute], which branch correctly.
  final String authorId;
  final String authorHandle;
  final String authorDisplayName;

  /// The page that published this post, or null when an account did.
  ///
  /// Exactly one of this and [authorId] is populated. The server withholds the operator's identity on a
  /// page post — which employee posted for a brand is not public — so there is no personal name to fall
  /// back to here, by design rather than by omission.
  final PostAuthorPage? authorPage;
  final String body;
  final String audience;
  int reactionCount;
  int commentCount;
  int shareCount;

  /// The viewer's own reaction key, mutated optimistically then reconciled from the API.
  String? viewerReaction;
  final bool isOwn;
  final DateTime? editedAt;
  final DateTime createdAt;
  final String? communityId;
  final bool pendingApproval;

  /// `TEXT` | `IMAGE` | `VIDEO` | `POLL` | `LINK` | `SHORT_VIDEO` | `REPOST` | `QUOTE`.
  final String kind;
  final List<MediaAsset> media;
  final List<PostEntity> entities;
  final Poll? poll;
  bool viewerBookmarked;

  /// Whether *this viewer* may comment. Server-decided, from the author's reply settings and the
  /// relationship between the two accounts — never re-derived locally.
  final bool canReply;
  final bool allowReshare;
  final String? replySettings;
  final String? locationName;
  final String? feeling;

  /// The quoted or reposted original, when [kind] is `REPOST` or `QUOTE`.
  final Post? originalPost;
  final String? language;

  bool get hasMedia => media.isNotEmpty;

  /// True when any attached asset is still being processed, so the card can say so rather than
  /// rendering a broken image.
  bool get hasPendingMedia => media.any((asset) => asset.isPending);

  bool get isRepost => kind == 'REPOST' || kind == 'QUOTE';

  /// True when a page published this post rather than an account.
  bool get isByPage => authorPage != null;

  /// What to show as the byline. Never empty.
  ///
  /// Falls through page name, display name, handle, and finally a placeholder. The placeholder is reached
  /// when the author's account is gone or the page was unpublished after posting: the server sends no
  /// identity in either case, and a blank byline reads as a rendering bug while a raw id reads as a leak.
  String get bylineTitle {
    final page = authorPage;
    if (page != null && page.name.isNotEmpty) {
      return page.name;
    }
    if (page != null) {
      return 'A page';
    }
    if (authorDisplayName.isNotEmpty) {
      return authorDisplayName;
    }
    return authorHandle.isNotEmpty ? '@$authorHandle' : 'Someone';
  }

  /// The secondary byline line, or null when the server withheld the identity.
  String? get bylineSubtitle {
    final page = authorPage;
    if (page != null) {
      return page.slug.isNotEmpty ? '@${page.slug} · Page' : 'Page';
    }
    return authorHandle.isNotEmpty ? '@$authorHandle' : null;
  }

  /// Where tapping the byline goes, or null when there is nothing to open.
  ///
  /// A page post routes to the page, never to the operator — there is no operator to route to.
  String? get bylineRoute {
    final page = authorPage;
    if (page != null) {
      return '/pages/${page.pageId}';
    }
    if (authorHandle.isNotEmpty) {
      return '/u/$authorHandle';
    }
    // Deliberately not falling back to the id: no route resolves an account by id, so a tap would land
    // on a 404 rather than doing nothing.
    return null;
  }

  /// The stable seed for an initials avatar's colour.
  String get bylineSeed => authorPage?.pageId ?? authorId;

  factory Post.fromJson(Map<String, dynamic> json) {
    final original = json['originalPost'];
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
      kind: json['kind'] as String? ?? 'TEXT',
      media: (json['media'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(MediaAsset.fromJson)
          .toList(growable: false),
      entities: (json['entities'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(PostEntity.fromJson)
          .toList(growable: false),
      poll: json['poll'] is Map<String, dynamic>
          ? Poll.fromJson(json['poll'] as Map<String, dynamic>)
          : null,
      viewerBookmarked: json['viewerBookmarked'] as bool? ?? false,
      canReply: json['canReply'] as bool? ?? false,
      allowReshare: json['allowReshare'] as bool? ?? true,
      replySettings: json['replySettings'] as String?,
      locationName: json['locationName'] as String?,
      feeling: json['feeling'] as String?,
      originalPost:
          original is Map<String, dynamic> ? Post.fromJson(original) : null,
      language: json['language'] as String?,
      authorPage: json['authorPage'] is Map<String, dynamic>
          ? PostAuthorPage.fromJson(json['authorPage'] as Map<String, dynamic>)
          : null,
    );
  }

  /// Round-trips through the offline feed cache.
  ///
  /// Only the fields the cached card renders. [authorPage] is included because a cached page post that
  /// lost its byline would render as an anonymous post rather than as the page's — the cache would be
  /// showing something different from the network, which is worse than showing nothing.
  Map<String, dynamic> toCacheJson() => {
        'id': id,
        'authorId': authorId,
        'authorHandle': authorHandle,
        'authorDisplayName': authorDisplayName,
        if (authorPage != null) 'authorPage': authorPage!.toJson(),
        'body': body,
        'audience': audience,
        'reactionCount': reactionCount,
        'commentCount': commentCount,
        'shareCount': shareCount,
        'viewerReaction': viewerReaction,
        'isOwn': isOwn,
        'createdAt': createdAt.toIso8601String(),
        'editedAt': editedAt?.toIso8601String(),
        'kind': kind,
        'viewerBookmarked': viewerBookmarked,
        'canReply': canReply,
        'allowReshare': allowReshare,
        'pendingApproval': pendingApproval,
      };
}

/// The page a post was published as — the API's `PostView.AuthorPage`.
///
/// Carries no owner and no operator. The server does not send which account published for the page, so
/// there is nothing here for a client to accidentally display.
class PostAuthorPage {
  const PostAuthorPage({
    required this.pageId,
    required this.slug,
    required this.name,
    required this.verified,
    this.avatarMediaId,
  });

  final String pageId;
  final String slug;
  final String name;

  /// Whether the page carries a verification badge. Rendered beside the name.
  final bool verified;
  final String? avatarMediaId;

  factory PostAuthorPage.fromJson(Map<String, dynamic> json) => PostAuthorPage(
        pageId: json['pageId'] as String? ?? '',
        slug: json['slug'] as String? ?? '',
        name: json['name'] as String? ?? '',
        verified: json['verified'] as bool? ?? false,
        avatarMediaId: json['avatarMediaId'] as String?,
      );

  Map<String, dynamic> toJson() => {
        'pageId': pageId,
        'slug': slug,
        'name': name,
        'verified': verified,
        if (avatarMediaId != null) 'avatarMediaId': avatarMediaId,
      };
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
