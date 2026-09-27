import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:video_player/video_player.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/short_video.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';

/// The immersive short-video feed.
///
/// **Chronological, and it says so.** Ranking this needs the watch telemetry the module has only just
/// started collecting, so presenting it as "for you" would misdescribe a reverse-chronological query.
///
/// Every reel is also a post, so reactions, comments, bookmarks and reporting all go through the ordinary
/// post routes using `postId`. There are no parallel short-video versions of those, deliberately — a reel
/// and a post must not drift into two different moderation stories.
///
/// Watch telemetry is reported **truthfully**: a completion is sent when playback reached the end, never
/// when a card was scrolled past. This is future training data, and a fabricated completion is a poisoned
/// example rather than a harmless metric.
class ReelsScreen extends StatefulWidget {
  const ReelsScreen({super.key});

  @override
  State<ReelsScreen> createState() => _ReelsScreenState();
}

class _ReelsScreenState extends State<ReelsScreen> {
  final _controller = PageController();

  List<ShortVideo> _items = const [];
  String? _cursor;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  int _index = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await NexoraScope.of(context).stories.reelFeed(limit: 10);
      if (!mounted) return;
      setState(() {
        _items = page.items;
        _cursor = page.nextCursor;
        _loading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (_loadingMore || _cursor == null) return;
    setState(() => _loadingMore = true);
    try {
      final page = await NexoraScope.of(context).stories.reelFeed(cursor: _cursor, limit: 10);
      if (!mounted) return;
      setState(() {
        _items = [..._items, ...page.items];
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loadingMore = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;

    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text(l10n.reelsTitle),
        actions: [
          if (config.videoUploadAvailable)
            IconButton(
              onPressed: () async {
                final posted = await context.push<bool>('/reels/new');
                if (posted == true && mounted) await _load();
              },
              icon: const Icon(Icons.add_box_outlined),
              tooltip: l10n.reelViewerPostReel,
            ),
        ],
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator(color: Colors.white24))
          : _error != null
              ? ErrorStateView(error: _error!, onRetry: _load)
              : _items.isEmpty
                  ? Padding(
                      padding: const EdgeInsets.all(Space.x24),
                      child: EmptyStateView(
                        title: l10n.reelViewerEmptyTitle,
                        message: config.videoUploadAvailable
                            ? l10n.reelViewerEmptyBody
                            : l10n.reelsUnavailable,
                        icon: Icons.play_circle_outline,
                      ),
                    )
                  : PageView.builder(
                      controller: _controller,
                      scrollDirection: Axis.vertical,
                      itemCount: _items.length,
                      onPageChanged: (index) {
                        setState(() => _index = index);
                        // Prefetch two from the end rather than at the very last card, so a fast scroll
                        // does not hit a blank page.
                        if (index >= _items.length - 2) _loadMore();
                      },
                      itemBuilder: (context, index) => _ReelPage(
                        video: _items[index],
                        isActive: index == _index,
                      ),
                    ),
    );
  }
}

/// Why a reel cannot play. Held as a value rather than text because it is decided in `initState`, before
/// the localisations can be read.
enum _PlayerError { processing, unplayable }

class _ReelPage extends StatefulWidget {
  const _ReelPage({required this.video, required this.isActive});

  final ShortVideo video;
  final bool isActive;

  @override
  State<_ReelPage> createState() => _ReelPageState();
}

class _ReelPageState extends State<_ReelPage> {
  VideoPlayerController? _player;
  bool _initialising = true;
  _PlayerError? _playerError;

  /// Milestones already reported, so each is sent once per view rather than on every frame callback.
  final _reported = <WatchEvent>{};

  ShortVideo get _video => widget.video;

  @override
  void initState() {
    super.initState();
    _setUp();
  }

  @override
  void didUpdateWidget(_ReelPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive != oldWidget.isActive) {
      if (widget.isActive) {
        _player?.play();
        _report(WatchEvent.resume);
      } else {
        _player?.pause();
        // Scrolling away before the end is a skip, and it is worth recording as one — a skip is the most
        // informative negative signal this surface produces.
        if (!_reported.contains(WatchEvent.complete)) _report(WatchEvent.skip);
      }
    }
  }

  @override
  void dispose() {
    _player?.removeListener(_onTick);
    _player?.dispose();
    super.dispose();
  }

  Future<void> _setUp() async {
    final url = _video.media?.playbackUrl;
    if (url == null) {
      setState(() {
        _initialising = false;
        _playerError = _video.media?.isPending == true
            ? _PlayerError.processing
            : _PlayerError.unplayable;
      });
      return;
    }

    // An HLS master playlist: the hint makes ExoPlayer pick its HLS source rather than sniffing a URL whose
    // path ends in .m3u8 but carries a signature query string. AVPlayer ignores it.
    final player = VideoPlayerController.networkUrl(Uri.parse(url), formatHint: VideoFormat.hls);
    _player = player;
    try {
      await player.initialize();
      await player.setLooping(true);
      // Resume where this viewer left off, which is why the server reports resumeAtMs at all.
      if (_video.resumeAtMs > 0 && _video.resumeAtMs < _video.durationMs) {
        await player.seekTo(Duration(milliseconds: _video.resumeAtMs));
      }
      player.addListener(_onTick);
      if (!mounted) return;
      setState(() => _initialising = false);
      if (widget.isActive) {
        await player.play();
        _report(WatchEvent.start);
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _initialising = false;
        _playerError = _PlayerError.unplayable;
      });
    }
  }

  void _onTick() {
    final player = _player;
    if (player == null || !player.value.isInitialized) return;
    final total = player.value.duration.inMilliseconds;
    if (total <= 0) return;
    final position = player.value.position.inMilliseconds;
    final fraction = position / total;

    if (fraction >= 0.25) _report(WatchEvent.quarter);
    if (fraction >= 0.5) _report(WatchEvent.half);
    if (fraction >= 0.75) _report(WatchEvent.threeQuarter);
    if (fraction >= 0.98) _report(WatchEvent.complete);
  }

  void _report(WatchEvent event) {
    if (!_reported.add(event)) return;
    final player = _player;
    NexoraScope.of(context).stories.recordWatch(
          _video.id,
          event: event,
          positionMs: player?.value.position.inMilliseconds,
          watchedMs: player?.value.position.inMilliseconds,
        );
    NexoraScope.of(context).analytics.record(
      switch (event) {
        WatchEvent.start => 'video_started',
        WatchEvent.quarter => 'video_25_percent',
        WatchEvent.half => 'video_50_percent',
        WatchEvent.threeQuarter => 'video_75_percent',
        WatchEvent.complete => 'video_completed',
        WatchEvent.replay => 'video_replayed',
        _ => 'video_progress',
      },
      properties: {'itemId': _video.id},
    );
  }

  Future<void> _toggleReaction() async {
    final services = NexoraScope.of(context);
    final previous = _video.viewerReaction;
    final next = previous == null ? 'LIKE' : null;
    setState(() {
      _video.viewerReaction = next;
      _video.reactionCount = (_video.reactionCount + (next == null ? -1 : 1)).clamp(0, 1 << 31);
    });
    try {
      // Through the *post* route, because a reel is a post.
      if (next == null) {
        await services.reactions.unreact(targetType: 'POST', targetId: _video.postId);
      } else {
        await services.reactions
            .react(targetType: 'POST', targetId: _video.postId, reactionType: next);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _video.viewerReaction = previous;
        _video.reactionCount = (_video.reactionCount + (next == null ? 1 : -1)).clamp(0, 1 << 31);
      });
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _toggleBookmark() async {
    final services = NexoraScope.of(context);
    final was = _video.viewerBookmarked;
    setState(() => _video.viewerBookmarked = !was);
    try {
      if (was) {
        await services.posts.removeBookmark(_video.postId);
      } else {
        await services.posts.bookmark(_video.postId);
      }
    } catch (error) {
      if (!mounted) return;
      setState(() => _video.viewerBookmarked = was);
      showMessage(context, describeError(error), isError: true);
    }
  }

  Future<void> _follow() async {
    final services = NexoraScope.of(context);
    setState(() => _video.viewerFollowsAuthor = true);
    try {
      await services.social.follow(_video.authorId);
    } catch (error) {
      if (!mounted) return;
      setState(() => _video.viewerFollowsAuthor = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final player = _player;

    return Stack(
      fit: StackFit.expand,
      children: [
        if (_initialising)
          const Center(child: CircularProgressIndicator(color: Colors.white24))
        else if (_playerError != null)
          Center(
            child: Padding(
              padding: const EdgeInsets.all(Space.x32),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.videocam_off_outlined, color: Colors.white38, size: 36),
                  const SizedBox(height: Space.x12),
                  Text(
                    switch (_playerError!) {
                      _PlayerError.processing => l10n.reelViewerProcessing,
                      _PlayerError.unplayable => l10n.reelViewerUnplayable,
                    },
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white54, fontSize: 13),
                  ),
                ],
              ),
            ),
          )
        else if (player != null && player.value.isInitialized)
          GestureDetector(
            onTap: () {
              if (player.value.isPlaying) {
                player.pause();
                _report(WatchEvent.pause);
              } else {
                player.play();
                _report(WatchEvent.resume);
              }
              setState(() {});
            },
            child: FittedBox(
              fit: BoxFit.cover,
              clipBehavior: Clip.hardEdge,
              child: SizedBox(
                width: player.value.size.width,
                height: player.value.size.height,
                child: VideoPlayer(player),
              ),
            ),
          ),
        // Overlay
        PositionedDirectional(
          start: 0,
          end: 0,
          bottom: 0,
          child: SafeArea(
            child: Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            GestureDetector(
                              onTap: () =>
                                  context.push('/u/${_video.authorHandle ?? _video.authorId}'),
                              child: Avatar(
                                label: _video.authorTitle,
                                seed: _video.authorId,
                                size: 32,
                              ),
                            ),
                            const SizedBox(width: Space.x8),
                            Flexible(
                              child: Text(
                                _video.authorTitle,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontWeight: FontWeight.w600,
                                  fontSize: 14,
                                ),
                              ),
                            ),
                            if (!_video.viewerFollowsAuthor) ...[
                              const SizedBox(width: Space.x8),
                              OutlinedButton(
                                onPressed: _follow,
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 28),
                                  padding: const EdgeInsets.symmetric(horizontal: Space.x8),
                                  side: const BorderSide(color: Colors.white54),
                                  foregroundColor: Colors.white,
                                  textStyle: const TextStyle(fontSize: 12),
                                ),
                                child: Text(l10n.actionFollow),
                              ),
                            ],
                          ],
                        ),
                        if (_video.caption != null && _video.caption!.isNotEmpty) ...[
                          const SizedBox(height: Space.x8),
                          Text(
                            _video.caption!,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white, fontSize: 13, height: 1.35),
                          ),
                        ],
                        if (_video.hashtags.isNotEmpty) ...[
                          const SizedBox(height: Space.x4),
                          Text(
                            _video.hashtags.map((tag) => '#$tag').join(' '),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(color: Colors.white70, fontSize: 12),
                          ),
                        ],
                      ],
                    ),
                  ),
                  Column(
                    children: [
                      _OverlayAction(
                        icon: _video.viewerReaction != null
                            ? Icons.favorite
                            : Icons.favorite_border,
                        label: compactCount(_video.reactionCount),
                        active: _video.viewerReaction != null,
                        onTap: _toggleReaction,
                      ),
                      _OverlayAction(
                        icon: Icons.mode_comment_outlined,
                        label: compactCount(_video.commentCount),
                        // Straight to the post's own comment thread — one thread, not a reel-specific copy.
                        onTap: () => context.push('/p/${_video.postId}'),
                      ),
                      _OverlayAction(
                        icon: _video.viewerBookmarked ? Icons.bookmark : Icons.bookmark_border,
                        label: '',
                        active: _video.viewerBookmarked,
                        onTap: _toggleBookmark,
                      ),
                      _OverlayAction(
                        icon: Icons.more_vert,
                        label: '',
                        onTap: () async {
                          player?.pause();
                          await showReportSheet(
                            context,
                            targetType: 'POST',
                            targetId: _video.postId,
                            subjectName: _video.authorTitle,
                            sourceSurface: 'REELS',
                          );
                          if (mounted && widget.isActive) player?.play();
                        },
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
        ),
        if (player != null && player.value.isInitialized)
          PositionedDirectional(
            start: 0,
            end: 0,
            bottom: 0,
            child: VideoProgressIndicator(
              player,
              allowScrubbing: true,
              colors: const VideoProgressColors(playedColor: Colors.white70),
            ),
          ),
      ],
    );
  }
}

class _OverlayAction extends StatelessWidget {
  const _OverlayAction({
    required this.icon,
    required this.label,
    required this.onTap,
    this.active = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: Space.x16),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(Radii.full),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minWidth: kTapTarget, minHeight: kTapTarget),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, color: active ? context.colors.danger : Colors.white, size: 26),
              if (label.isNotEmpty)
                Text(label, style: const TextStyle(color: Colors.white, fontSize: 11)),
            ],
          ),
        ),
      ),
    );
  }
}
