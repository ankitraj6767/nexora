/// A native player's actual position witness, not a screen-progress timer.
/// Only plausible, monotonic positive playback intervals while visible and
/// not buffering count. A seek, unknown gap, or endpoint alone cannot turn
/// into a full watched segment.
class StoryPlaybackEvidence {
  static const _maximumDelta = Duration(seconds: 2);
  static const _clockTolerance = Duration(milliseconds: 100);

  Duration? _duration, _lastPosition, _lastElapsed, _resumePosition;
  Duration _watched = Duration.zero;
  bool _discontinuous = false, _started = false;

  Duration get watched => _watched;
  bool get hasPlayback => _started;

  /// Called as soon as the viewer is obscured/paused. No subsequent delta may
  /// bridge the unseen interval, even when the native player reports a jump.
  void suspend() {
    if (_lastPosition != null) _resumePosition = _lastPosition;
    _lastPosition = null;
    _lastElapsed = null;
  }

  /// Returns true only for a newly measured positive visible playback delta.
  bool observe({
    required Duration position,
    required Duration duration,
    required Duration elapsed,
    required bool visible,
    required bool playing,
    required bool buffering,
  }) {
    if (duration <= Duration.zero ||
        position < Duration.zero ||
        elapsed < Duration.zero) {
      _discontinuous = true;
      suspend();
      return false;
    }
    if (_duration != null && _duration != duration) _discontinuous = true;
    _duration = duration;
    final end = position >= duration;
    if (!visible || buffering || (!playing && !end)) {
      suspend();
      return false;
    }
    // Native position may round slightly past the end. Count no more than
    // the actual duration, and require real preceding playing evidence.
    final current = end ? duration : position;
    final before = _lastPosition, at = _lastElapsed;
    if (before == null || at == null) {
      // A hidden seek/restart is not evidence of continuous coverage. An
      // unchanged actual pause position is the only safe resume baseline.
      if (_resumePosition != null && current != _resumePosition) {
        _discontinuous = true;
      }
      _resumePosition = null;
      _lastPosition = current;
      _lastElapsed = elapsed;
      return false;
    }
    final delta = current - before, wall = elapsed - at;
    if (delta == Duration.zero) {
      return false; // keep the last positive/baseline clock
    }
    _lastPosition = current;
    _lastElapsed = elapsed;
    if (!playing && !_started) return false;
    if (delta < Duration.zero ||
        wall < Duration.zero ||
        delta > _maximumDelta ||
        delta > wall + _clockTolerance ||
        (delta > Duration.zero && wall == Duration.zero)) {
      _discontinuous = true;
      return false;
    }

    _watched += delta;
    _started = true;
    return true;
  }

  /// Must be called only for the native player's real end callback, not a
  /// progress fraction or a user tap. Full measured coverage is required;
  /// partial/seeked/hidden/stalled playback remains incomplete.
  bool completeAtNativeEnd() {
    final duration = _duration, last = _lastPosition;
    return _started &&
        !_discontinuous &&
        duration != null &&
        last != null &&
        last >= duration &&
        _watched >= duration;
  }
}
