// Presentation helpers, pure and null-tolerant. A screen that receives a malformed value degrades to
// something readable rather than crashing a build.

/// A compact count: 1234 -> "1.2K", 1_500_000 -> "1.5M". Negative values clamp to 0.
String compactCount(int? value) {
  if (value == null) return '—';
  final n = value < 0 ? 0 : value;
  if (n < 1000) return '$n';
  if (n < 1000000) {
    final v = n / 1000;
    return '${_trim(v)}K';
  }
  if (n < 1000000000) {
    final v = n / 1000000;
    return '${_trim(v)}M';
  }
  final v = n / 1000000000;
  return '${_trim(v)}B';
}

String _trim(double v) {
  final s = v.toStringAsFixed(1);
  return s.endsWith('.0') ? s.substring(0, s.length - 2) : s;
}

/// A relative time: "now", "3m", "5h", "2d", then a short date beyond a week.
String relativeTime(DateTime? when) {
  if (when == null) return '';
  final diff = DateTime.now().difference(when);
  if (diff.isNegative) return 'now';
  if (diff.inSeconds < 45) return 'now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m';
  if (diff.inHours < 24) return '${diff.inHours}h';
  if (diff.inDays < 7) return '${diff.inDays}d';
  return shortDate(when);
}

const _months = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/// "31 Aug 2026".
String shortDate(DateTime? when) {
  if (when == null) return '';
  final month = _months[when.month - 1];
  return '${when.day} $month ${when.year}';
}

/// A friendly label for a post audience value.
String audienceLabel(String audience) {
  switch (audience) {
    case 'PUBLIC':
      return 'Public';
    case 'FOLLOWERS':
      return 'Followers';
    case 'FRIENDS':
      return 'Friends';
    case 'CLOSE_FRIENDS':
      return 'Close friends';
    case 'PRIVATE':
      return 'Only me';
    case 'CUSTOM':
      return 'Custom';
    default:
      return audience;
  }
}

/// The zone an event should be labelled with, as a fixed UTC offset at the event's own start: `+05:30`, `-07:00`.
///
/// Dart exposes no IANA zone id — `DateTime.timeZoneName` is an abbreviation such as `IST` or `PDT`, which
/// `ZoneId.of` on the server refuses, so sending it made every event created from the app fail with a 400. An offset
/// taken at the start instant is exact for that moment (including daylight saving), is accepted by `ZoneId.of`, and
/// renders correctly through `Intl` on the web. What it cannot do is follow a DST change *between* the start and a
/// later reschedule, which is why an edit that moves the time sends a fresh one.
String eventZoneOffset(DateTime localStart) {
  final offset = localStart.toLocal().timeZoneOffset;
  final sign = offset.isNegative ? '-' : '+';
  final minutes = offset.inMinutes.abs();
  final hh = (minutes ~/ 60).toString().padLeft(2, '0');
  final mm = (minutes % 60).toString().padLeft(2, '0');
  return '$sign$hh:$mm';
}
