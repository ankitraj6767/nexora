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

/// One option of a poll — the API's `PollView.Option`.
class PollOption {
  const PollOption({required this.id, required this.label, this.voteCount});

  final String id;
  final String label;

  /// Null while results are hidden from this viewer (they have not voted and the poll is open). Never a
  /// zero standing in for "not shown", so a null must not be rendered as 0%.
  final int? voteCount;

  factory PollOption.fromJson(Map<String, dynamic> json) => PollOption(
    id: json['id'] as String? ?? '',
    label: json['label'] as String? ?? '',
    voteCount: (json['voteCount'] as num?)?.toInt(),
  );
}

/// A poll attached to a post — the API's `PollView`.
///
/// Every flag that decides what the widget may show is the server's, not derived here: [resultsVisible]
/// (voted, or closed), [canVote] (open — re-voting and withdrawing are allowed until then) and [closed].
class Poll {
  const Poll({
    required this.id,
    this.question,
    required this.options,
    required this.totalVotes,
    this.closesAt,
    required this.closed,
    required this.multipleChoice,
    required this.viewerOptionIds,
    required this.resultsVisible,
    required this.canVote,
    this.confirmed = false,
  });

  final String id;
  final String? question;
  final List<PollOption> options;

  /// Distinct voters, not selections.
  final int totalVotes;
  final DateTime? closesAt;
  final bool closed;
  final bool multipleChoice;
  final Set<String> viewerOptionIds;
  final bool resultsVisible;
  final bool canVote;

  /// True only for an exact native PollView, not defaults synthesized from
  /// an omitted or damaged response.
  final bool confirmed;

  bool get viewerHasVoted => viewerOptionIds.isNotEmpty;
  bool get isClosed =>
      closed ||
      (closesAt != null && !closesAt!.isAfter(DateTime.now().toUtc()));

  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );
  static bool validId(String id) => _uuid.hasMatch(id);

  /// Actual result disclosure and voter headcount invariants. Never retain
  /// hidden per-option counts or manufacture missing counts/options.
  static Poll? exact(Object? raw) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !validId(raw['id'] as String) ||
        (raw['question'] != null && raw['question'] is! String) ||
        raw['multipleChoice'] is! bool ||
        raw['closed'] is! bool ||
        raw['totalVotes'] is! int ||
        (raw['totalVotes'] as int) < 0 ||
        raw['resultsVisible'] is! bool ||
        raw['canVote'] is! bool ||
        raw['options'] is! List ||
        raw['viewerOptionIds'] is! List) {
      return null;
    }
    final closed = raw['closed'] as bool,
        multiple = raw['multipleChoice'] as bool,
        visible = raw['resultsVisible'] as bool,
        canVote = raw['canVote'] as bool;
    final total = raw['totalVotes'] as int;
    final expiry = raw['closesAt'];
    final closesAt = expiry is String ? DateTime.tryParse(expiry) : null;
    if (expiry != null && (closesAt == null || !closesAt.isUtc)) return null;
    final selected = <String>{};
    for (final id in raw['viewerOptionIds'] as List) {
      if (id is! String || !validId(id) || !selected.add(id)) return null;
    }
    if ((!multiple && selected.length > 1) ||
        visible != (closed || selected.isNotEmpty) ||
        canVote == closed) {
      return null;
    }
    final options = <PollOption>[], ids = <String>{};
    var sum = 0;
    for (final row in raw['options'] as List) {
      if (row is! Map<String, dynamic> ||
          row['id'] is! String ||
          !validId(row['id'] as String) ||
          !ids.add(row['id'] as String) ||
          row['label'] is! String ||
          (row['label'] as String).trim().isEmpty) {
        return null;
      }
      final id = row['id'] as String, count = row['voteCount'];
      if (visible) {
        if (count is! int ||
            count < 0 ||
            count > total ||
            (selected.contains(id) && count == 0)) {
          return null;
        }
        sum += count;
      } else if (count != null) {
        return null;
      }
      options.add(
        PollOption(
          id: id,
          label: row['label'] as String,
          voteCount: count as int?,
        ),
      );
    }
    if (options.length < 2 ||
        !ids.containsAll(selected) ||
        (visible &&
            ((!multiple && sum != total) || (multiple && sum < total)))) {
      return null;
    }
    return Poll(
      id: raw['id'] as String,
      question: raw['question'] as String?,
      options: List.unmodifiable(options),
      totalVotes: total,
      closesAt: closesAt,
      closed: closed,
      multipleChoice: multiple,
      viewerOptionIds: Set.unmodifiable(selected),
      resultsVisible: visible,
      canVote: canVote,
      confirmed: true,
    );
  }

  /// A poll's immutable target and options, excluding counts, ballot and
  /// server-time state, which may change between authorized reads.
  bool sameDefinition(Poll other) {
    if (id != other.id ||
        question != other.question ||
        multipleChoice != other.multipleChoice ||
        closesAt != other.closesAt ||
        options.length != other.options.length) {
      return false;
    }
    for (var i = 0; i < options.length; i++) {
      if (options[i].id != other.options[i].id ||
          options[i].label != other.options[i].label) {
        return false;
      }
    }
    return true;
  }

  factory Poll.fromJson(Map<String, dynamic> json) =>
      exact(json) ??
      Poll(
        id: json['id'] is String ? json['id'] as String : '',
        // An invalid projection keeps only its target reference for an explicit
        // authorized refresh, never its possibly hidden counts/options.
        options: const [],
        totalVotes: 0,
        closed: false,
        multipleChoice: false,
        viewerOptionIds: const {},
        resultsVisible: false,
        canVote: false,
      );
}

/// Where a post says it was written — the API's `PostView.Location`.
///
/// A name, coordinates, or both. Coordinates are rounded server-side to three decimals, so they never say
/// more than a neighbourhood.
class PostLocation {
  const PostLocation({this.name, this.lat, this.lon});

  final String? name;
  final double? lat;
  final double? lon;

  bool get isEmpty =>
      (name == null || name!.trim().isEmpty) && (lat == null || lon == null);

  factory PostLocation.fromJson(Map<String, dynamic> json) => PostLocation(
    name: json['name'] as String?,
    lat: (json['lat'] as num?)?.toDouble(),
    lon: (json['lon'] as num?)?.toDouble(),
  );

  /// The request shape (`LocationRequest`): coordinates only ever as a pair.
  Map<String, Object?> toJson() => {
    if (name != null && name!.trim().isNotEmpty) 'name': name!.trim(),
    if (lat != null && lon != null) 'lat': lat,
    if (lat != null && lon != null) 'lon': lon,
  };
}

/// One feeling a post may carry — `GET /meta/feelings`.
///
/// [key] is what `POST /posts` accepts; the label is localised on the client by key, and [emoji] is the
/// server's default glyph.
class FeelingOption {
  const FeelingOption({
    required this.key,
    required this.emoji,
    required this.group,
    required this.sortOrder,
  });

  final String key;
  final String emoji;

  /// `POSITIVE` | `CALM` | `LOW`.
  final String group;
  final int sortOrder;

  factory FeelingOption.fromJson(Map<String, dynamic> json) => FeelingOption(
    key: json['key'] as String? ?? '',
    emoji: json['emoji'] as String? ?? '',
    group: json['group'] as String? ?? 'POSITIVE',
    sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
  );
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
    this.pendingReviewUnavailable = false,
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
    this.location,
    this.state = 'PUBLISHED',
    this.scheduledFor,
    this.linkPreview,
    this.archivedAt,
    this.communityRemovalReason,
    this.communityRemovedAt,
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

  /// Held, and no moderator can review it because the author has blocked every moderator of the community
  /// (`PostView.pendingReviewUnavailable`). Only ever true on the author's own post.
  final bool pendingReviewUnavailable;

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

  /// Legacy duplicate of [location]'s name, kept for servers that predate [location].
  final String? locationName;

  /// A key from `GET /meta/feelings`, e.g. `HAPPY`.
  final String? feeling;

  final PostLocation? location;

  /// `PUBLISHED` | `SCHEDULED` | `PENDING_APPROVAL`. Anything but published is only ever sent to its author.
  final String state;

  /// When a scheduled post will publish; null otherwise.
  final DateTime? scheduledFor;

  /// A card for the post's first link, fetched by the server after publication; null when there is no link,
  /// it has not been fetched yet, or it could not be.
  final LinkPreview? linkPreview;

  bool get isScheduled => state == 'SCHEDULED';

  /// When the author archived the post (V1060); null when it is not. Only ever sent to the author — nobody else
  /// can read an archived post at all.
  final DateTime? archivedAt;

  bool get isArchived => archivedAt != null;

  /// `PostView.communityRemoval.reason` (V1078): the post's community moderators removed it, and why —
  /// `BREAKS_RULES` | `OFF_TOPIC` | `SPAM` | `HARASSMENT` | `OTHER`. Only ever sent to the author; nobody else can
  /// read a removed post. It is also archived, and cannot be unarchived. Never names the moderator.
  final String? communityRemovalReason;

  /// When it was removed; null unless [communityRemovalReason] is set.
  final DateTime? communityRemovedAt;

  bool get isRemovedByCommunity => communityRemovalReason != null;

  /// The place name to show, from [location] or the legacy field.
  String? get placeName {
    final name = location?.name ?? locationName;
    return name == null || name.trim().isEmpty ? null : name.trim();
  }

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
    if (page != null) {
      if (page.name.trim().isNotEmpty) return page.name;
      // A server-valid name can be visual whitespace under Dart's trim.
      // Only the already-visible Page slug is a display fallback, never a
      // reconstructed personal operator identity.
      return page.slug.trim().isNotEmpty ? '@${page.slug}' : 'A page';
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
      pendingReviewUnavailable:
          json['pendingReviewUnavailable'] as bool? ?? false,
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
      originalPost: original is Map<String, dynamic>
          ? Post.fromJson(original)
          : null,
      language: json['language'] as String?,
      authorPage: json['authorPage'] is Map<String, dynamic>
          ? PostAuthorPage.fromJson(json['authorPage'] as Map<String, dynamic>)
          : null,
      location: json['location'] is Map<String, dynamic>
          ? PostLocation.fromJson(json['location'] as Map<String, dynamic>)
          : null,
      state: json['state'] as String? ?? 'PUBLISHED',
      scheduledFor: _date(json['scheduledFor']),
      linkPreview: json['linkPreview'] is Map<String, dynamic>
          ? LinkPreview.fromJson(json['linkPreview'] as Map<String, dynamic>)
          : null,
      archivedAt: _date(json['archivedAt']),
      communityRemovalReason: json['communityRemoval'] is Map<String, dynamic>
          ? (json['communityRemoval'] as Map<String, dynamic>)['reason']
                    as String? ??
                'OTHER'
          : null,
      communityRemovedAt: json['communityRemoval'] is Map<String, dynamic>
          ? _date(
              (json['communityRemoval'] as Map<String, dynamic>)['removedAt'],
            )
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
    if (pendingReviewUnavailable) 'pendingReviewUnavailable': true,
    if (feeling != null) 'feeling': feeling,
    if (placeName != null) 'locationName': placeName,
    if (linkPreview != null) 'linkPreview': linkPreview!.toJson(),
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

/// What a linked page says about itself, as fetched once by the server — the API's `PostView.LinkPreview`.
///
/// Every text field is plain text from a third party. It is rendered as text, never as markup, exactly like
/// the post body. [url] is the link as the author posted it, never the page's self-declared canonical, so a
/// card cannot claim to go somewhere it does not.
class LinkPreview {
  const LinkPreview({
    required this.url,
    this.title,
    this.description,
    this.imageUrl,
    this.siteName,
  });

  final String url;
  final String? title;
  final String? description;

  /// https only, on the linked site's own host. Not proxied, so it may be gone by the time it loads.
  final String? imageUrl;
  final String? siteName;

  /// The host to show when the page names no site.
  String get host => Uri.tryParse(url)?.host ?? url;

  /// [siteName] when the page gave one, otherwise the url's host.
  String get displaySite {
    final site = siteName?.trim();
    return site == null || site.isEmpty ? host : site;
  }

  /// Null when the server sent no usable url: a card with nowhere to go is not rendered.
  static LinkPreview? fromJson(Map<String, dynamic> json) {
    final url = json['url'];
    if (url is! String || url.trim().isEmpty) return null;
    String? text(String key) {
      final value = json[key];
      return value is String && value.trim().isNotEmpty ? value.trim() : null;
    }

    final image = text('imageUrl');
    return LinkPreview(
      url: url.trim(),
      title: text('title'),
      description: text('description'),
      // The server already restricts this to https; checked again so a card never loads plain http.
      imageUrl: image != null && image.startsWith('https://') ? image : null,
      siteName: text('siteName'),
    );
  }

  Map<String, dynamic> toJson() => {
    'url': url,
    if (title != null) 'title': title,
    if (description != null) 'description': description,
    if (imageUrl != null) 'imageUrl': imageUrl,
    if (siteName != null) 'siteName': siteName,
  };
}

/// A hashtag's header — the API's `HashtagSummary` from `GET /hashtags/{tag}`.
class HashtagSummary {
  const HashtagSummary({
    required this.tag,
    this.following,
    required this.postCount,
  });

  /// Normalised by the server: no `#`, lower-cased.
  final String tag;

  /// Null when the server did not say (an anonymous caller), which is not the same as false.
  final bool? following;

  /// Approximate: every publication that ever carried the tag, deletions not subtracted.
  final int postCount;

  factory HashtagSummary.fromJson(
    Map<String, dynamic> json, {
    required String fallbackTag,
  }) => HashtagSummary(
    tag: json['tag'] as String? ?? fallbackTag,
    following: json['following'] as bool?,
    postCount: (json['postCount'] as num?)?.toInt() ?? 0,
  );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
