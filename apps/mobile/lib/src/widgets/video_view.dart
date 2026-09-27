import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/media.dart';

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
  });

  final MediaAsset asset;
  final bool autoplay;
  final bool looping;
  final bool muted;
  final BoxFit fit;

  /// Fired once when playback reaches the end (not when looping).
  final VoidCallback? onCompleted;

  /// False where the surrounding screen owns taps — the story viewer's next/previous zones — so the
  /// player neither toggles nor scrubs and simply plays.
  final bool interactive;

  @override
  State<AssetVideoPlayer> createState() => _AssetVideoPlayerState();
}

class _AssetVideoPlayerState extends State<AssetVideoPlayer> {
  VideoPlayerController? _player;
  _VideoError? _error;
  bool _completed = false;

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
    final url = widget.asset.playbackUrl;
    if (url == null) {
      setState(() {
        _error = widget.asset.isPending
            ? _VideoError.processing
            : _VideoError.unplayable;
      });
      return;
    }
    final player = VideoPlayerController.networkUrl(Uri.parse(url), formatHint: VideoFormat.hls);
    _player = player;
    try {
      await player.initialize();
      await player.setLooping(widget.looping);
      if (widget.muted) await player.setVolume(0);
      player.addListener(_onTick);
      if (!mounted) return;
      setState(() {});
      if (widget.autoplay) await player.play();
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = _VideoError.unplayable);
    }
  }

  void _onTick() {
    final value = _player?.value;
    if (value == null || !value.isInitialized || widget.looping || _completed) return;
    if (value.duration > Duration.zero && value.position >= value.duration) {
      _completed = true;
      widget.onCompleted?.call();
    }
    // Repaint the play/pause overlay when the state flips.
    if (mounted) setState(() {});
  }

  void _toggle() {
    final player = _player;
    if (player == null || !player.value.isInitialized) return;
    if (player.value.isPlaying) {
      player.pause();
    } else {
      if (player.value.position >= player.value.duration) player.seekTo(Duration.zero);
      player.play();
    }
    setState(() {});
  }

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
          if (poster != null) CachedNetworkImage(imageUrl: poster, fit: widget.fit),
          Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: Colors.black54,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                switch (error) {
                  _VideoError.processing => l10n.reelViewerProcessing,
                  _VideoError.unplayable => l10n.reelViewerUnplayable,
                },
                style: const TextStyle(color: Colors.white, fontSize: 13),
              ),
            ),
          ),
        ],
      );
    }

    final playing = ready && player.value.isPlaying;
    if (!widget.interactive) {
      return Semantics(
        label: widget.asset.altText?.isNotEmpty == true ? widget.asset.altText : l10n.composerVideoLabel,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (!ready && poster != null)
              CachedNetworkImage(imageUrl: poster, fit: widget.fit)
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
      label: widget.asset.altText?.isNotEmpty == true ? widget.asset.altText : l10n.composerVideoLabel,
      button: true,
      hint: playing ? l10n.videoPlayerHintPause : l10n.videoPlayerHintPlay,
      child: GestureDetector(
        onTap: _toggle,
        child: Stack(
          fit: StackFit.expand,
          children: [
            if (!ready && poster != null)
              CachedNetworkImage(imageUrl: poster, fit: widget.fit)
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
              const Center(child: CircularProgressIndicator(color: Colors.white38)),
            if (ready && !playing)
              const Center(
                child: DecoratedBox(
                  decoration: BoxDecoration(color: Colors.black45, shape: BoxShape.circle),
                  child: Padding(
                    padding: EdgeInsets.all(12),
                    child: Icon(Icons.play_arrow, color: Colors.white, size: 36),
                  ),
                ),
              ),
            if (ready)
              Align(
                alignment: Alignment.bottomCenter,
                child: VideoProgressIndicator(player, allowScrubbing: true),
              ),
          ],
        ),
      ),
    );
  }
}
