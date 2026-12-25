import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:video_player/video_player.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../models/short_video.dart';
import '../../models/user_summary.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/captions.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';
import 'reel_comments_sheet.dart';
import 'reel_edit_sheet.dart';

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
  final _controller = PageController(keepPage: false);

  List<ShortVideo> _items = const [];
  String? _cursor;
  bool _loading = true;
  bool _loadingMore = false;
  Object? _error;
  int _index = 0;
  final _followOutcomes = <String, FollowOutcome>{};
  late final Services _services;
  late int _scopeSession;
  String? _scopeOwner;
  int _loadSequence = 0;
  StreamSubscription<void>? _credentials;

  bool get _ownsScope => _scopeOwner != null &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeSession == _services.api.sessionGeneration;

  void _syncScope() {
    final owner = _services.session.profileCacheOwner;
    final session = _services.api.sessionGeneration;
    if (!mounted || (owner == _scopeOwner && session == _scopeSession)) return;
    _scopeOwner = owner;
    _scopeSession = session;
    _loadSequence++;
    setState(() {
      _items = const [];
      _cursor = null;
      _loading = true;
      _loadingMore = false;
      _error = null;
      _index = 0;
      _followOutcomes.clear();
    });
    if (owner != null) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen((_) => _syncScope());
    _load();
  }

  @override
  void dispose() {
    _services.session.removeListener(_syncScope);
    _credentials?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    final sequence = ++_loadSequence;
    bool current() => mounted && _ownsScope && sequence == _loadSequence;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final page = await NexoraScope.of(context).stories.reelFeed(limit: 10);
      if (!current()) return;
      setState(() {
        _items = page.items;
        _cursor = page.nextCursor;
        _loading = false;
      });
    } catch (error) {
      if (!current()) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (!_ownsScope || _loadingMore || _cursor == null) return;
    final sequence = _loadSequence;
    bool current() => mounted && _ownsScope && sequence == _loadSequence;
    setState(() => _loadingMore = true);
    try {
      final page = await NexoraScope.of(context).stories.reelFeed(cursor: _cursor, limit: 10);
      if (!current()) return;
      setState(() {
        _items = [..._items, ...page.items];
        _cursor = page.nextCursor;
        _loadingMore = false;
      });
    } catch (_) {
      if (current()) setState(() => _loadingMore = false);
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
      body: !_ownsScope || _loading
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
                        key: ValueKey(_items[index].id),
                        video: _items[index],
                        isActive: index == _index,
                        followOutcome: _followOutcomes[_items[index].authorId],
                        onFollowOutcome: (authorId, outcome) {
                          if (_ownsScope) setState(() => _followOutcomes[authorId] = outcome);
                        },
                        onOwnerChange: (outcome) => setState(() {
                          switch (outcome) {
                            case ReelEdited(:final video):
                              _items = [
                                for (final item in _items) item.id == video.id ? video : item,
                              ];
                            case ReelDeleted():
                              _items = [
                                for (final item in _items)
                                  if (item.id != _items[index].id) item,
                              ];
                              if (_index >= _items.length && _index > 0) _index = _items.length - 1;
                          }
                        }),
                      ),
                    ),
    );
  }
}

/// Why a reel cannot play. Held as a value rather than text because it is decided in `initState`, before
/// the localisations can be read.
enum _PlayerError { processing, unplayable }

class _ReelPage extends StatefulWidget {
  const _ReelPage({
    super.key,
    required this.video,
    required this.isActive,
    required this.onOwnerChange,
    required this.followOutcome,
    required this.onFollowOutcome,
  });

  final ShortVideo video;
  final bool isActive;
  final FollowOutcome? followOutcome;
  final void Function(String authorId, FollowOutcome outcome) onFollowOutcome;

  /// The owner edited or deleted this reel from its sheet; the list replaces or drops it.
  final ValueChanged<ReelEditOutcome> onOwnerChange;

  @override
  State<_ReelPage> createState() => _ReelPageState();
}

class _ReelPageState extends State<_ReelPage> {
  VideoPlayerController? _player;
  bool _initialising = true;
  _PlayerError? _playerError;

  /// Milestones already reported, so each is sent once per view rather than on every frame callback.
  final _reported = <WatchEvent>{};

  /// The reel's caption tracks, when its author attached any.
  VideoCaptions? _captions;

  /// Data saver held the player back: the cover shows until somebody presses play, so a swipe through the
  /// reels downloads covers, not videos, and the page being built next to this one fetches nothing either.
  bool _deferred = false;
  bool _saveData = false;
  bool _autoplayed = false;
  Duration _lastPosition = Duration.zero;

  ShortVideo get _video => widget.video;
  bool _followBusy = false;
  bool get _activelyFollowing => _video.viewerFollowsAuthor || widget.followOutcome == FollowOutcome.following;
  bool get _followRequested => !_activelyFollowing && widget.followOutcome == FollowOutcome.pending;

  @override
  void initState() {
    super.initState();
    _setUp();
  }

  @override
  void didUpdateWidget(_ReelPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive != oldWidget.isActive) {
      if (_deferred) return;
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
    final tracks = _video.media?.captions ?? const <MediaCaption>[];
    if (tracks.isNotEmpty) {
      _captions = VideoCaptions(media: NexoraScope.of(context).media, tracks: tracks);
    }
    _saveData = NexoraScope.of(context).dataSaver.active;
    if (_saveData && _video.media?.playbackUrl != null) {
      setState(() {
        _deferred = true;
        _initialising = false;
      });
      return;
    }
    await _startPlayer(play: widget.isActive);
  }

  /// The play button on a data-saver cover.
  Future<void> _startDeferred() async {
    setState(() {
      _deferred = false;
      _initialising = true;
    });
    await _startPlayer(play: true);
  }

  Future<void> _startPlayer({required bool play}) async {
    // Data saver plays the lowest rung on its own rather than the adaptive master.
    final url = _saveData ? _video.media?.dataSaverPlaybackUrl : _video.media?.playbackUrl;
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
      if (play) {
        _autoplayed = !_saveData;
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
    // The reel loops: a jump back to the start after completing is a replay.
    if (_reported.contains(WatchEvent.complete) &&
        player.value.position < _lastPosition &&
        player.value.position < const Duration(seconds: 1)) {
      _report(WatchEvent.replay);
    }
    _lastPosition = player.value.position;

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
    // The registry's names and properties (`EVENT_SCHEMA.md` §3.6). Pause and resume have no analytics
    // event; they still reach the watch endpoint above, which feeds ranking.
    final watchedMs = player?.value.position.inMilliseconds ?? 0;
    final services = NexoraScope.of(context);
    final (String, Map<String, Object?>)? analytics = switch (event) {
      WatchEvent.start => (
          'video_started',
          {'itemId': _video.id, 'autoplay': _autoplayed, 'isMetered': services.network.isMetered},
        ),
      WatchEvent.quarter => ('video_25_percent', {'itemId': _video.id, 'watchedMs': watchedMs}),
      WatchEvent.half => ('video_50_percent', {'itemId': _video.id, 'watchedMs': watchedMs}),
      WatchEvent.threeQuarter => ('video_75_percent', {'itemId': _video.id, 'watchedMs': watchedMs}),
      WatchEvent.complete => ('video_completed', {'itemId': _video.id, 'watchedMs': watchedMs, 'loopCount': 0}),
      WatchEvent.replay => ('video_replayed', {'itemId': _video.id, 'replayIndex': 1}),
      _ => null,
    };
    if (analytics != null) services.analytics.record(analytics.$1, properties: analytics.$2);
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
    final owner = services.session.profileCacheOwner;
    final session = services.api.sessionGeneration;
    final author = _video.authorId;
    bool current() => mounted && owner != null && owner == services.session.profileCacheOwner &&
        session == services.api.sessionGeneration && author == _video.authorId;
    if (!current() || author == owner || _followBusy || _activelyFollowing || _followRequested) return;
    setState(() => _followBusy = true);
    try {
      final outcome = await services.social.follow(author);
      if (!current()) return;
      widget.onFollowOutcome(author, outcome);
      if (outcome == FollowOutcome.following) {
        _video.viewerFollowsAuthor = true;
        services.analytics.record('follow_created', properties: {
          'targetUserId': author,
          'source': 'reels',
        });
      }
    } catch (error) {
      if (mounted && current()) showMessage(context, describeError(error), isError: true);
    } finally {
      if (current()) setState(() => _followBusy = false);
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
        else if (_deferred)
          _DataSaverCover(video: _video, onPlay: _startDeferred)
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
        if (player != null && player.value.isInitialized && _captions?.selected != null)
          // Above the author/caption block, which occupies the bottom of the reel.
          CaptionOverlay(player: player, bottomPadding: 160),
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
                            if (!_activelyFollowing && _video.authorId != NexoraScope.of(context).session.profileCacheOwner) ...[
                              const SizedBox(width: Space.x8),
                              OutlinedButton(
                                onPressed: _followBusy || _followRequested ? null : _follow,
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 28),
                                  padding: const EdgeInsets.symmetric(horizontal: Space.x8),
                                  side: const BorderSide(color: Colors.white54),
                                  foregroundColor: Colors.white,
                                  textStyle: const TextStyle(fontSize: 12),
                                ),
                                child: Text(_followRequested ? l10n.actionRequested : l10n.actionFollow),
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
                        semanticLabel: l10n.postCommentsTitle,
                        // The post's own comment thread, in a sheet over the player — one thread, not a
                        // reel-specific copy (see reel_comments_sheet.dart).
                        onTap: () => showReelCommentsSheet(
                          context,
                          postId: _video.postId,
                          onCountChanged: (added) {
                            if (mounted) setState(() => _video.commentCount += added);
                          },
                        ),
                      ),
                      _OverlayAction(
                        icon: _video.viewerBookmarked ? Icons.bookmark : Icons.bookmark_border,
                        label: '',
                        active: _video.viewerBookmarked,
                        onTap: _toggleBookmark,
                      ),
                      if (_captions != null && player != null && player.value.isInitialized)
                        _OverlayAction(
                          key: const Key('reel-captions'),
                          icon: _captions!.selected != null
                              ? Icons.closed_caption
                              : Icons.closed_caption_off_outlined,
                          label: '',
                          semanticLabel: l10n.captionsMenuTitle,
                          toggled: _captions!.selected != null,
                          onTap: () {
                            if (_captions!.loading) return;
                            _captions!.choose(context, player, onChanged: () {
                              if (mounted) setState(() {});
                            });
                          },
                        ),
                      _OverlayAction(
                        icon: Icons.more_vert,
                        label: '',
                        onTap: () async {
                          player?.pause();
                          final viewerId = NexoraScope.of(context).session.me?.userId;
                          if (viewerId != null && viewerId == _video.authorId) {
                            final outcome = await showReelEditSheet(context, _video);
                            if (outcome != null) {
                              widget.onOwnerChange(outcome);
                              if (outcome is ReelDeleted) return;
                            }
                            if (mounted && widget.isActive) player?.play();
                            return;
                          }
                          await showReportSheet(
                            context,
                            targetType: 'POST',
                            targetId: _video.postId,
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
    super.key,
    required this.icon,
    required this.label,
    required this.onTap,
    this.active = false,
    this.semanticLabel,
    this.toggled,
  });
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool active;

  /// Announced instead of the icon when the action has no visible label.
  final String? semanticLabel;

  /// For an on/off action, its state.
  final bool? toggled;

  @override
  Widget build(BuildContext context) {
    final action = Padding(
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
    if (semanticLabel == null && toggled == null) return action;
    return Semantics(button: true, label: semanticLabel, toggled: toggled, child: action);
  }
}

/// A reel under data saver before anyone pressed play: its cover (the small rendition) and a play button.
class _DataSaverCover extends StatelessWidget {
  const _DataSaverCover({required this.video, required this.onPlay});

  final ShortVideo video;
  final VoidCallback onPlay;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final cover = video.cover?.renditionFor(targetWidth: 480)?.url ?? video.media?.poster?.url;
    return Stack(
      fit: StackFit.expand,
      children: [
        if (cover != null)
          CachedNetworkImage(imageUrl: cover, fit: BoxFit.cover)
        else
          const ColoredBox(color: Colors.black),
        Center(
          child: FilledButton.icon(
            onPressed: onPlay,
            icon: const Icon(Icons.play_arrow),
            label: Text(l10n.dataSaverTapToPlay),
          ),
        ),
      ],
    );
  }
}
