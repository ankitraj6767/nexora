// Named parameters cannot be private, so the fields are assigned rather than initialised.
// ignore_for_file: prefer_initializing_formals

import 'dart:math' as math;

import 'package:flutter/widgets.dart';

import '../services/analytics_service.dart';

/// Feed impressions for analytics: which cards were actually seen, not merely built.
///
/// A card counts once it has been at least half on screen for at least a second (`EVENT_SCHEMA.md` §3.3), and is
/// recorded when it stops being visible — scrolled away, the feed left, or the app backgrounded — with how long it
/// was on screen. Each post counts once per feed list. A qualifying card goes out as a `post_impression` (the
/// hide-rate denominator) and, ten at a time, as one batched `feed_impression` (the composition measure).
///
/// Distinct from `FeedService.recordImpressions`, which tells the ranker what was *served* so it can avoid
/// repeating it. That one is an operational signal the server needs; this one is consent-gated measurement.
class FeedImpressionBatcher {
  FeedImpressionBatcher({
    required AnalyticsService analytics,
    required String Function() feedKind,
    required int Function() rankerVersion,
    Duration Function()? now,
  })  : _analytics = analytics,
        _feedKind = feedKind,
        _rankerVersion = rankerVersion,
        _now = now ?? _monotonic();

  final AnalyticsService _analytics;
  final String Function() _feedKind;
  final int Function() _rankerVersion;
  final Duration Function() _now;

  /// A monotonic clock: dwell must not jump when the wall clock is corrected.
  static Duration Function() _monotonic() {
    final stopwatch = Stopwatch()..start();
    return () => stopwatch.elapsed;
  }

  static const visibleFraction = 0.5;
  static const minimumDwell = Duration(seconds: 1);
  static const batchSize = 10;

  final Set<String> _reported = {};
  final List<(String, int, int)> _batch = [];
  final Set<_ViewportImpressionState> _trackers = {};
  bool _paused = false;

  Duration get now => _now();

  bool get paused => _paused;

  void _seen(String postId, int position, Duration dwell, bool mediaVisible) {
    if (dwell < minimumDwell || !_reported.add(postId)) return;
    final dwellMs = dwell.inMilliseconds;
    _analytics.record('post_impression', properties: {
      'postId': postId,
      'position': position,
      'feedKind': _feedKind(),
      'dwellMs': dwellMs,
      'mediaVisible': mediaVisible,
    });
    _batch.add((postId, position, dwellMs));
    if (_batch.length >= batchSize) flush();
  }

  /// Sends the batched `feed_impression` for whatever has qualified so far.
  void flush() {
    if (_batch.isEmpty) return;
    _analytics.record('feed_impression', properties: {
      'feedKind': _feedKind(),
      'rankerVersion': _rankerVersion(),
      'postIds': [for (final item in _batch) item.$1],
      'positions': [for (final item in _batch) item.$2],
      'dwellMs': [for (final item in _batch) item.$3],
    });
    _batch.clear();
  }

  /// The app went to the background: nothing on screen is being read any more.
  void pause() {
    _paused = true;
    for (final tracker in _trackers.toList()) {
      tracker._end();
    }
    flush();
  }

  /// Back in the foreground: whatever is on screen starts accruing again.
  void resume() {
    _paused = false;
    for (final tracker in _trackers.toList()) {
      tracker._check();
    }
  }
}

/// Measures how much of [child] is inside the nearest scrollable's viewport, and reports it to [batcher].
///
/// No plugin: the fraction is the overlap of this box and the viewport's box, recomputed when the scroll position
/// moves and after layout. Cheap enough for a feed — two `localToGlobal` calls per visible card per scroll frame.
class ViewportImpression extends StatefulWidget {
  const ViewportImpression({
    super.key,
    required this.batcher,
    required this.postId,
    required this.position,
    required this.mediaVisible,
    required this.child,
  });

  final FeedImpressionBatcher batcher;
  final String postId;
  final int position;
  final bool mediaVisible;
  final Widget child;

  @override
  State<ViewportImpression> createState() => _ViewportImpressionState();
}

class _ViewportImpressionState extends State<ViewportImpression> {
  ScrollPosition? _scroll;
  Duration? _visibleSince;

  @override
  void initState() {
    super.initState();
    widget.batcher._trackers.add(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final next = Scrollable.maybeOf(context)?.position;
    if (next != _scroll) {
      _scroll?.removeListener(_check);
      _scroll = next;
      _scroll?.addListener(_check);
    }
  }

  @override
  void didUpdateWidget(ViewportImpression oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.batcher != widget.batcher) {
      oldWidget.batcher._trackers.remove(this);
      widget.batcher._trackers.add(this);
    }
  }

  @override
  void dispose() {
    _end();
    _scroll?.removeListener(_check);
    widget.batcher._trackers.remove(this);
    super.dispose();
  }

  /// The fraction of this card inside the viewport, 0 when it cannot be measured.
  double _visibleFraction() {
    final box = context.findRenderObject();
    final viewport = Scrollable.maybeOf(context)?.context.findRenderObject();
    if (box is! RenderBox || viewport is! RenderBox || !box.attached || !viewport.attached) return 0;
    if (!box.hasSize || !viewport.hasSize || box.size.height <= 0) return 0;
    final top = box.localToGlobal(Offset.zero).dy;
    final bottom = top + box.size.height;
    final viewTop = viewport.localToGlobal(Offset.zero).dy;
    final viewBottom = viewTop + viewport.size.height;
    final overlap = math.max(0.0, math.min(bottom, viewBottom) - math.max(top, viewTop));
    return overlap / box.size.height;
  }

  void _check() {
    if (!mounted) return;
    if (!widget.batcher.paused && _visibleFraction() >= FeedImpressionBatcher.visibleFraction) {
      _visibleSince ??= widget.batcher.now;
    } else {
      _end();
    }
  }

  void _end() {
    final since = _visibleSince;
    if (since == null) return;
    _visibleSince = null;
    widget.batcher._seen(widget.postId, widget.position, widget.batcher.now - since, widget.mediaVisible);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
