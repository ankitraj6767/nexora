import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/video_view.dart';
import 'story_interactions.dart';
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
  const StoryViewerScreen({super.key, required String this.userId}) : highlightId = null, storyId = null;

  const StoryViewerScreen.highlight({super.key, required String this.highlightId}) : userId = null, storyId = null;

  const StoryViewerScreen.single({super.key, required String this.storyId}) : userId = null, highlightId = null;

  final String? userId;
  final String? highlightId;
  final String? storyId;

  @override
  State<StoryViewerScreen> createState() => _StoryViewerScreenState();
}

class _StoryViewerScreenState extends State<StoryViewerScreen> with SingleTickerProviderStateMixin {
  late final AnimationController _progress;

  List<Story> _stories = const [];
  int _index = 0;
  bool _loading = true;
  Object? _error;
  final _viewed = <String>{};

  /// The highlight's title, shown above the author's name while playing a highlight.
  String? _highlightTitle;

  /// An unavailable story or highlight. The reader does not distinguish why it cannot be opened.
  bool _unavailable = false;

  @override
  void initState() {
    super.initState();
    // An unavailable link may close without ever starting playback.
    _progress = AnimationController(vsync: this)..addStatusListener(_onProgressStatus);
    _load();
  }

  @override
  void dispose() {
    _progress.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
      _unavailable = false;
    });
    final service = NexoraScope.of(context).stories;
    try {
      final List<Story> stories;
      if (widget.highlightId != null) {
        final detail = await service.highlight(widget.highlightId!);
        _highlightTitle = detail.highlight.title;
        stories = detail.stories;
      } else if (widget.storyId != null) {
        stories = [await service.byId(widget.storyId!)];
      } else {
        stories = await service.byAuthor(widget.userId!);
      }
      if (!mounted) return;
      setState(() {
        _stories = stories;
        _loading = false;
        // Resume at the first unwatched story rather than restarting from the beginning — the tray
        // promised "3 new", so opening on story one would make that count meaningless. A highlight is a
        // curated sequence and always starts at its beginning.
        _index = widget.userId == null
            ? 0
            : stories.indexWhere((story) => !story.viewerHasViewed).clamp(0, stories.length - 1);
        if (_index < 0) _index = 0;
      });
      if (_stories.isNotEmpty) _startCurrent();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        final unavailable = error is ApiException &&
            ((widget.userId == null && error.status == 404) ||
                (widget.storyId != null && error.status == 410 && error.code == 'STORY_EXPIRED'));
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

  void _startCurrent() {
    if (_index < 0 || _index >= _stories.length) return;
    final story = _stories[_index];
    final services = NexoraScope.of(context);
    _progress
      ..stop()
      ..duration = story.displayDuration;
    // Under data saver a video frame waits on its poster for a tap, and the clock waits with it (see the
    // player's `onStarted`); anything else starts at once.
    final waitsForTap = story.isVideo && services.dataSaver.active;
    if (waitsForTap) {
      _progress.value = 0;
    } else {
      _progress.forward(from: 0);
    }

    if (_viewed.add(story.id)) {
      services.stories.markViewed(story.id);
      services.analytics.record(
        'story_viewed',
        properties: {'storyId': story.id, 'authorId': story.authorId, 'position': _index},
      );
    }
  }

  void _onProgressStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed) {
      final story = _stories[_index];
      NexoraScope.of(context).analytics.record(
        'story_completed',
        properties: {'storyId': story.id, 'watchedMs': story.displayDuration.inMilliseconds, 'segmentIndex': _index},
      );
      _advance();
    }
  }

  void _advance() {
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
    if (_index == 0) {
      _progress.forward(from: 0);
      return;
    }
    setState(() => _index -= 1);
    _startCurrent();
  }

  Future<void> _showViewers(Story story) async {
    _progress.stop();
    try {
      final viewers = await NexoraScope.of(context).stories.viewers(story.id);
      if (!mounted) return;
      final l10n = L10n.of(context);
      await showModalBottomSheet<void>(
        context: context,
        builder: (context) => SafeArea(
          child: viewers.isEmpty
              ? Padding(
                  padding: const EdgeInsets.all(Space.x32),
                  child: Text(l10n.storiesNoViewers, textAlign: TextAlign.center),
                )
              : ListView(
                  shrinkWrap: true,
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Text(
                        l10n.storyViewerViewCount(viewers.length),
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                    for (final viewer in viewers)
                      ListTile(
                        leading: Avatar(label: viewer.title, seed: viewer.userId, size: 36),
                        title: Text(viewer.title, style: const TextStyle(fontSize: 14)),
                        subtitle: Text(
                          relativeTime(viewer.viewedAt),
                          style: TextStyle(color: context.colors.textMuted, fontSize: 12),
                        ),
                      ),
                  ],
                ),
        ),
      );
    } catch (error) {
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
    if (mounted) _progress.forward();
  }

  Future<void> _delete(Story story) async {
    _progress.stop();
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.storyViewerDeleteTitle,
      message: l10n.storyViewerDeleteBody,
      confirmLabel: l10n.actionDelete,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok) {
      if (mounted) _progress.forward();
      return;
    }
    if (!mounted) return;
    final stories = NexoraScope.of(context).stories;
    try {
      await stories.delete(story.id);
      if (!mounted) return;
      setState(() => _stories = _stories.where((s) => s.id != story.id).toList());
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
      if (mounted) showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if (_loading) {
      return const Scaffold(backgroundColor: Colors.black, body: LoadingState());
    }
    if (_error != null) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white),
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
        appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white),
        body: EmptyStateView(title: title, message: body, icon: Icons.auto_stories_outlined),
      );
    }

    final story = _stories[_index];
    final isOwn = NexoraScope.of(context).session.me?.userId == story.authorId;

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
            onLongPressStart: (_) => _progress.stop(),
            onLongPressEnd: (_) => _progress.forward(),
            child: _content(story),
          ),
          StoryStickerLayer(key: ValueKey('stickers-${story.id}'), story: story, onChanged: () => setState(() {})),
          SafeArea(
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x8),
                  child: Row(
                    children: [
                      for (var i = 0; i < _stories.length; i++)
                        Expanded(
                          child: Container(
                            height: 2.5,
                            margin: const EdgeInsets.symmetric(horizontal: 1.5),
                            decoration: BoxDecoration(color: Colors.white24, borderRadius: BorderRadius.circular(999)),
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
                                    builder: (context, _) => FractionallySizedBox(
                                      alignment: AlignmentDirectional.centerStart,
                                      widthFactor: _progress.value,
                                      child: Container(
                                        decoration: BoxDecoration(
                                          color: Colors.white,
                                          borderRadius: BorderRadius.circular(999),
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
                      Avatar(label: story.authorTitle, seed: story.authorId, size: 32),
                      const SizedBox(width: Space.x8),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (_highlightTitle != null)
                              Text(_highlightTitle!, style: const TextStyle(color: Colors.white70, fontSize: 11)),
                            Text(
                              story.authorTitle,
                              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600, fontSize: 14),
                            ),
                            Text(
                              relativeTime(story.createdAt),
                              style: const TextStyle(color: Colors.white70, fontSize: 11),
                            ),
                          ],
                        ),
                      ),
                      if (isOwn) ...[
                        IconButton(
                          onPressed: () => _showViewers(story),
                          icon: const Icon(Icons.visibility_outlined, color: Colors.white),
                          tooltip: l10n.storiesViewers,
                        ),
                        IconButton(
                          onPressed: () => _delete(story),
                          icon: const Icon(Icons.delete_outline, color: Colors.white),
                          tooltip: l10n.actionDelete,
                        ),
                      ],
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
                    // Typing or choosing a reaction holds the frame; letting go resumes it.
                    onFocusChanged: (focused) {
                      if (focused) {
                        _progress.stop();
                      } else if (mounted && !_progress.isAnimating) {
                        _progress.forward();
                      }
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
      return Container(
        // A background token resolved against the palette rather than a raw colour, so a text story
        // respects the theme instead of being a hardcoded slab.
        color: _backgroundFor(context, story.background),
        alignment: Alignment.center,
        padding: const EdgeInsets.all(Space.x32),
        child: Text(
          story.textBody ?? '',
          textAlign: TextAlign.center,
          style: const TextStyle(color: Colors.white, fontSize: 24, height: 1.35, fontWeight: FontWeight.w600),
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
        analyticsItemId: story.id,
        onStarted: () {
          // A data-saver frame's clock starts with the tap; for an autoplaying one it is already running.
          if (mounted && !_progress.isAnimating && _progress.value == 0) _progress.forward(from: 0);
        },
      );
    }
    final saveData = NexoraScope.of(context).dataSaver.active;
    final url = media?.renditionFor(targetWidth: MediaAsset.imageWidth(saveData: saveData))?.url;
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
            : const Icon(Icons.broken_image_outlined, color: Colors.white38, size: 36),
      );
    }

    return CachedNetworkImage(
      imageUrl: url,
      fit: BoxFit.contain,
      placeholder: (context, _) => const Center(child: CircularProgressIndicator(color: Colors.white24)),
      errorWidget: (context, _, _) =>
          const Center(child: Icon(Icons.broken_image_outlined, color: Colors.white38, size: 36)),
    );
  }

  /// Palette tokens from mobile and `#RRGGBB` from the web — see [storyBackground].
  static Color _backgroundFor(BuildContext context, String? token) => storyBackground(context, token);
}
