import '../../models/short_video.dart';

/// Conservative evidence of playback from position samples and monotonic time.
/// Scrubbing, initial resume positions, inactive pages, and buffering are not
/// watched content. A discontinuity abandons the current contiguous segment;
/// an interrupted view may undercount, but cannot manufacture completion.
class ReelWatchProgress {
  int? _lastPosition;
  int? _lastTime;
  int? _pausedPosition;
  int _contiguousMs = 0;
  int _watchedMs = 0;
  int _durationMs = 0;
  bool _started = false;
  bool _completed = false;
  final _reported = <WatchEvent>{};

  int get watchedMs => _watchedMs;
  double get completionRatio =>
      _durationMs > 0 ? (_contiguousMs / _durationMs).clamp(0.0, 1.0) : 0;
  bool get started => _started;
  bool get completed => _completed;

  /// Explicit discontinuity, e.g. a manual seek. No position jump counts.
  void discontinuity() {
    _lastPosition = null;
    _lastTime = null;
    _contiguousMs = 0;
    _pausedPosition = null;
  }

  /// Pause/visibility/buffering gaps retain proven content, but never count
  /// the gap itself. The next active sample establishes a new baseline.
  void pause() {
    _pausedPosition ??= _lastPosition;
    _lastPosition = null;
    _lastTime = null;
  }

  List<WatchEvent> observe({
    required int positionMs,
    required int durationMs,
    required int monotonicMs,
    required bool playing,
  }) {
    if (!playing ||
        durationMs <= 0 ||
        positionMs < 0 ||
        positionMs > durationMs) {
      pause();
      return const [];
    }
    if (_durationMs != 0 && _durationMs != durationMs) discontinuity();
    _durationMs = durationMs;
    final previous = _lastPosition;
    final previousTime = _lastTime;
    _lastPosition = positionMs;
    _lastTime = monotonicMs;
    if (previous == null || previousTime == null) {
      final anchor = _pausedPosition;
      _pausedPosition = null;
      if (anchor != null && (positionMs - anchor).abs() > 120) {
        _contiguousMs = 0;
      }
      return const [];
    }
    final elapsed = monotonicMs - previousTime;
    final delta = positionMs - previous;
    if (elapsed <= 0) return const [];
    // A player loop can jump backwards. Only count replay if a previous
    // natural playback completed and both positions straddle the end.
    if (delta < 0) {
      final wrap = durationMs - previous + positionMs;
      final replay =
          _completed &&
          _contiguousMs >= durationMs * .98 &&
          previous >= durationMs * .98 &&
          positionMs <= 1000 &&
          wrap > 0 &&
          wrap <= elapsed + 120;
      _contiguousMs = 0;
      if (replay && _reported.add(WatchEvent.replay)) {
        return const [WatchEvent.replay];
      }
      return const [];
    }
    if (delta == 0) return const [];
    if (delta > elapsed + 120 || elapsed > 3000) {
      _contiguousMs = 0;
      return const [];
    }
    // Clamp the small callback jitter to real elapsed monotonic time.
    final proven = delta.clamp(0, elapsed);
    _watchedMs += proven;
    _contiguousMs += proven;
    final events = <WatchEvent>[];
    void add(WatchEvent event) {
      if (_reported.add(event)) events.add(event);
    }

    _started = true;
    add(WatchEvent.start);
    final ratio = completionRatio;
    if (ratio >= .25) add(WatchEvent.quarter);
    if (ratio >= .50) add(WatchEvent.half);
    if (ratio >= .75) add(WatchEvent.threeQuarter);
    if (ratio >= .98 && positionMs >= durationMs * .98) {
      _completed = true;
      add(WatchEvent.complete);
    }
    return events;
  }
}
