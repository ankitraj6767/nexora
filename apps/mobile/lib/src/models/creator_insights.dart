/// Exact, aggregate-only native Creator Studio receipt semantics. All dates
/// are UTC calendar days, and the window includes both endpoints.
enum CreatorInsightsPeriod {
  seven(7),
  thirty(30),
  ninety(90);

  const CreatorInsightsPeriod(this.days);
  final int days;
}

const _safeMax = 9007199254740991;
const _coverageMax = 500;
const _invalid = FormatException('Unconfirmed creator insights receipt');
final _datePattern = RegExp(r'^\d{4}-\d{2}-\d{2}$');

Map<String, dynamic> _object(Object? raw) {
  if (raw is! Map<String, dynamic>) throw _invalid;
  return raw;
}

int _count(Object? raw) {
  if (raw is! int || raw < 0 || raw > _safeMax) throw _invalid;
  return raw;
}

int _safeSigned(int value) {
  if (value < -_safeMax || value > _safeMax) throw _invalid;
  return value;
}

DateTime _date(Object? raw) {
  if (raw is! String || !_datePattern.hasMatch(raw)) throw _invalid;
  final parsed = DateTime.tryParse('${raw}T00:00:00Z');
  if (parsed == null || parsed.toIso8601String().substring(0, 10) != raw) {
    throw _invalid;
  }
  return parsed;
}

({DateTime from, DateTime to, List<Object?> rows}) _window(
  Map<String, dynamic> raw,
  CreatorInsightsPeriod period,
) {
  final from = _date(raw['from']), to = _date(raw['to']);
  final rows = raw['days'];
  if (to.difference(from).inDays != period.days - 1 ||
      rows is! List ||
      rows.length != period.days) {
    throw _invalid;
  }
  return (from: from, to: to, rows: List<Object?>.from(rows));
}

class CreatorFollowerDay {
  const CreatorFollowerDay({
    required this.date,
    required this.gained,
    required this.lost,
    required this.net,
    required this.total,
  });
  final DateTime date;
  final int gained, lost, net;

  /// Unknown reconstructed history is not zero.
  final int? total;
}

class CreatorFollowerSeries {
  const CreatorFollowerSeries({
    required this.from,
    required this.to,
    required this.followers,
    required this.gained,
    required this.lost,
    required this.days,
  });
  final DateTime from, to;
  final int followers, gained, lost;
  int get net => gained - lost;
  final List<CreatorFollowerDay> days;

  factory CreatorFollowerSeries.checked(
    Object? raw,
    CreatorInsightsPeriod period,
  ) {
    final object = _object(raw), window = _window(object, period);
    final followers = _count(object['followers']);
    final points = <CreatorFollowerDay>[];
    var gains = 0, losses = 0;
    for (var i = 0; i < window.rows.length; i++) {
      final row = _object(window.rows[i]);
      final expected = window.from.add(Duration(days: i));
      final date = _date(row['date']);
      final gained = _count(row['gained']), lost = _count(row['lost']);
      if (date != expected ||
          row['net'] is! int ||
          row['net'] != gained - lost) {
        throw _invalid;
      }
      gains = _count(gains + gained);
      losses = _count(losses + lost);
      points.add(
        CreatorFollowerDay(
          date: date,
          gained: gained,
          lost: lost,
          net: gained - lost,
          total: row['total'] == null ? null : _count(row['total']),
        ),
      );
    }
    // The native history is reconstructed backwards from today's live count.
    // Once reconstruction is impossible, every earlier total must stay absent.
    var running = followers, reconstructable = true;
    for (final point in points.reversed) {
      reconstructable = reconstructable && running >= 0;
      if (reconstructable ? point.total != running : point.total != null) {
        throw _invalid;
      }
      running = _safeSigned(running - point.net);
    }
    return CreatorFollowerSeries(
      from: window.from,
      to: window.to,
      followers: followers,
      gained: gains,
      lost: losses,
      days: List.unmodifiable(points),
    );
  }
}

class CreatorEngagementCounts {
  const CreatorEngagementCounts({
    required this.reactions,
    required this.comments,
    required this.shares,
    required this.impressions,
  });
  final int reactions, comments, shares, impressions;

  factory CreatorEngagementCounts.checked(Map<String, dynamic> raw) =>
      CreatorEngagementCounts(
        reactions: _count(raw['reactions']),
        comments: _count(raw['comments']),
        shares: _count(raw['shares']),
        impressions: _count(raw['impressions']),
      );

  CreatorEngagementCounts plus(CreatorEngagementCounts other) =>
      CreatorEngagementCounts(
        reactions: _count(reactions + other.reactions),
        comments: _count(comments + other.comments),
        shares: _count(shares + other.shares),
        impressions: _count(impressions + other.impressions),
      );

  bool matches(CreatorEngagementCounts other) =>
      reactions == other.reactions &&
      comments == other.comments &&
      shares == other.shares &&
      impressions == other.impressions;
}

class CreatorEngagementDay {
  const CreatorEngagementDay(this.date, this.counts);
  final DateTime date;
  final CreatorEngagementCounts counts;
}

class CreatorEngagementSeries {
  const CreatorEngagementSeries({
    required this.from,
    required this.to,
    required this.postsCovered,
    required this.postsTruncated,
    required this.totals,
    required this.days,
  });
  final DateTime from, to;
  final int postsCovered;
  final bool postsTruncated;
  final CreatorEngagementCounts totals;
  final List<CreatorEngagementDay> days;

  factory CreatorEngagementSeries.checked(
    Object? raw,
    CreatorInsightsPeriod period,
  ) {
    final object = _object(raw), window = _window(object, period);
    final covered = _count(object['postsCovered']);
    if (covered > _coverageMax ||
        object['postsTruncated'] is! bool ||
        object['postsTruncated'] != (covered == _coverageMax)) {
      throw _invalid;
    }
    final totalsObject = _object(object['totals']);
    if (totalsObject['date'] != null) throw _invalid;
    final totals = CreatorEngagementCounts.checked(totalsObject);
    var sum = const CreatorEngagementCounts(
      reactions: 0,
      comments: 0,
      shares: 0,
      impressions: 0,
    );
    final points = <CreatorEngagementDay>[];
    for (var i = 0; i < window.rows.length; i++) {
      final row = _object(window.rows[i]);
      final date = _date(row['date']);
      if (date != window.from.add(Duration(days: i))) throw _invalid;
      final counts = CreatorEngagementCounts.checked(row);
      sum = sum.plus(counts);
      points.add(CreatorEngagementDay(date, counts));
    }
    if (!sum.matches(totals)) throw _invalid;
    return CreatorEngagementSeries(
      from: window.from,
      to: window.to,
      postsCovered: covered,
      postsTruncated: covered == _coverageMax,
      totals: totals,
      days: List.unmodifiable(points),
    );
  }
}
