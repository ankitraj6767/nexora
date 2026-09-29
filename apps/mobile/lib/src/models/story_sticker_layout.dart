/// Where a story sticker may sit on the frame, and how the create screen moves it.
///
/// A position is `positionX`/`positionY` in [0, 1], as the server stores it and the viewer lays it out. Every
/// sticker starts at an automatic spot — mentions stacked near the top, the poll in the lower third — and the
/// author can drag it on the preview, or move it with a screen reader's custom actions or a hardware keyboard's
/// arrow keys. Each move is clamped to the kind's safe area, so a sticker cannot be pushed under the viewer's
/// progress bar and header or its reply bar. The web composer uses the same numbers (`lib/story-stickers.ts`).
///
/// Pure, so it is tested without a widget tree.
library;

/// A sticker position as fractions of the frame.
typedef StickerPoint = ({double x, double y});

/// The rectangle a sticker's position may occupy.
class StickerSafeArea {
  const StickerSafeArea({required this.minX, required this.maxX, required this.minY, required this.maxY});

  final double minX;
  final double maxX;
  final double minY;
  final double maxY;
}

class StickerLayout {
  const StickerLayout._();

  /// One nudge, as a fraction of the frame; a "large" nudge (Shift on a keyboard) is [largeStep].
  static const step = 0.02;
  static const largeStep = 0.1;

  /// The position key of a mention: stable when other stickers are removed.
  static String mentionKey(String userId) => 'mention:$userId';

  /// The position key of the one poll.
  static const pollKey = 'poll';

  static const _mention = StickerSafeArea(minX: 0.12, maxX: 0.88, minY: 0.12, maxY: 0.88);

  /// A poll is much wider than a mention, so it is kept nearer the middle to stay whole on the frame.
  static const _poll = StickerSafeArea(minX: 0.3, maxX: 0.7, minY: 0.18, maxY: 0.82);

  static StickerSafeArea safeAreaFor(String kind) => kind == 'POLL' ? _poll : _mention;

  /// Keeps [point] inside the kind's safe area, rounded to four decimals.
  static StickerPoint clamp(String kind, StickerPoint point) {
    final area = safeAreaFor(kind);
    double fit(double value, double min, double max) =>
        value.isFinite ? value.clamp(min, max).toDouble() : (min + max) / 2;
    double round(double value) => (value * 10000).roundToDouble() / 10000;
    return (x: round(fit(point.x, area.minX, area.maxX)), y: round(fit(point.y, area.minY, area.maxY)));
  }

  /// Where a sticker starts before the author moves it.
  static StickerPoint defaultPosition(String kind, int index) => kind == 'POLL'
      ? clamp(kind, (x: 0.5, y: 0.7))
      : clamp(kind, (x: 0.5, y: (0.14 + index * 0.08).clamp(0.0, 0.55).toDouble()));

  /// [point] moved by whole steps: [dx]/[dy] of -1, 0 or 1 in physical directions (a point on the picture does not
  /// mirror in a right-to-left layout).
  static StickerPoint nudge(String kind, StickerPoint point, {int dx = 0, int dy = 0, bool large = false}) {
    final by = large ? largeStep : step;
    return clamp(kind, (x: point.x + dx * by, y: point.y + dy * by));
  }

  /// [point] moved by a drag of [deltaX]/[deltaY] logical pixels on a frame of [width] × [height].
  static StickerPoint dragged(String kind, StickerPoint point, double deltaX, double deltaY, double width,
      double height) {
    if (width <= 0 || height <= 0) return clamp(kind, point);
    return clamp(kind, (x: point.x + deltaX / width, y: point.y + deltaY / height));
  }

  /// Whole percentages from the left and the top, for what a screen reader says.
  static ({int x, int y}) percent(StickerPoint point) => (x: (point.x * 100).round(), y: (point.y * 100).round());
}
