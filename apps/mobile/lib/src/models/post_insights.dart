/// One post's numbers for its author — `GET /posts/{postId}/insights` (`PostInsightsService.Insights`).
///
/// Every figure is a total since publication, not a window. [uniqueViewers] is an estimate (a HyperLogLog
/// sketch, ±3% at large counts) and never names anybody; [impressions] excludes the author's own views and
/// counts a viewer at most once per seven days.
class PostInsights {
  const PostInsights({
    this.postId,
    required this.reactions,
    required this.comments,
    required this.shares,
    required this.reposts,
    required this.quotes,
    required this.impressions,
    required this.uniqueViewers,
    this.asOf,
  });

  final String? postId;
  final int reactions;
  final int comments;

  /// The post's maintained share counter (reposts plus quotes).
  final int shares;
  final int reposts;
  final int quotes;
  final int impressions;

  /// Estimated distinct accounts among [impressions].
  final int uniqueViewers;

  /// When the server read these.
  final DateTime? asOf;

  factory PostInsights.fromJson(Map<String, dynamic> json) => PostInsights(
        postId: json['postId'] as String?,
        reactions: _count(json['reactions']),
        comments: _count(json['comments']),
        shares: _count(json['shares']),
        reposts: _count(json['reposts']),
        quotes: _count(json['quotes']),
        impressions: _count(json['impressions']),
        uniqueViewers: _count(json['uniqueViewers']),
        asOf: json['asOf'] is String ? DateTime.tryParse(json['asOf'] as String) : null,
      );

  static int _count(Object? value) => (value as num?)?.toInt() ?? 0;
}
