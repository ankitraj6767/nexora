import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:video_player/video_player.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../models/short_video.dart';
import '../../models/user_summary.dart';
import '../../services/outbox.dart';
import '../../services/reaction_intent.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../services/story_service.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/captions.dart';
import '../../widgets/states.dart';
import '../moderation/report_sheet.dart';
import 'reel_comments_sheet.dart';
import 'reel_edit_sheet.dart';
import 'reel_watch_progress.dart';

/// The immersive short-video feed.
///
/// **Chronological, and it says so.** Ranking this needs the watch telemetry the module has only just
/// started collecting, so presenting it as "for you" would misdescribe a reverse-chronological query.
///
/// Every reel is also a post, so reactions, comments and bookmarks all go through the ordinary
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
  Object? _error, _pageError;
  final _seenCursors = <String>{};
  int _index = 0;
  final _followOutcomes = <String, FollowOutcome>{};
  late final Services _services;
  late int _scopeSession, _scopeEpoch;
  String? _scopeOwner;
  int _loadSequence = 0;
  StreamSubscription<void>? _credentials;

  String? get _actor =>
      _services.api.hasSession &&
          _services.session.isValidated &&
          _services.session.status == AuthStatus.signedIn
      ? _services.session.profileCacheOwner
      : null;
  bool get _ownsScope =>
      _scopeOwner != null &&
      _scopeOwner == _actor &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeEpoch == _services.api.credentialEpoch;

  void _syncScope() {
    final owner = _actor;
    final session = _services.api.sessionGeneration,
        epoch = _services.api.credentialEpoch;
    if (!mounted ||
        (owner == _scopeOwner &&
            session == _scopeSession &&
            epoch == _scopeEpoch)) {
      return;
    }
    _scopeOwner = owner;
    _scopeSession = session;
    _scopeEpoch = epoch;
    _loadSequence++;
    setState(() {
      _items = const [];
      _cursor = null;
      _loading = true;
      _loadingMore = false;
      _error = null;
      _pageError = null;
      _seenCursors.clear();
      _index = 0;
      _followOutcomes.clear();
    });
    if (owner != null) _load();
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scopeOwner = _actor;
    _scopeSession = _services.api.sessionGeneration;
    _scopeEpoch = _services.api.credentialEpoch;
    _services.session.addListener(_syncScope);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _syncScope(),
    );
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
      _loadingMore = false;
      _error = null;
      _pageError = null;
    });
    try {
      final page = await NexoraScope.of(context).stories.reelFeed(limit: 10);
      if (!current()) return;
      setState(() {
        _items = page.items;
        _cursor = page.nextCursor;
        _index = 0;
        _seenCursors.clear();
        if (_cursor != null) _seenCursors.add(_cursor!);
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

  Future<void> _loadMore({bool explicit = false}) async {
    if (!_ownsScope ||
        _loadingMore ||
        _cursor == null ||
        (_pageError != null && !explicit)) {
      return;
    }
    final sequence = _loadSequence;
    final requested = _cursor!;
    bool current() =>
        mounted &&
        _ownsScope &&
        sequence == _loadSequence &&
        _cursor == requested;
    setState(() {
      _loadingMore = true;
      _pageError = null;
    });
    try {
      final page = await _services.stories.reelFeed(
        cursor: requested,
        limit: 10,
      );
      if (!current()) return;
      if (page.nextCursor != null && _seenCursors.contains(page.nextCursor)) {
        throw const FormatException('Reel continuation repeated');
      }
      final existing = {for (final row in _items) row.id: row};
      final appended = <ShortVideo>[];
      for (final row in page.items) {
        final old = existing[row.id];
        if (old != null &&
            (old.postId != row.postId || old.authorId != row.authorId)) {
          throw const FormatException('Reel identity changed');
        }
        if (old == null) appended.add(row);
      }
      setState(() {
        _items = [..._items, ...appended];
        _cursor = page.nextCursor;
        if (_cursor != null) _seenCursors.add(_cursor!);
        if (_index >= _items.length && _cursor == null && _items.isNotEmpty) {
          _index = _items.length - 1;
        }
        _loadingMore = false;
      });
    } catch (error) {
      if (current()) {
        setState(() {
          _loadingMore = false;
          _pageError = error;
        });
      }
    }
  }

  Widget _continuation(BuildContext context, bool Function() current) {
    final l10n = L10n.of(context);
    if (!current()) return const SizedBox.shrink();
    if (_loadingMore) {
      return const Center(
        child: CircularProgressIndicator(color: Colors.white24),
      );
    }
    if (_pageError != null) {
      return ErrorStateView(
        error: _pageError!,
        onRetry: () {
          if (current()) _loadMore(explicit: true);
        },
      );
    }
    return Center(
      child: FilledButton(
        onPressed: () {
          if (current()) _loadMore(explicit: true);
        },
        child: Text(l10n.ownListLoadMore),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final config = _services.config.config;
    final owner = _scopeOwner,
        session = _scopeSession,
        epoch = _scopeEpoch,
        sequence = _loadSequence;
    bool scopeCurrent() =>
        mounted &&
        _ownsScope &&
        owner == _scopeOwner &&
        session == _scopeSession &&
        epoch == _scopeEpoch &&
        sequence == _loadSequence;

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
                if (!scopeCurrent()) return;
                final posted = await context.push<bool>('/reels/new');
                if (posted == true && scopeCurrent()) {
                  await _load();
                }
              },
              icon: const Icon(Icons.add_box_outlined),
              tooltip: l10n.reelViewerPostReel,
            ),
        ],
      ),
      body: !_ownsScope || _loading
          ? const Center(
              child: CircularProgressIndicator(color: Colors.white24),
            )
          : _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : _items.isEmpty && _cursor != null
          ? _continuation(context, scopeCurrent)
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
              key: ValueKey((owner, session, epoch, sequence)),
              controller: _controller,
              scrollDirection: Axis.vertical,
              itemCount: _items.length + (_cursor == null ? 0 : 1),
              onPageChanged: (index) {
                if (!scopeCurrent()) return;
                setState(() => _index = index);
                // Prefetch two from the end rather than at the very last card, so a fast scroll
                // does not hit a blank page.
                if (index < _items.length && index >= _items.length - 2) {
                  _loadMore();
                }
              },
              itemBuilder: (context, index) {
                if (!scopeCurrent()) return const SizedBox.shrink();
                if (index >= _items.length) {
                  return _continuation(context, scopeCurrent);
                }
                final item = _items[index];
                bool current() =>
                    scopeCurrent() &&
                    _items.any((entry) => identical(entry, item));
                return _ReelPage(
                  key: ValueKey((owner, session, epoch, item.id)),
                  video: item,
                  isActive: index == _index,
                  followOutcome: _followOutcomes[_items[index].authorId],
                  onFollowOutcome: (authorId, outcome) {
                    if (current()) {
                      setState(() => _followOutcomes[authorId] = outcome);
                    }
                  },
                  onOwnerChange: (outcome) {
                    if (!current()) return;
                    setState(() {
                      switch (outcome) {
                        case ReelEdited(:final video):
                          _items = [
                            for (final item in _items)
                              item.id == video.id ? video : item,
                          ];
                        case ReelDeleted():
                          final deletedId = item.id;
                          _items = [
                            for (final item in _items)
                              if (item.id != deletedId) item,
                          ];
                          if (_index >= _items.length && _index > 0) {
                            _index = _items.length - 1;
                          }
                      }
                    });
                  },
                );
              },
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

  ReelWatchProgress _watch = ReelWatchProgress();
  bool _watchPermitted = false;
  final _clock = Stopwatch()..start();
  bool _scrubbing = false;
  bool _skipReported = false;

  /// The reel's caption tracks, when its author attached any.
  VideoCaptions? _captions;

  /// Data saver held the player back: the cover shows until somebody presses play, so a swipe through the
  /// reels downloads covers, not videos, and the page being built next to this one fetches nothing either.
  bool _deferred = false;
  bool _saveData = false;
  bool _autoplayed = false;

  ShortVideo get _video => widget.video;
  bool _followBusy = false;
  bool _reactionBusy = false;
  StreamSubscription<ReactionQueueReceipt>? _reactionReceipts;
  bool _bookmarkBusy = false;
  bool _bookmarkReview = false;
  bool _reportBusy = false;
  bool _openingCompanion = false;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentials;
  bool _retired = false;

  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  void _scopeChanged() {
    if (_retired || _current) return;
    _retired = true;
    _player?.pause();
    if (mounted) setState(() {});
  }

  bool get _activelyFollowing =>
      _video.viewerFollowsAuthor ||
      widget.followOutcome == FollowOutcome.following;
  bool get _followRequested =>
      !_activelyFollowing && widget.followOutcome == FollowOutcome.pending;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _reactionReceipts = _services.outbox.reactionReceipts.listen((receipt) {
      if (!_current ||
          _reactionBusy ||
          receipt.owner != _owner ||
          receipt.epoch != _services.api.credentialEpoch ||
          receipt.targetType != 'POST' ||
          receipt.targetId != _video.postId) {
        return;
      }
      setState(() {
        _video.viewerReaction = receipt.summary.viewerReaction;
        _video.reactionCount = receipt.summary.total;
      });
    });
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    _setUp();
  }

  @override
  void didUpdateWidget(_ReelPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_current && widget.isActive != oldWidget.isActive) {
      if (_deferred) return;
      if (widget.isActive) {
        _watch.pause();
        if (!_watch.started) _autoplayed = !_saveData;
        _player?.play();
      } else {
        _player?.pause();
        _watch.pause();
        // A card that never played is not a watched skip.
        if (_watch.started && !_watch.completed && !_skipReported) {
          _skipReported = true;
          _report(WatchEvent.skip);
        } else {
          _savePosition();
        }
      }
    }
  }

  @override
  void dispose() {
    _retired = true;
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _reactionReceipts?.cancel();
    _player?.removeListener(_onTick);
    _player?.dispose();
    super.dispose();
  }

  Future<void> _setUp() async {
    final tracks = _video.media?.captions ?? const <MediaCaption>[];
    if (tracks.isNotEmpty) {
      _captions = VideoCaptions(
        media: NexoraScope.of(context).media,
        tracks: tracks,
      );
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
    if (!mounted || !_current || !widget.isActive) return;
    setState(() {
      _deferred = false;
      _initialising = true;
    });
    await _startPlayer(play: true);
  }

  Future<void> _startPlayer({required bool play}) async {
    if (!mounted || !_current) return;
    // Data saver plays the lowest rung on its own rather than the adaptive master.
    final url = _saveData
        ? _video.media?.dataSaverPlaybackUrl
        : _video.media?.playbackUrl;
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
    final player = VideoPlayerController.networkUrl(
      Uri.parse(url),
      formatHint: VideoFormat.hls,
    );
    _player = player;
    try {
      await player.initialize();
      if (!mounted || !_current || _player != player) return;
      await player.setLooping(true);
      if (!mounted || !_current || _player != player) return;
      // Resume where this viewer left off, which is why the server reports resumeAtMs at all.
      if (_video.resumeAtMs > 0 && _video.resumeAtMs < _video.durationMs) {
        await player.seekTo(Duration(milliseconds: _video.resumeAtMs));
      }
      if (!mounted || !_current || _player != player) return;
      player.addListener(_onTick);
      setState(() => _initialising = false);
      if (play && widget.isActive) {
        _autoplayed = !_saveData;
        await player.play();
        if (!mounted || !_current || !widget.isActive) {
          if (mounted && _player == player) await player.pause();
          return;
        }
        // Actual movement, not a play request, establishes START.
      }
    } catch (_) {
      if (!mounted || !_current) return;
      setState(() {
        _initialising = false;
        _playerError = _PlayerError.unplayable;
      });
    }
  }

  void _onTick() {
    if (!_current || !widget.isActive || _scrubbing) return;
    final value = _player?.value;
    if (value == null || !value.isInitialized) return;
    final permitted = _services.analytics.mayCollectVideoTelemetry;
    if (permitted != _watchPermitted) {
      _watchPermitted = permitted;
      _watch = ReelWatchProgress();
      _skipReported = false;
    }
    if (!permitted) return;
    final events = _watch.observe(
      positionMs: value.position.inMilliseconds,
      durationMs: value.duration.inMilliseconds,
      monotonicMs: _clock.elapsedMilliseconds,
      playing: value.isPlaying && !value.isBuffering,
    );
    for (final event in events) {
      _report(event);
    }
  }

  void _savePosition() {
    final value = _player?.value;
    if (!_current || value == null || !value.isInitialized) return;
    unawaited(
      _services.stories.recordWatch(
        _video.id,
        positionMs: value.position.inMilliseconds,
      ),
    );
  }

  void _report(WatchEvent event) {
    if (!_current) return;
    if (!_services.analytics.mayCollectVideoTelemetry) {
      _watchPermitted = false;
      _watch = ReelWatchProgress();
      _savePosition();
      return;
    }
    final player = _player;
    if (player == null || !player.value.isInitialized) return;
    final watchedMs = _watch.watchedMs;
    final services = _services;
    unawaited(
      services.stories.recordWatch(
        _video.id,
        event: event,
        positionMs: player.value.position.inMilliseconds,
        watchedMs: watchedMs,
        completionRatio: _watch.completionRatio,
        replayIndex: event == WatchEvent.replay ? 1 : null,
        autoplay: _autoplayed,
        metered: services.network.isMetered,
      ),
    );
    // The analytics registry separately enforces the current owner's consent.
    final (String, Map<String, Object?>)? analytics = switch (event) {
      WatchEvent.start => (
        'video_started',
        {
          'itemId': _video.id,
          'autoplay': _autoplayed,
          'isMetered': services.network.isMetered,
        },
      ),
      WatchEvent.quarter => (
        'video_25_percent',
        {'itemId': _video.id, 'watchedMs': watchedMs},
      ),
      WatchEvent.half => (
        'video_50_percent',
        {'itemId': _video.id, 'watchedMs': watchedMs},
      ),
      WatchEvent.threeQuarter => (
        'video_75_percent',
        {'itemId': _video.id, 'watchedMs': watchedMs},
      ),
      WatchEvent.complete => (
        'video_completed',
        {'itemId': _video.id, 'watchedMs': watchedMs, 'loopCount': 0},
      ),
      WatchEvent.replay => (
        'video_replayed',
        {'itemId': _video.id, 'replayIndex': 1},
      ),
      _ => null,
    };
    if (analytics != null) {
      services.analytics.record(analytics.$1, properties: analytics.$2);
    }
  }

  Future<void> _toggleReaction() async {
    if (!_current || _reactionBusy) return;
    final video = _video;
    final services = _services;
    final epoch = services.api.credentialEpoch;
    final l10n = L10n.of(context);
    final target = video.postId;
    bool current() =>
        _current && _video == video && services.api.credentialEpoch == epoch;
    final queue = services.outbox;
    setState(() => _reactionBusy = true);
    try {
      final review = queue.reviewedReactionFor('POST', target);
      if (review != null) {
        final state = await queue.reconcileReaction(review);
        if (!mounted || !current()) return;
        if (state != null) {
          setState(() {
            video.viewerReaction = state.viewerReaction;
            video.reactionCount = state.total;
          });
        }
        if (state == null ||
            queue.reviewedReactionFor('POST', target) != null) {
          showMessage(context, l10n.postReactionUnconfirmed, isError: true);
        }
        return;
      }
      final pending = queue.pendingReactionFor('POST', target);
      final chosen = pending == null
          ? video.viewerReaction
          : pending.reactionType;
      String? desired;
      if (chosen == null) {
        final types = await services.reactions.types();
        if (!current()) return;
        desired = types.isEmpty ? 'LIKE' : types.first.key;
      }
      final previous = video.viewerReaction, count = video.reactionCount;
      setState(() {
        video.viewerReaction = desired;
        if (previous == null && desired != null) video.reactionCount++;
        if (previous != null && desired == null) {
          video.reactionCount = (count - 1).clamp(0, 1 << 31);
        }
      });
      final outcome = await changeReactionIntent(
        services: services,
        targetType: 'POST',
        targetId: target,
        owner: _owner!,
        desired: desired,
        current: current,
      );
      if (!mounted || !current()) return;
      switch (outcome.kind) {
        case ReactionIntentKind.confirmed:
          final summary = outcome.summary!;
          setState(() {
            video.viewerReaction = summary.viewerReaction;
            video.reactionCount = summary.total;
          });
          if (desired != null) {
            services.analytics.record(
              'reaction_added',
              properties: {
                'targetType': 'POST',
                'targetId': target,
                'reactionType': desired,
                'previousType': previous,
              },
            );
          }
        case ReactionIntentKind.queued:
          showMessage(context, l10n.postReactionQueued);
        case ReactionIntentKind.refused:
        case ReactionIntentKind.review:
          setState(() {
            video.viewerReaction = previous;
            video.reactionCount = count;
          });
          showMessage(
            context,
            outcome.kind == ReactionIntentKind.refused
                ? describeError(outcome.error!)
                : l10n.postReactionUnconfirmed,
            isError: true,
          );
        case ReactionIntentKind.retired:
          break;
      }
    } finally {
      if (current()) setState(() => _reactionBusy = false);
    }
  }

  Future<void> _toggleBookmark() async {
    if (!mounted || !_current || _bookmarkBusy) return;
    if (_bookmarkReview) {
      context.push('/saved');
      return;
    }
    final video = _video;
    final services = _services;
    final epoch = services.api.credentialEpoch;
    final desired = !video.viewerBookmarked;
    bool current() =>
        _current && _video == video && services.api.credentialEpoch == epoch;
    final l10n = L10n.of(context);
    setState(() => _bookmarkBusy = true);
    try {
      if (desired) {
        await services.posts.bookmark(video.postId);
      } else {
        await services.posts.removeBookmark(video.postId);
      }
      if (current()) setState(() => video.viewerBookmarked = desired);
    } catch (error) {
      if (!mounted || !current()) return;
      if (error is ApiException &&
          error.status >= 400 &&
          error.status < 500 &&
          !const [408, 409, 425, 429].contains(error.status)) {
        showMessage(context, describeError(error), isError: true);
        return;
      }
      final state = await services.posts.readBookmarkState(video.postId);
      if (!mounted || !current()) return;
      if (state != null) setState(() => video.viewerBookmarked = state);
      if (state != desired) {
        setState(() => _bookmarkReview = true);
        showMessage(context, l10n.postBookmarkUnconfirmed, isError: true);
      }
    } finally {
      if (current()) setState(() => _bookmarkBusy = false);
    }
  }

  Future<void> _follow() async {
    final services = NexoraScope.of(context);
    final owner = services.session.profileCacheOwner;
    final session = services.api.sessionGeneration;
    final author = _video.authorId;
    bool current() =>
        _current &&
        owner != null &&
        owner == services.session.profileCacheOwner &&
        session == services.api.sessionGeneration &&
        author == _video.authorId;
    if (!current() ||
        author == owner ||
        _followBusy ||
        _activelyFollowing ||
        _followRequested) {
      return;
    }
    setState(() => _followBusy = true);
    try {
      final outcome = await services.social.follow(author);
      if (!current()) return;
      widget.onFollowOutcome(author, outcome);
      if (outcome == FollowOutcome.following) {
        _video.viewerFollowsAuthor = true;
        services.analytics.record(
          'follow_created',
          properties: {'targetUserId': author, 'source': 'reels'},
        );
      }
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (current()) setState(() => _followBusy = false);
    }
  }

  // The current feed projection already supplies the companion post UUID.
  // Navigation uses the existing authorized PostDetail route; it does not
  // itself share, copy, repost, re-fetch a reel, or assume allowReshare.
  static final _companionUuid = RegExp(
    r'^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$',
  );

  bool _hasCompanion(ShortVideo selected) =>
      _companionUuid.hasMatch(selected.id) &&
      _companionUuid.hasMatch(selected.postId);

  Future<void> _openCompanion(ShortVideo selected, int epoch) async {
    bool current() =>
        _current &&
        widget.isActive &&
        _services.session.isValidated &&
        identical(_video, selected) &&
        _services.api.credentialEpoch == epoch &&
        !_initialising &&
        _hasCompanion(selected) &&
        ModalRoute.of(context)?.isCurrent == true;
    if (_openingCompanion || !current()) return;
    _openingCompanion = true;
    final player = _player;
    final wasPlaying = player?.value.isPlaying == true;
    try {
      // The underlying reel stays mounted: do not count time spent on
      // the post as viewing, or restart playback the person had paused.
      _watch.pause();
      if (wasPlaying) await player?.pause();
      if (!mounted || !current()) return;
      await context.push<void>('/p/${Uri.encodeComponent(selected.postId)}');
    } catch (_) {
      if (mounted && current()) {
        showMessage(
          context,
          L10n.of(context).postUnavailableTitle,
          isError: true,
        );
      }
    } finally {
      try {
        if (mounted && current() && wasPlaying && identical(_player, player)) {
          _watch.pause();
          await player?.play();
          if (mounted && identical(_player, player) && !current()) {
            await player?.pause();
          }
        }
      } catch (_) {
        // An unavailable or retired player does not change the navigation
        // result or turn the entry into a share receipt.
      } finally {
        _openingCompanion = false;
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final player = _player;
    if (!mounted || !_current) return const SizedBox.shrink();
    final selectedCompanion = _video;
    final companionEpoch = _services.api.credentialEpoch;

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
                  const Icon(
                    Icons.videocam_off_outlined,
                    color: Colors.white38,
                    size: 36,
                  ),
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
              if (!mounted || !_current || !widget.isActive) return;
              if (player.value.isPlaying) {
                _watch.pause();
                player.pause();
                _savePosition();
              } else {
                _watch.pause();
                _autoplayed = false;
                player.play();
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
        if (player != null &&
            player.value.isInitialized &&
            _captions?.selected != null)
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
                              onTap: () => context.push(
                                '/u/${_video.authorHandle ?? _video.authorId}',
                              ),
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
                            if (!_activelyFollowing &&
                                _video.authorId !=
                                    NexoraScope.of(
                                      context,
                                    ).session.profileCacheOwner) ...[
                              const SizedBox(width: Space.x8),
                              OutlinedButton(
                                onPressed: _followBusy || _followRequested
                                    ? null
                                    : _follow,
                                style: OutlinedButton.styleFrom(
                                  minimumSize: const Size(0, 28),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: Space.x8,
                                  ),
                                  side: const BorderSide(color: Colors.white54),
                                  foregroundColor: Colors.white,
                                  textStyle: const TextStyle(fontSize: 12),
                                ),
                                child: Text(
                                  _followRequested
                                      ? l10n.actionRequested
                                      : l10n.actionFollow,
                                ),
                              ),
                            ],
                          ],
                        ),
                        if (_video.caption != null &&
                            _video.caption!.isNotEmpty) ...[
                          const SizedBox(height: Space.x8),
                          Text(
                            _video.caption!,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 13,
                              height: 1.35,
                            ),
                          ),
                        ],
                        if (_video.hashtags.isNotEmpty) ...[
                          const SizedBox(height: Space.x4),
                          Text(
                            _video.hashtags.map((tag) => '#$tag').join(' '),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white70,
                              fontSize: 12,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  Column(
                    children: [
                      ListenableBuilder(
                        listenable: _services.outbox,
                        builder: (context, _) {
                          final queue = _services.outbox;
                          final review = queue.reviewedReactionFor(
                            'POST',
                            _video.postId,
                          );
                          final pending = queue.pendingReactionFor(
                            'POST',
                            _video.postId,
                          );
                          final reacted =
                              (pending == null
                                  ? _video.viewerReaction
                                  : pending.reactionType) !=
                              null;
                          return _OverlayAction(
                            icon: review != null && !_reactionBusy
                                ? Icons.error_outline
                                : reacted
                                ? Icons.favorite
                                : Icons.favorite_border,
                            label: compactCount(_video.reactionCount),
                            active: reacted,
                            semanticLabel: review != null && !_reactionBusy
                                ? l10n.postReactionCheck
                                : pending != null
                                ? l10n.postReactionPending
                                : null,
                            onTap: _toggleReaction,
                          );
                        },
                      ),
                      _OverlayAction(
                        icon: Icons.mode_comment_outlined,
                        label: compactCount(_video.commentCount),
                        semanticLabel: l10n.postCommentsTitle,
                        // The post's own comment thread, in a sheet over the player — one thread, not a
                        // reel-specific copy (see reel_comments_sheet.dart).
                        onTap: () {
                          if (!_current) return;
                          final video = _video;
                          final epoch = _services.api.credentialEpoch;
                          showReelCommentsSheet(
                            context,
                            postId: video.postId,
                            onCountChanged: (count) {
                              if (_current &&
                                  _video == video &&
                                  _services.api.credentialEpoch == epoch) {
                                setState(() => video.commentCount = count);
                              }
                            },
                          );
                        },
                      ),
                      _OverlayAction(
                        icon: _video.viewerBookmarked
                            ? Icons.bookmark
                            : Icons.bookmark_border,
                        label: _bookmarkReview
                            ? l10n.postBookmarkReviewSaved
                            : '',
                        active: _video.viewerBookmarked,
                        onTap: _toggleBookmark,
                      ),
                      if (widget.isActive &&
                          !_initialising &&
                          _hasCompanion(selectedCompanion))
                        _OverlayAction(
                          key: const Key('reel-open-companion-share'),
                          icon: Icons.open_in_new,
                          label: l10n.reelViewerOpenPost,
                          semanticLabel: l10n.reelViewerOpenPostToShare,
                          onTap: () =>
                              _openCompanion(selectedCompanion, companionEpoch),
                        ),
                      if (_captions != null &&
                          player != null &&
                          player.value.isInitialized)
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
                            _captions!.choose(
                              context,
                              player,
                              onChanged: () {
                                if (_current) setState(() {});
                              },
                            );
                          },
                        ),
                      if (_owner == _video.authorId ||
                          StoryService.reportableReelIdentity(_video, _owner))
                        _OverlayAction(
                          icon: Icons.more_vert,
                          label: '',
                          semanticLabel: _owner == _video.authorId
                              ? l10n.postMoreOptions
                              : l10n.actionReport,
                          onTap: () async {
                            if (!_current ||
                                !widget.isActive ||
                                _reportBusy ||
                                !_services.session.isValidated) {
                              return;
                            }
                            final video = _video;
                            final owner = _owner!;
                            final epoch = _services.api.credentialEpoch;
                            bool current() =>
                                _current &&
                                widget.isActive &&
                                identical(_video, video) &&
                                _services.api.credentialEpoch == epoch;
                            if (owner != video.authorId &&
                                !StoryService.reportableReelIdentity(
                                  video,
                                  owner,
                                )) {
                              return;
                            }
                            _watch.pause();
                            player?.pause();
                            _savePosition();
                            if (owner == video.authorId) {
                              final result = await showReelEditSheet(
                                context,
                                video,
                              );
                              if (!mounted || !current()) return;
                              if (result != null) {
                                widget.onOwnerChange(result);
                                if (result is ReelDeleted) return;
                              }
                              if (current() && _player == player) {
                                player?.play();
                              }
                              return;
                            }
                            setState(() => _reportBusy = true);
                            try {
                              final visible = await _services.stories
                                  .verifyReelReportIdentity(video, owner);
                              if (!context.mounted || !current()) return;
                              if (!visible) {
                                showMessage(
                                  context,
                                  l10n.postUnavailableTitle,
                                  isError: true,
                                );
                                return;
                              }
                              await showReportSheet(
                                context,
                                targetType: 'SHORT_VIDEO',
                                targetId: video.id,
                                sourceSurface: 'REELS',
                                targetScopeCurrent: current,
                              );
                            } finally {
                              if (_current && identical(_video, video)) {
                                setState(() => _reportBusy = false);
                                if (current() && _player == player) {
                                  player?.play();
                                }
                              }
                            }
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
            child: Listener(
              onPointerDown: (_) {
                _scrubbing = true;
                _watch.discontinuity();
              },
              onPointerUp: (_) {
                _scrubbing = false;
                _watch.discontinuity();
              },
              onPointerCancel: (_) {
                _scrubbing = false;
                _watch.discontinuity();
              },
              child: VideoProgressIndicator(
                player,
                allowScrubbing: true,
                colors: const VideoProgressColors(playedColor: Colors.white70),
              ),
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
          constraints: const BoxConstraints(
            minWidth: kTapTarget,
            minHeight: kTapTarget,
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                icon,
                color: active ? context.colors.danger : Colors.white,
                size: 26,
              ),
              if (label.isNotEmpty)
                Text(
                  label,
                  style: const TextStyle(color: Colors.white, fontSize: 11),
                ),
            ],
          ),
        ),
      ),
    );
    if (semanticLabel == null && toggled == null) return action;
    return Semantics(
      button: true,
      label: semanticLabel,
      toggled: toggled,
      child: action,
    );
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
    final cover =
        video.cover?.renditionFor(targetWidth: 480)?.url ??
        video.media?.poster?.url;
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
