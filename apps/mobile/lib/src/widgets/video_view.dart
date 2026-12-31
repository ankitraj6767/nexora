import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/media.dart';
import '../services/services.dart';
import 'captions.dart';
import 'ephemeral_media_image.dart';

/// Why a video cannot be shown. Kept as a value rather than text because it can be decided before a
/// [BuildContext] is usable (from [State.initState]); the build method maps it to localised text.
enum _VideoError { processing, unplayable }

/// Plays one video asset from its HLS master playlist.
///
/// The poster is shown until the first frame is ready, so the switch from still to motion does not flash
/// black. Tapping toggles play/pause; the control is announced to screen readers as such.
///
/// The playlist URL is signed and expires with the asset view, which is why the player is given the URL
/// from the freshly fetched asset every time rather than one cached from earlier.
///
/// Under data saver (`Services.dataSaver`) nothing is fetched until somebody asks: no autoplay, no player
/// initialised ahead of time, only the poster and a play button. A tap starts the lowest HLS rung
/// ([MediaAsset.dataSaverPlaybackUrl]) rather than the adaptive master.
///
/// With an [analyticsItemId] the player records `video_started` (whether it autoplayed), the 25/50/75 % marks,
/// `video_completed` and `video_replayed` through the consent-gated analytics queue.
class AssetVideoPlayer extends StatefulWidget {
  const AssetVideoPlayer({
    super.key,
    required this.asset,
    this.autoplay = true,
    this.looping = false,
    this.muted = false,
    this.fit = BoxFit.contain,
    this.onCompleted,
    this.interactive = true,
    this.analyticsItemId,
    this.onStarted,
    this.onPlaybackEvidence,
    this.ephemeralPoster = false,
  });

  final MediaAsset asset;
  final bool autoplay;
  final bool looping;
  final bool muted;
  final BoxFit fit;
  final bool ephemeralPoster;

  /// Fired once when playback reaches the end (not when looping).
  final VoidCallback? onCompleted;

  /// False where the surrounding screen owns taps — the story viewer's next/previous zones — so the
  /// player neither toggles nor scrubs and simply plays. A non-interactive player also offers no caption
  /// menu, since it has nowhere to put one that the surrounding screen does not own.
  final bool interactive;

  /// The id video analytics are keyed by — the story's or the post media's. Null records nothing.
  final String? analyticsItemId;

  /// Fired when playback first starts — at once for autoplay, or on the tap that starts a data-saver video —
  /// so a surrounding timer (the story progress bar) can wait for it.
  final VoidCallback? onStarted;

  /// Optional scoped consumer of the player's real initialized position.
  /// The caller owns its own visible/consent evidence and completion policy.
  final ValueChanged<VideoPlayerValue>? onPlaybackEvidence;

  @override
  State<AssetVideoPlayer> createState() => _AssetVideoPlayerState();
}

class _AssetVideoPlayerState extends State<AssetVideoPlayer> {
  VideoPlayerController? _player;
  _VideoError? _error;
  bool _completed = false;
  VideoCaptions? _captions;

  /// Data saver held the player back: poster only until the play button is pressed.
  bool _deferred = false;
  bool _saveData = false;

  // Video analytics bookkeeping.
  bool _started = false;
  bool _autoplayed = false;
  final Set<int> _marks = {};
  bool _loopCompleted = false;
  int _completions = 0;
  int _replays = 0;
  Duration _lastPosition = Duration.zero;
  int _watchedMs = 0;

  @override
  void initState() {
    super.initState();
    _setUp();
  }

  @override
  void didUpdateWidget(AssetVideoPlayer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.autoplay != widget.autoplay) {
      widget.autoplay ? _player?.play() : _player?.pause();
    }
  }

  @override
  void dispose() {
    _player?.removeListener(_onTick);
    _player?.dispose();
    super.dispose();
  }

  Future<void> _setUp() async {
    final services = NexoraScope.of(context);
    if (widget.asset.captions.isNotEmpty) {
      _captions = VideoCaptions(
        media: services.media,
        tracks: widget.asset.captions,
      );
    }
    _saveData = services.dataSaver.active;
    if (_saveData && widget.asset.playbackUrl != null) {
      // No preload and no autoplay: the poster is all that is downloaded until somebody presses play.
      setState(() => _deferred = true);
      return;
    }
    await _startPlayer(autoplay: widget.autoplay);
  }

  /// The play button on a data-saver poster.
  Future<void> _startDeferred() async {
    setState(() => _deferred = false);
    await _startPlayer(autoplay: true);
  }

  Future<void> _startPlayer({required bool autoplay}) async {
    final url = _saveData
        ? widget.asset.dataSaverPlaybackUrl
        : widget.asset.playbackUrl;
    if (url == null) {
      setState(() {
        _error = widget.asset.isPending
            ? _VideoError.processing
            : _VideoError.unplayable;
      });
      return;
    }
    final player = VideoPlayerController.networkUrl(
      Uri.parse(url),
      formatHint: VideoFormat.hls,
    );
    _player = player;
    try {
      await player.initialize();
      await player.setLooping(widget.looping);
      if (widget.muted) await player.setVolume(0);
      player.addListener(_onTick);
      if (!mounted) return;
      setState(() {});
      if (autoplay && widget.autoplay) {
        _autoplayed = !_saveData;
        await player.play();
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = _VideoError.unplayable);
    }
  }

  void _onTick() {
    final value = _player?.value;
    if (value != null && value.isInitialized) {
      if (mounted) widget.onPlaybackEvidence?.call(value);
      _trackPlayback(value);
    }
    if (value == null || !value.isInitialized || widget.looping || _completed) {
      return;
    }
    if (value.duration > Duration.zero && value.position >= value.duration) {
      _completed = true;
      widget.onCompleted?.call();
    }
    // Repaint the play/pause overlay when the state flips.
    if (mounted) setState(() {});
  }

  /// Start, quartile marks, completion and replays, from the player's own position.
  void _trackPlayback(VideoPlayerValue value) {
    final itemId = widget.analyticsItemId;
    final services = NexoraScope.of(context);
    if (value.isPlaying && !_started) {
      _started = true;
      widget.onStarted?.call();
      if (itemId != null) {
        services.analytics.record(
          'video_started',
          properties: {
            'itemId': itemId,
            'autoplay': _autoplayed,
            'isMetered': services.network.isMetered,
          },
        );
      }
    }
    if (itemId == null) return;
    final analytics = services.analytics;
    final position = value.position;
    final delta = position - _lastPosition;
    if (delta > Duration.zero && delta < const Duration(seconds: 2)) {
      _watchedMs += delta.inMilliseconds;
    }
    if (_loopCompleted &&
        position < _lastPosition &&
        position < const Duration(seconds: 1)) {
      // Wrapped around, or restarted after the end: a replay, with fresh marks.
      _loopCompleted = false;
      _marks.clear();
      _replays += 1;
      analytics.record(
        'video_replayed',
        properties: {'itemId': itemId, 'replayIndex': _replays},
      );
    }
    _lastPosition = position;
    final total = value.duration.inMilliseconds;
    if (total <= 0) return;
    final fraction = position.inMilliseconds / total;
    for (final (mark, name) in const [
      (25, 'video_25_percent'),
      (50, 'video_50_percent'),
      (75, 'video_75_percent'),
    ]) {
      if (fraction * 100 >= mark && _marks.add(mark)) {
        analytics.record(
          name,
          properties: {'itemId': itemId, 'watchedMs': _watchedMs},
        );
      }
    }
    if (fraction >= 0.98 && !_loopCompleted) {
      _loopCompleted = true;
      analytics.record(
        'video_completed',
        properties: {
          'itemId': itemId,
          'watchedMs': _watchedMs,
          'loopCount': _completions,
        },
      );
      _completions += 1;
    }
  }

  void _toggle() {
    final player = _player;
    if (player == null || !player.value.isInitialized) return;
    if (player.value.isPlaying) {
      player.pause();
    } else {
      if (player.value.position >= player.value.duration) {
        player.seekTo(Duration.zero);
      }
      player.play();
    }
    setState(() {});
  }

  Widget _posterImage(String url) => widget.ephemeralPoster
      ? EphemeralMediaImage(url: url, fit: widget.fit)
      : CachedNetworkImage(imageUrl: url, fit: widget.fit);

  @override
  Widget build(BuildContext context) {
    final player = _player;
    final ready = player != null && player.value.isInitialized;
    final poster = widget.asset.poster?.url;
    final l10n = L10n.of(context);

    final error = _error;
    if (error != null) {
      return Stack(
        fit: StackFit.expand,
        children: [
          if (poster != null) _posterImage(poster),
          Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: Colors.black54,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(switch (error) {
                _VideoError.processing => l10n.reelViewerProcessing,
                _VideoError.unplayable => l10n.reelViewerUnplayable,
              }, style: const TextStyle(color: Colors.white, fontSize: 13)),
            ),
          ),
        ],
      );
    }

    if (_deferred) {
      return Semantics(
        label: widget.asset.altText?.isNotEmpty == true
            ? widget.asset.altText
            : l10n.composerVideoLabel,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (poster != null)
              _posterImage(poster)
            else
              const ColoredBox(color: Colors.black),
            Center(
              child: FilledButton.icon(
                onPressed: _startDeferred,
                icon: const Icon(Icons.play_arrow),
                label: Text(l10n.dataSaverTapToPlay),
              ),
            ),
          ],
        ),
      );
    }

    final playing = ready && player.value.isPlaying;
    final captions = _captions;
    if (!widget.interactive) {
      return Semantics(
        label: widget.asset.altText?.isNotEmpty == true
            ? widget.asset.altText
            : l10n.composerVideoLabel,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (!ready && poster != null)
              _posterImage(poster)
            else if (!ready)
              const ColoredBox(color: Colors.black),
            if (ready)
              FittedBox(
                fit: widget.fit,
                clipBehavior: Clip.hardEdge,
                child: SizedBox(
                  width: player.value.size.width,
                  height: player.value.size.height,
                  child: VideoPlayer(player),
                ),
              ),
          ],
        ),
      );
    }
    return Semantics(
      label: widget.asset.altText?.isNotEmpty == true
          ? widget.asset.altText
          : l10n.composerVideoLabel,
      button: true,
      hint: playing ? l10n.videoPlayerHintPause : l10n.videoPlayerHintPlay,
      child: GestureDetector(
        onTap: _toggle,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (!ready && poster != null)
              _posterImage(poster)
            else if (!ready)
              const ColoredBox(color: Colors.black),
            if (ready)
              FittedBox(
                fit: widget.fit,
                clipBehavior: Clip.hardEdge,
                child: SizedBox(
                  width: player.value.size.width,
                  height: player.value.size.height,
                  child: VideoPlayer(player),
                ),
              ),
            if (!ready)
              const Center(
                child: CircularProgressIndicator(color: Colors.white38),
              ),
            if (ready && !playing)
              const Center(
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: Colors.black45,
                    shape: BoxShape.circle,
                  ),
                  child: Padding(
                    padding: EdgeInsets.all(12),
                    child: Icon(
                      Icons.play_arrow,
                      color: Colors.white,
                      size: 36,
                    ),
                  ),
                ),
              ),
            if (ready && _captions?.selected != null)
              CaptionOverlay(player: player),
            if (ready)
              Align(
                alignment: Alignment.bottomCenter,
                child: VideoProgressIndicator(player, allowScrubbing: true),
              ),
            if (ready && captions != null)
              PositionedDirectional(
                top: 8,
                end: 8,
                child: SafeArea(
                  child: CaptionsButton(
                    on: captions.selected != null,
                    loading: captions.loading,
                    onPressed: () => captions.choose(
                      context,
                      player,
                      onChanged: () {
                        if (mounted) setState(() {});
                      },
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
