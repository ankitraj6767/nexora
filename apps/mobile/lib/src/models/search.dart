/// One search hit — the API's polymorphic `SearchResultView`.
///
/// One type with a [kind] discriminator rather than a sealed hierarchy, because the universal search
/// endpoint returns a mixed list and the client's job is to route each hit to a destination. A sealed
/// class would force an exhaustive switch on a set the server is allowed to extend, which would make
/// adding a searchable entity a breaking client change.
///
/// The index is a **candidate set, not an authorization decision**: the same index row is invisible to a
/// stranger and visible to a friend, and the privacy gate runs at read time. So a client must not cache
/// results across accounts, and must not treat a previously-seen hit as still visible.
class SearchResult {
  const SearchResult({
    required this.kind,
    required this.id,
    required this.title,
    this.subtitle,
    this.handle,
    this.avatarMediaId,
    this.snippet,
    required this.verified,
    this.score,
    this.memberCount,
    this.followerCount,
    this.slug,
  });

  /// `USER` | `POST` | `HASHTAG` | `COMMUNITY` | `PAGE` | `EVENT` | `SHORT_VIDEO`.
  final String kind;
  final String id;
  final String title;
  final String? subtitle;
  final String? handle;
  final String? avatarMediaId;

  /// A matched excerpt for a post hit.
  final String? snippet;
  final bool verified;
  final double? score;
  final int? memberCount;
  final int? followerCount;
  final String? slug;

  factory SearchResult.fromJson(Map<String, dynamic> json) {
    final kind = (json['kind'] ?? json['type'] ?? 'USER') as String;
    // The projections differ per kind, so the title is resolved from whichever field that kind
    // populates rather than requiring the server to duplicate a `title` onto all of them.
    final title = (json['title'] ??
            json['displayName'] ??
            json['name'] ??
            (json['hashtag'] != null ? '#${json['hashtag']}' : null) ??
            json['handle'] ??
            '') as String;
    return SearchResult(
      kind: kind,
      id: (json['id'] ?? json['userId'] ?? json['targetId'] ?? '') as String,
      title: title,
      subtitle: json['subtitle'] as String? ?? json['description'] as String?,
      handle: json['handle'] as String?,
      avatarMediaId: json['avatarMediaId'] as String?,
      snippet: json['snippet'] as String? ?? json['body'] as String?,
      verified: json['verified'] as bool? ?? false,
      score: (json['score'] as num?)?.toDouble(),
      memberCount: (json['memberCount'] as num?)?.toInt(),
      followerCount: (json['followerCount'] as num?)?.toInt(),
      slug: json['slug'] as String?,
    );
  }
}

/// The universal search answer.
///
/// [degraded] is the field that matters operationally: when the search backend is unhealthy the server
/// answers with what it can and says so, rather than failing the request (brief §50 — search failing
/// must not take the rest of the product with it). The UI has to surface that, otherwise a partial
/// result set reads as "there is nothing".
class SearchResponse {
  const SearchResponse({
    required this.results,
    required this.degraded,
    required this.hasMore,
    this.nextCursor,
  });

  final List<SearchResult> results;
  final bool degraded;
  final bool hasMore;
  final String? nextCursor;

  factory SearchResponse.fromJson(Map<String, dynamic> json) => SearchResponse(
        results: (json['results'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(SearchResult.fromJson)
            .toList(growable: false),
        degraded: json['degraded'] as bool? ?? false,
        hasMore: json['hasMore'] as bool? ?? false,
        nextCursor: json['nextCursor'] as String?,
      );
}

/// A trending term.
///
/// Counted by distinct **author**, from hashtag usage in public posts — deliberately not from search
/// queries, because the query log is hashed and carries no actor. So gaming the list costs accounts
/// rather than effort.
class TrendingTerm {
  const TrendingTerm({required this.term, required this.volume, this.computedAt});

  final String term;
  final int volume;
  final DateTime? computedAt;

  factory TrendingTerm.fromJson(Map<String, dynamic> json) => TrendingTerm(
        term: json['term'] as String? ?? '',
        volume: (json['volume'] as num?)?.toInt() ?? 0,
        computedAt: _date(json['computedAt']),
      );
}

/// A recommendation candidate — the API's `RecommendationView`.
///
/// There is no model behind this: every score is a weighted sum of graph facts, and the server says so.
/// [reasonCode] is what makes the suggestion explainable ("two mutual friends"), and [explainable] is
/// whether it may be shown — a reason derived from something the viewer should not learn about is
/// withheld rather than paraphrased.
class Recommendation {
  const Recommendation({
    required this.domain,
    required this.candidateId,
    required this.score,
    this.reasonCode,
    this.reasonDetail,
    required this.explainable,
  });

  /// `PEOPLE` | `CREATORS` | `COMMUNITIES` | `SHORT_VIDEOS`.
  final String domain;
  final String candidateId;
  final double score;
  final String? reasonCode;
  final int? reasonDetail;
  final bool explainable;

  /// A human sentence for the reason, or null when there is nothing showable.
  String? get reason {
    if (!explainable || reasonCode == null) return null;
    final n = reasonDetail ?? 0;
    switch (reasonCode) {
      case 'MUTUAL_FRIENDS':
        return n == 1 ? '1 mutual friend' : '$n mutual friends';
      case 'MUTUAL_FOLLOWS':
        return n == 1 ? 'Followed by 1 person you follow' : 'Followed by $n people you follow';
      case 'SHARED_COMMUNITY':
        return n == 1 ? 'In 1 community you are in' : 'In $n communities you are in';
      case 'SHARED_INTEREST':
        return 'Shares your interests';
      case 'POPULAR_NEARBY':
        return 'Popular with people like you';
      case 'NEW_TO_NEXORA':
        return 'New here';
      default:
        return null;
    }
  }

  factory Recommendation.fromJson(Map<String, dynamic> json) => Recommendation(
        domain: json['domain'] as String? ?? 'PEOPLE',
        candidateId: json['candidateId'] as String? ?? '',
        score: (json['score'] as num?)?.toDouble() ?? 0,
        reasonCode: json['reasonCode'] as String?,
        reasonDetail: (json['reasonDetail'] as num?)?.toInt(),
        explainable: json['explainable'] as bool? ?? false,
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
