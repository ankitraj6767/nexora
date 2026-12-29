import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:video_player/video_player.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../models/cursor_page.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../services/session_controller.dart';
import '../../services/story_service.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/step_up.dart';
import '../../widgets/video_view.dart';
import '../moderation/report_sheet.dart';
import 'story_interactions.dart';
import 'story_playback_evidence.dart';
import 'story_thumbnail.dart';

/// The full-screen story viewer.
///
/// Timing comes from the **server's** `expiresAt` and the media's own duration, never from a locally
/// derived clock: expiry is stored absolute at creation precisely so that shortening the platform's story
/// duration cannot retroactively expire a story somebody is mid-way through watching.
///
/// Tap right to advance, tap left to go back, hold to pause. A view is recorded once per story, on first
/// display, which is what drives the author's viewer list and the tray's unwatched ring.
///
/// Three sources, one player: an author's live stories ([userId]), a highlight ([highlightId] — expired and
/// archived stories the server re-gated for this viewer, in the owner's order), or one story ([storyId],
/// opened from a "Replied to your story" message). A terminal exact-story response is shown as
/// "unavailable", without implying that the viewer previously had access.
class StoryViewerScreen extends StatefulWidget {
  const StoryViewerScreen({super.key, required String this.userId})
    : highlightId = null,
      storyId = null;

  const StoryViewerScreen.highlight({
    super.key,
    required String this.highlightId,
  }) : userId = null,
       storyId = null;

  const StoryViewerScreen.single({super.key, required String this.storyId})
    : userId = null,
      highlightId = null;

  final String? userId;
  final String? highlightId;
  final String? storyId;

  @override
  State<StoryViewerScreen> createState() => _StoryViewerScreenState();
}

class _StoryViewerScreenState extends State<StoryViewerScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _progress;

  List<Story> _stories = const [];
  int _index = 0;
  bool _loading = true;
  Object? _error;
  final _viewed = <String>{};
  final _confirmedViewed = <String>{};
  final _completionAttempted = <String>{};
  final _viewConsent = <String, int>{};
  StoryPlaybackEvidence _videoEvidence = StoryPlaybackEvidence();
  final Stopwatch _videoClock = Stopwatch();
  int _frameGeneration = 0;
  bool _contentReady = false,
      _foreground = true,
      _routeVisible = true,
      _overlayPaused = false,
      _pressPaused = false,
      _replyPaused = false;
  late final AppLifecycleListener _lifecycle;
  late final Services _services;
  late final String? _scopeOwner;
  late final int _scopeSession;
  late final int _scopeCredential;
  ValueNotifier<bool>? _reportRetired;
  ValueNotifier<bool>? _viewersRetired;
  final _viewerRedraws = <ValueNotifier<bool>>{};
  Timer? _reportExpiry;
  bool _reportBusy = false;
  StreamSubscription<void>? _scopeEpoch;
  bool _retired = false;
  int _loadGeneration = 0;

  bool get _ownsScope =>
      mounted &&
      !_retired &&
      _scopeOwner != null &&
      _services.api.hasSession &&
      _services.session.isValidated &&
      _services.session.status == AuthStatus.signedIn &&
      _scopeOwner == _services.session.profileCacheOwner &&
      _scopeOwner == _services.session.me?.userId &&
      _scopeSession == _services.api.sessionGeneration &&
      _scopeCredential == _services.api.credentialEpoch;

  bool _ownsStory(Story story) =>
      _ownsScope &&
      _index >= 0 &&
      _index < _stories.length &&
      identical(_stories[_index], story);

  void _retireIfScopeChanged() {
    if (_ownsScope || _retired || !mounted) return;
    _retired = true;
    _retireReport();
    _retireViewers();
    _loadGeneration++;
    _progress.stop();
    setState(() {
      _stories = const [];
      _highlightTitle = null;
      _viewed.clear();
      _confirmedViewed.clear();
      _completionAttempted.clear();
      _viewConsent.clear();
      _videoEvidence.suspend();
      _videoClock.stop();
      _frameGeneration++;
      _contentReady = false;
      _index = 0;
      _loading = false;
      _unavailable = true;
      _error = null;
    });
  }

  /// The highlight's title, shown above the author's name while playing a highlight.
  String? _highlightTitle;

  /// An unavailable story or highlight. The reader does not distinguish why it cannot be opened.
  bool _unavailable = false;

  @override
  void initState() {
    super.initState();
    // An unavailable link may close without ever starting playback.
    _progress = AnimationController(vsync: this)
      ..addStatusListener(_onProgressStatus);
    _services = NexoraScope.of(context);
    _scopeOwner = _services.session.profileCacheOwner;
    _scopeSession = _services.api.sessionGeneration;
    _scopeCredential = _services.api.credentialEpoch;
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    _lifecycle = AppLifecycleListener(
      onStateChange: (state) {
        if (!mounted) return;
        setState(() => _foreground = state == AppLifecycleState.resumed);
        _syncClock();
      },
    );
    _services.session.addListener(_retireIfScopeChanged);
    _scopeEpoch = _services.api.credentialEpochChanges.listen(
      (_) => _retireIfScopeChanged(),
    );
    _load();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _routeVisible = ModalRoute.of(context)?.isCurrent ?? true;
    _syncClock();
  }

  @override
  void didUpdateWidget(StoryViewerScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.userId != widget.userId ||
        oldWidget.storyId != widget.storyId ||
        oldWidget.highlightId != widget.highlightId) {
      _retireReport();
      _retireViewers();
      _loadGeneration++;
      _progress.stop();
      _stories = const [];
      _viewed.clear();
      _confirmedViewed.clear();
      _completionAttempted.clear();
      _viewConsent.clear();
      _videoEvidence.suspend();
      _videoClock.stop();
      _frameGeneration++;
      _contentReady = false;
      _index = 0;
      _highlightTitle = null;
      if (_ownsScope) _load();
    }
  }

  void _retireReport() {
    _reportExpiry?.cancel();
    _reportExpiry = null;
    final signal = _reportRetired;
    _reportRetired = null;
    _reportBusy = false;
    if (signal != null && !signal.value) signal.value = true;
  }

  void _retireViewers() {
    final signal = _viewersRetired;
    // Retire callbacks synchronously. The sheet lives in a different overlay
    // subtree, so redraw after the current frame even on a route reuse build.
    _viewersRetired = null;
    if (signal != null && !signal.value) {
      _viewerRedraws.add(signal);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_viewerRedraws.remove(signal)) signal.value = true;
      });
      WidgetsBinding.instance.ensureVisualUpdate();
    }
  }

  @override
  void dispose() {
    _services.session.removeListener(_retireIfScopeChanged);
    _scopeEpoch?.cancel();
    _lifecycle.dispose();
    _videoClock.stop();
    _retireReport();
    _retireViewers();
    _progress.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (!_ownsScope) return;
    _retireReport();
    _retireViewers();
    final generation = ++_loadGeneration;
    _progress.stop();
    bool current() => _ownsScope && generation == _loadGeneration;
    setState(() {
      _loading = true;
      _error = null;
      _unavailable = false;
    });
    final service = _services.stories;
    try {
      final List<Story> stories;
      String? title;
      if (widget.highlightId != null) {
        final detail = await service.highlight(widget.highlightId!);
        if (!current()) return;
        if (detail.highlight.id != widget.highlightId) {
          throw const FormatException('Invalid highlight receipt.');
        }
        title = detail.highlight.title;
        stories = detail.stories;
      } else if (widget.storyId != null) {
        final story = await service.byId(widget.storyId!);
        if (!current()) return;
        if (story.id != widget.storyId) {
          throw const FormatException('Invalid story receipt.');
        }
        stories = [story];
      } else {
        stories = await service.byAuthor(widget.userId!);
        if (!current()) return;
        if (stories.any((s) => s.authorId != widget.userId)) {
          throw const FormatException('Invalid author receipt.');
        }
      }
      if (!current()) return;
      setState(() {
        _highlightTitle = title;
        _stories = stories;
        _loading = false;
        // Resume at the first unwatched story rather than restarting from the beginning — the tray
        // promised "3 new", so opening on story one would make that count meaningless. A highlight is a
        // curated sequence and always starts at its beginning.
        _index = widget.userId == null || stories.isEmpty
            ? 0
            : stories
                  .indexWhere((story) => !story.viewerHasViewed)
                  .clamp(0, stories.length - 1);
        if (_index < 0) _index = 0;
      });
      if (_stories.isNotEmpty) _startCurrent();
    } catch (error) {
      if (!current()) return;
      setState(() {
        final unavailable =
            error is ApiException &&
            ((widget.userId == null && error.status == 404) ||
                (widget.storyId != null &&
                    error.status == 410 &&
                    error.code == 'STORY_EXPIRED'));
        if (unavailable) {
          // Use the same neutral screen as 404. Expiry is not proof of prior visibility.
          _unavailable = true;
        } else {
          _error = error;
        }
        _loading = false;
      });
    }
  }

  bool _visible(Story story) =>
      _ownsStory(story) &&
      _foreground &&
      _routeVisible &&
      !_overlayPaused &&
      !_pressPaused &&
      !_replyPaused;

  void _syncClock() {
    if (!_ownsScope || _index < 0 || _index >= _stories.length) {
      _progress.stop();
      return;
    }
    final story = _stories[_index];
    if (!_visible(story)) {
      _videoEvidence.suspend();
      _progress.stop();
      return;
    }
    if (!_contentReady || story.isVideo) {
      _progress.stop();
      return;
    }
    _registerVisible(story);
    if (!_progress.isAnimating && _progress.value < 1) _progress.forward();
  }

  void _setOverlayPaused(Story story, bool paused) {
    if (!_ownsStory(story)) return;
    setState(() => _overlayPaused = paused);
    _syncClock();
  }

  void _startCurrent() {
    if (!_ownsScope || _index < 0 || _index >= _stories.length) return;
    final story = _stories[_index];
    _frameGeneration++;
    _contentReady = false;
    _videoEvidence = StoryPlaybackEvidence();
    _videoClock
      ..reset()
      ..start();
    _overlayPaused = _pressPaused = _replyPaused = false;
    _progress
      ..stop()
      ..duration = story.displayDuration
      ..value = 0;
    // Only the actual rendered content/player will start the visible clock.
  }

  void _scheduleVisible(Story story, {bool playingVideo = false}) {
    final generation = _frameGeneration;
    if (!_ownsStory(story) || _contentReady) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_ownsStory(story) ||
          generation != _frameGeneration ||
          _contentReady) {
        return;
      }
      if (playingVideo && !_visible(story)) return;
      _contentReady = true;
      if (playingVideo) {
        _registerVisible(story);
      } else {
        _syncClock();
      }
    });
  }

  void _registerVisible(Story story) {
    final owner = _scopeOwner;
    if (owner == null ||
        !_visible(story) ||
        !_contentReady ||
        !StoryService.reportableStoryIdentity(story, owner) ||
        !_viewed.add(story.id)) {
      return;
    }
    final generation = _frameGeneration,
        position = _index,
        analytics = _services.analytics;
    final consent = analytics.mayCollectVideoTelemetry
        ? analytics.feedTelemetryEpoch
        : null;
    unawaited(() async {
      final received = await _services.stories.markViewedExact(story, owner);
      if (!received || !_ownsStory(story) || generation != _frameGeneration) {
        return;
      }
      _confirmedViewed.add(story.id);
      if (consent != null) _viewConsent[story.id] = consent;
      if (consent != null &&
          analytics.mayCollectVideoTelemetry &&
          analytics.feedTelemetryEpoch == consent) {
        analytics.record(
          'story_viewed',
          properties: {
            'storyId': story.id,
            'authorId': story.authorId,
            'position': position,
          },
        );
      }
    }());
  }

  void _registerCompletion(Story story, Duration watched) {
    final owner = _scopeOwner;
    if (owner == null ||
        !_visible(story) ||
        !_contentReady ||
        watched <= Duration.zero ||
        !_confirmedViewed.contains(story.id) ||
        !StoryService.reportableStoryIdentity(story, owner) ||
        !_completionAttempted.add(story.id)) {
      return;
    }
    final routeGeneration = _loadGeneration,
        position = _index,
        analytics = _services.analytics;
    final consent = _viewConsent[story.id];
    unawaited(() async {
      final received = await _services.stories.markViewedExact(
        story,
        owner,
        completed: true,
      );
      // The completed event is frozen to a genuinely watched earlier frame.
      // Advancing within the same current viewer is not reattribution; a
      // retired route, owner, credential or changed consent refuses it.
      if (!received ||
          !_ownsScope ||
          routeGeneration != _loadGeneration ||
          consent == null ||
          !analytics.mayCollectVideoTelemetry ||
          analytics.feedTelemetryEpoch != consent) {
        return;
      }
      analytics.record(
        'story_completed',
        properties: {
          'storyId': story.id,
          'watchedMs': watched.inMilliseconds,
          'segmentIndex': position,
        },
      );
    }());
  }

  void _onVideoEvidence(Story story, VideoPlayerValue value) {
    if (!_ownsStory(story)) return;
    final visible = _visible(story);
    if (value.hasError || !value.isInitialized) {
      _videoEvidence.suspend();
      return;
    }
    final positive = _videoEvidence.observe(
      position: value.position,
      duration: value.duration,
      elapsed: _videoClock.elapsed,
      visible: visible,
      playing: value.isPlaying,
      buffering: value.isBuffering,
    );
    if (!visible) return;
    if (value.duration > Duration.zero) {
      _progress.value =
          (value.position.inMicroseconds / value.duration.inMicroseconds).clamp(
            0.0,
            1.0,
          );
    }
    if (positive) _scheduleVisible(story, playingVideo: true);
  }

  void _onVideoCompleted(Story story) {
    if (!_visible(story)) return;
    if (_videoEvidence.completeAtNativeEnd()) {
      _registerCompletion(story, _videoEvidence.watched);
    }
    _advance();
  }

  void _onProgressStatus(AnimationStatus status) {
    if (!_ownsScope ||
        _index < 0 ||
        _index >= _stories.length ||
        status != AnimationStatus.completed) {
      return;
    }
    final story = _stories[_index];
    if (!story.isVideo && _contentReady && _visible(story)) {
      // Only the actual continuously visible text/photo display clock ran.
      _registerCompletion(story, story.displayDuration);
      _advance();
    }
  }

  void _advance() {
    if (!_ownsScope || _stories.isEmpty) return;
    _retireReport();
    _retireViewers();
    if (_index + 1 >= _stories.length) {
      if (context.canPop()) {
        context.pop();
      } else {
        context.go('/feed');
      }
      return;
    }
    setState(() => _index += 1);
    _startCurrent();
  }

  void _back() {
    if (!_ownsScope || _stories.isEmpty) return;
    _retireReport();
    _retireViewers();
    if (_index == 0) {
      _progress.value = 0;
      _syncClock();
      return;
    }
    setState(() => _index -= 1);
    _startCurrent();
  }

  Future<void> _reportStory(Story story) async {
    final owner = _scopeOwner;
    if (!_ownsStory(story) || owner == null || _reportBusy) return;
    if (!StoryService.reportableStoryIdentity(story, owner)) {
      showMessage(
        context,
        L10n.of(context).storyUnavailableBody,
        isError: true,
      );
      return;
    }
    final signal = ValueNotifier<bool>(false),
        generation = _loadGeneration,
        l = L10n.of(context);
    _reportRetired = signal;
    bool current() =>
        _ownsStory(story) &&
        generation == _loadGeneration &&
        identical(_reportRetired, signal) &&
        !signal.value &&
        StoryService.reportableStoryIdentity(story, owner);
    _setOverlayPaused(story, true);
    setState(() => _reportBusy = true);
    _reportExpiry = Timer(story.expiresAt!.difference(DateTime.now()), () {
      if (mounted && identical(_reportRetired, signal) && !signal.value) {
        signal.value = true;
        setState(() {});
      }
    });
    try {
      final visible = await _services.stories.verifyStoryReportIdentity(
        story,
        owner,
      );
      if (!mounted || !current()) return;
      if (!visible) {
        showMessage(context, l.storyUnavailableBody, isError: true);
        return;
      }
      await showReportSheet(
        context,
        targetType: 'STORY',
        targetId: story.id,
        sourceSurface: 'STORIES',
        targetScopeCurrent: current,
        targetScopeRetired: signal,
        targetPreflight: () async {
          if (!current()) return false;
          final visible = await _services.stories.verifyStoryReportIdentity(
            story,
            owner,
          );
          return current() && visible;
        },
      );
    } finally {
      if (identical(_reportRetired, signal)) {
        _reportExpiry?.cancel();
        _reportExpiry = null;
        _reportRetired = null;
        if (mounted) {
          setState(() => _reportBusy = false);
          if (_ownsStory(story)) _setOverlayPaused(story, false);
        }
      }
      signal.dispose();
    }
  }

  Future<void> _showViewers(Story story) async {
    final scope = SensitiveActionScope(_services);
    if (!_ownsStory(story) ||
        story.authorId != _scopeOwner ||
        !scope.current ||
        _viewersRetired != null) {
      return;
    }
    final signal = ValueNotifier(false);
    _viewersRetired = signal;
    bool current() =>
        mounted &&
        _ownsStory(story) &&
        scope.current &&
        identical(_viewersRetired, signal) &&
        !signal.value;
    _setOverlayPaused(story, true);
    try {
      final initial = await _services.stories.viewersPage(story.id);
      if (!mounted || !current()) return;
      final l10n = L10n.of(context);
      final unavailable = SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(Space.x32),
          child: Text(l10n.storyUnavailableBody),
        ),
      );
      await showModalBottomSheet<void>(
        context: context,
        builder: (context) => ScopedSensitiveContent(
          scope: scope,
          retired: unavailable,
          child: ValueListenableBuilder<bool>(
            valueListenable: signal,
            builder: (_, retired, child) =>
                retired || !current() ? unavailable : child!,
            child: _StoryViewersList(
              initial: initial,
              current: current,
              load: (cursor) =>
                  _services.stories.viewersPage(story.id, cursor: cursor),
            ),
          ),
        ),
      );
    } catch (error) {
      if (mounted && current()) {
        showMessage(context, describeError(error), isError: true);
      }
    } finally {
      if (identical(_viewersRetired, signal)) {
        _viewersRetired = null;
        if (mounted && _ownsStory(story)) _setOverlayPaused(story, false);
      }
      _viewerRedraws.remove(signal);
      signal.dispose();
    }
  }

  Future<void> _delete(Story story) async {
    final scope = SensitiveActionScope(_services);
    if (!_ownsStory(story) || story.authorId != _scopeOwner || !scope.current) {
      return;
    }
    _setOverlayPaused(story, true);
    final l10n = L10n.of(context);
    final ok =
        await showDialog<bool>(
          context: context,
          builder: (context) => ScopedSensitiveContent(
            scope: scope,
            retired: AlertDialog(
              content: Text(l10n.storyUnavailableBody),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionCancel),
                ),
              ],
            ),
            child: AlertDialog(
              title: Text(l10n.storyViewerDeleteTitle),
              content: Text(l10n.storyViewerDeleteBody),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(context).pop(false),
                  child: Text(l10n.actionCancel),
                ),
                TextButton(
                  onPressed: () {
                    if (scope.current) Navigator.of(context).pop(true);
                  },
                  style: TextButton.styleFrom(
                    foregroundColor: context.colors.danger,
                  ),
                  child: Text(l10n.actionDelete),
                ),
              ],
            ),
          ),
        ) ??
        false;
    if (!ok) {
      if (mounted && _ownsStory(story)) _setOverlayPaused(story, false);
      return;
    }
    if (!mounted || !_ownsStory(story)) return;
    if (!scope.current) {
      _setOverlayPaused(story, false);
      return;
    }
    final stories = _services.stories;
    try {
      await stories.delete(story.id);
      if (!mounted || !_ownsStory(story)) return;
      if (!scope.current) {
        _setOverlayPaused(story, false);
        return;
      }
      setState(
        () => _stories = _stories.where((s) => s.id != story.id).toList(),
      );
      if (_stories.isEmpty) {
        if (context.canPop()) {
          context.pop();
        } else {
          context.go('/feed');
        }
        return;
      }
      setState(() => _index = _index.clamp(0, _stories.length - 1));
      _startCurrent();
    } catch (error) {
      if (mounted && _ownsStory(story)) {
        if (scope.current) {
          showMessage(context, describeError(error), isError: true);
        }
        _setOverlayPaused(story, false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if (!_ownsScope) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
        ),
        body: EmptyStateView(
          title: l10n.storyUnavailableTitle,
          message: l10n.storyUnavailableBody,
          icon: Icons.auto_stories_outlined,
        ),
      );
    }
    if (_loading) {
      return const Scaffold(
        backgroundColor: Colors.black,
        body: LoadingState(),
      );
    }
    if (_error != null) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
        ),
        body: ErrorStateView(error: _error!, onRetry: _load),
      );
    }
    if (_unavailable || _stories.isEmpty) {
      final (title, body) = _unavailable
          ? (l10n.storyUnavailableTitle, l10n.storyUnavailableBody)
          : widget.highlightId != null
          ? (_highlightTitle ?? l10n.highlightsTitle, l10n.highlightEmpty)
          : (l10n.storyViewerEmptyTitle, l10n.storyViewerEmptyBody);
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
        ),
        body: EmptyStateView(
          title: title,
          message: body,
          icon: Icons.auto_stories_outlined,
        ),
      );
    }

    final story = _stories[_index];
    final isOwn = _scopeOwner == story.authorId;

    return Scaffold(
      backgroundColor: Colors.black,
      // The frame's own tap zones sit *under* the stickers and the reply bar, so tapping a poll answer, a
      // mention or the reply field acts on that control and never also skips to the next story.
      body: Stack(
        fit: StackFit.expand,
        children: [
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapUp: (details) {
              final width = MediaQuery.of(context).size.width;
              // "Back" is the leading edge, which is the right-hand side in a right-to-left language.
              final rtl = Directionality.of(context) == TextDirection.rtl;
              final dx = details.globalPosition.dx;
              if (rtl ? dx > width * 0.7 : dx < width * 0.3) {
                _back();
              } else {
                _advance();
              }
            },
            onLongPressStart: (_) {
              if (_ownsStory(story)) {
                setState(() => _pressPaused = true);
                _syncClock();
              }
            },
            onLongPressEnd: (_) {
              if (_ownsStory(story)) {
                setState(() => _pressPaused = false);
                _syncClock();
              }
            },
            child: _content(story),
          ),
          StoryStickerLayer(
            key: ValueKey('stickers-${story.id}'),
            story: story,
            isCurrent: () => _ownsStory(story),
            onChanged: () {
              if (_ownsStory(story)) setState(() {});
            },
          ),
          SafeArea(
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: Space.x8,
                    vertical: Space.x8,
                  ),
                  child: Row(
                    children: [
                      for (var i = 0; i < _stories.length; i++)
                        Expanded(
                          child: Container(
                            height: 2.5,
                            margin: const EdgeInsets.symmetric(horizontal: 1.5),
                            decoration: BoxDecoration(
                              color: Colors.white24,
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: i < _index
                                ? Container(
                                    decoration: BoxDecoration(
                                      color: Colors.white,
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                  )
                                : i == _index
                                ? AnimatedBuilder(
                                    animation: _progress,
                                    builder: (context, _) =>
                                        FractionallySizedBox(
                                          alignment:
                                              AlignmentDirectional.centerStart,
                                          widthFactor: _progress.value,
                                          child: Container(
                                            decoration: BoxDecoration(
                                              color: Colors.white,
                                              borderRadius:
                                                  BorderRadius.circular(999),
                                            ),
                                          ),
                                        ),
                                  )
                                : null,
                          ),
                        ),
                    ],
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x12),
                  child: Row(
                    children: [
                      Avatar(
                        label: story.authorTitle,
                        seed: story.authorId,
                        size: 32,
                      ),
                      const SizedBox(width: Space.x8),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (_highlightTitle != null)
                              Text(
                                _highlightTitle!,
                                style: const TextStyle(
                                  color: Colors.white70,
                                  fontSize: 11,
                                ),
                              ),
                            Text(
                              story.authorTitle,
                              style: const TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w600,
                                fontSize: 14,
                              ),
                            ),
                            Text(
                              relativeTime(story.createdAt),
                              style: const TextStyle(
                                color: Colors.white70,
                                fontSize: 11,
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (isOwn) ...[
                        IconButton(
                          onPressed: () => _showViewers(story),
                          icon: const Icon(
                            Icons.visibility_outlined,
                            color: Colors.white,
                          ),
                          tooltip: l10n.storiesViewers,
                        ),
                        IconButton(
                          onPressed: () => _delete(story),
                          icon: const Icon(
                            Icons.delete_outline,
                            color: Colors.white,
                          ),
                          tooltip: l10n.actionDelete,
                        ),
                      ],
                      if (!isOwn &&
                          StoryService.reportableStoryIdentity(
                            story,
                            _scopeOwner,
                          ))
                        IconButton(
                          key: ValueKey('story-report-${story.id}'),
                          onPressed: _reportBusy
                              ? null
                              : () => _reportStory(story),
                          icon: const Icon(
                            Icons.flag_outlined,
                            color: Colors.white,
                          ),
                          tooltip: l10n.actionReport,
                        ),
                      IconButton(
                        onPressed: () {
                          if (context.canPop()) {
                            context.pop();
                          } else {
                            context.go('/feed');
                          }
                        },
                        icon: const Icon(Icons.close, color: Colors.white),
                        tooltip: l10n.actionClose,
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          if (isOwn)
            PositionedDirectional(
              bottom: 0,
              start: 0,
              end: 0,
              child: SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(Space.x16),
                  child: Text(
                    l10n.storyViewerViewCount(story.viewCount),
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white70, fontSize: 12),
                  ),
                ),
              ),
            )
          else
            PositionedDirectional(
              bottom: 0,
              start: 0,
              end: 0,
              child: SafeArea(
                child: Padding(
                  padding: EdgeInsets.fromLTRB(
                    Space.x12,
                    Space.x8,
                    Space.x12,
                    Space.x8 + MediaQuery.of(context).viewInsets.bottom,
                  ),
                  child: StoryReplyBar(
                    story: story,
                    isCurrent: () => _ownsStory(story),
                    // Typing or choosing a reaction holds the frame; letting go resumes it.
                    onFocusChanged: (focused) {
                      if (!_ownsStory(story)) return;
                      setState(() => _replyPaused = focused);
                      _syncClock();
                    },
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _content(Story story) {
    if (story.isText) {
      if (story.textBody?.trim().isNotEmpty == true) _scheduleVisible(story);
      return Container(
        // A background token resolved against the palette rather than a raw colour, so a text story
        // respects the theme instead of being a hardcoded slab.
        color: _backgroundFor(context, story.background),
        alignment: Alignment.center,
        padding: const EdgeInsets.all(Space.x32),
        child: Text(
          story.textBody ?? '',
          textAlign: TextAlign.center,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 24,
            height: 1.35,
            fontWeight: FontWeight.w600,
          ),
        ),
      );
    }

    final media = story.media;
    if (story.isVideo && media != null && media.playbackUrl != null) {
      // Keyed by story so moving to the next frame disposes this player rather than reusing it. The
      // viewer's own progress bar runs for the clip's duration (`displayDuration`) and owns the taps.
      return AssetVideoPlayer(
        key: ValueKey('story-video-${story.id}'),
        asset: media,
        interactive: false,
        autoplay: _visible(story),
        onPlaybackEvidence: (value) => _onVideoEvidence(story, value),
        onCompleted: () => _onVideoCompleted(story),
      );
    }
    final saveData = NexoraScope.of(context).dataSaver.active;
    final url = media
        ?.renditionFor(targetWidth: MediaAsset.imageWidth(saveData: saveData))
        ?.url;
    if (url == null) {
      return Container(
        color: Colors.black,
        alignment: Alignment.center,
        child: story.media?.isPending == true
            ? Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const CircularProgressIndicator(color: Colors.white24),
                  const SizedBox(height: Space.x12),
                  Text(
                    L10n.of(context).mediaStillProcessing,
                    style: const TextStyle(color: Colors.white54, fontSize: 13),
                  ),
                ],
              )
            : const Icon(
                Icons.broken_image_outlined,
                color: Colors.white38,
                size: 36,
              ),
      );
    }

    return CachedNetworkImage(
      key: ValueKey(('story-photo', story.id, _frameGeneration)),
      imageUrl: url,
      fit: BoxFit.contain,
      imageBuilder: (context, provider) {
        _scheduleVisible(story);
        return Image(image: provider, fit: BoxFit.contain);
      },
      placeholder: (context, _) =>
          const Center(child: CircularProgressIndicator(color: Colors.white24)),
      errorWidget: (context, _, _) => const Center(
        child: Icon(
          Icons.broken_image_outlined,
          color: Colors.white38,
          size: 36,
        ),
      ),
    );
  }

  /// Palette tokens from mobile and `#RRGGBB` from the web — see [storyBackground].
  static Color _backgroundFor(BuildContext context, String? token) =>
      storyBackground(context, token);
}

/// The already-open viewer sheet follows only the selected story's continuation.
class _StoryViewersList extends StatefulWidget {
  const _StoryViewersList({
    required this.initial,
    required this.current,
    required this.load,
  });
  final CursorPage<StoryViewer> initial;
  final bool Function() current;
  final Future<CursorPage<StoryViewer>> Function(String?) load;

  @override
  State<_StoryViewersList> createState() => _StoryViewersListState();
}

class _StoryViewersListState extends State<_StoryViewersList> {
  late List<StoryViewer> _rows = widget.initial.items;
  late String? _next = widget.initial.nextCursor;
  final _consumed = <String>{};
  bool _loading = false, _failed = false;

  Future<void> _load({bool restart = false}) async {
    final cursor = restart ? null : _next;
    if (!widget.current() || _loading || (!restart && cursor == null)) return;
    setState(() => _loading = true);
    try {
      final page = await widget.load(cursor);
      if (!mounted || !widget.current()) return;
      final ids = _rows.map((row) => row.userId).toSet();
      if (!restart &&
          ((page.nextCursor != null && _consumed.contains(page.nextCursor)) ||
              page.items.any((row) => ids.contains(row.userId)))) {
        throw const FormatException('Invalid story viewer continuation');
      }
      setState(() {
        if (restart) {
          _consumed.clear();
          _rows = page.items;
        } else {
          _consumed.add(cursor!);
          _rows = List.unmodifiable([..._rows, ...page.items]);
        }
        _next = page.nextCursor;
        _failed = false;
      });
    } catch (_) {
      if (mounted && widget.current()) {
        setState(() {
          _rows = const [];
          _next = null;
          _consumed.clear();
          _failed = true;
        });
      }
    } finally {
      if (mounted && widget.current()) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    return SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: [
          if (!_failed)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Text(
                l.storyViewerLoadedCount(_rows.length),
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
          if (_rows.isEmpty && _next == null && !_failed)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: Text(l.storiesNoViewers, textAlign: TextAlign.center),
            ),
          for (final viewer in _rows)
            ListTile(
              leading: Avatar(
                label: viewer.title,
                seed: viewer.userId,
                size: 36,
              ),
              title: Text(viewer.title, style: const TextStyle(fontSize: 14)),
              subtitle: Text(
                '${relativeTime(viewer.viewedAt)} · ${viewer.completed ? l.storyViewerCompleted : l.storyViewerIncomplete}',
                style: TextStyle(color: context.colors.textMuted, fontSize: 12),
              ),
            ),
          if (_loading)
            const LoadingState()
          else if (_failed)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                onPressed: () => _load(restart: true),
                child: Text(l.storyViewerReloadViewers),
              ),
            )
          else if (_next != null)
            Padding(
              padding: const EdgeInsets.all(Space.x16),
              child: OutlinedButton(
                onPressed: _load,
                child: Text(l.storyViewerLoadMore),
              ),
            ),
        ],
      ),
    );
  }
}
