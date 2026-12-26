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
/// Distinct from `FeedService.recordImpressions`, which tells the ranker what was actually shown so it can avoid
/// repeating it. Both signals are conservatively scoped to current consent and actual dwell.
class FeedImpressionBatcher {
  FeedImpressionBatcher({
    required AnalyticsService analytics,
    required String Function() feedKind,
    required int Function() rankerVersion,
    Duration Function()? now,
    bool Function()? isCurrent,
    void Function(String, int)? onQualified,
  }) : _analytics = analytics,
       _feedKind = feedKind,
       _rankerVersion = rankerVersion,
       _now = now ?? _monotonic(),
       _isCurrent = isCurrent ?? (() => true),
       _onQualified = onQualified;

  final AnalyticsService _analytics;
  final String Function() _feedKind;
  final int Function() _rankerVersion;
  final Duration Function() _now;
  final bool Function() _isCurrent;
  final void Function(String, int)? _onQualified;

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
  bool _retired = false;
  int? _batchEpoch;

  Duration get now => _now();

  bool get paused => _paused;

  bool get eligible =>
      !_retired && _isCurrent() && _analytics.mayCollectFeedTelemetry;
  int get consentEpoch => _analytics.feedTelemetryEpoch;

  void _syncEpoch() {
    if (_batchEpoch == consentEpoch) return;
    _batchEpoch = consentEpoch;
    _reported.clear();
    _batch.clear();
  }

  void _seen(
    String postId,
    int position,
    Duration dwell,
    bool mediaVisible,
    int epoch,
  ) {
    if (!eligible || epoch != consentEpoch) return;
    _syncEpoch();
    if (dwell < minimumDwell || !_reported.add(postId)) return;
    final dwellMs = dwell.inMilliseconds;
    _analytics.record(
      'post_impression',
      properties: {
        'postId': postId,
        'position': position,
        'feedKind': _feedKind(),
        'dwellMs': dwellMs,
        'mediaVisible': mediaVisible,
      },
    );
    _batch.add((postId, position, dwellMs));
    _onQualified?.call(postId, epoch);
    if (_batch.length >= batchSize) flush();
  }

  /// Sends the batched `feed_impression` for whatever has qualified so far.
  void flush() {
    if (!eligible || _batchEpoch != consentEpoch) {
      _batch.clear();
      return;
    }
    if (_batch.isEmpty) return;
    _analytics.record(
      'feed_impression',
      properties: {
        'feedKind': _feedKind(),
        'rankerVersion': _rankerVersion(),
        'postIds': [for (final item in _batch) item.$1],
        'positions': [for (final item in _batch) item.$2],
        'dwellMs': [for (final item in _batch) item.$3],
      },
    );
    _batch.clear();
  }

  /// Retire without flushing anything under replacement credentials.
  void retire() {
    _retired = true;
    _paused = true;
    _batch.clear();
    _reported.clear();
    for (final tracker in _trackers.toList()) {
      tracker._end();
    }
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
    if (_retired) return;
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
  int? _visibleEpoch;
  bool _routeVisible = false;

  @override
  void initState() {
    super.initState();
    widget.batcher._trackers.add(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _routeVisible =
        TickerMode.valuesOf(context).enabled && (ModalRoute.isCurrentOf(context) ?? true);
    if (!_routeVisible) _end();
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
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
    if (oldWidget.batcher != widget.batcher ||
        oldWidget.postId != widget.postId ||
        oldWidget.position != widget.position ||
        oldWidget.mediaVisible != widget.mediaVisible) {
      _end(oldWidget);
      WidgetsBinding.instance.addPostFrameCallback((_) => _check());
    }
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
    if (box is! RenderBox ||
        viewport is! RenderBox ||
        !box.attached ||
        !viewport.attached) {
      return 0;
    }
    if (!box.hasSize ||
        !viewport.hasSize ||
        box.size.height <= 0 ||
        box.size.width <= 0) {
      return 0;
    }
    final card = box.localToGlobal(Offset.zero) & box.size;
    final view = viewport.localToGlobal(Offset.zero) & viewport.size;
    final screen = Offset.zero & MediaQuery.sizeOf(context);
    final overlap = card.intersect(view).intersect(screen);
    return math.max(0.0, overlap.width) *
        math.max(0.0, overlap.height) /
        (box.size.width * box.size.height);
  }

  void _check() {
    if (!mounted) return;
    final batcher = widget.batcher;
    if (_visibleEpoch != null && _visibleEpoch != batcher.consentEpoch) _end();
    if (_routeVisible &&
        !batcher.paused &&
        batcher.eligible &&
        _visibleFraction() >= FeedImpressionBatcher.visibleFraction) {
      _visibleSince ??= batcher.now;
      _visibleEpoch ??= batcher.consentEpoch;
    } else {
      _end();
    }
  }

  void _end([ViewportImpression? previous]) {
    final since = _visibleSince, epoch = _visibleEpoch;
    _visibleSince = null;
    _visibleEpoch = null;
    final target = previous ?? widget;
    if (since == null || epoch == null) return;
    target.batcher._seen(
      target.postId,
      target.position,
      target.batcher.now - since,
      target.mediaVisible,
      epoch,
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
