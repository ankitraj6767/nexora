import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/story.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../widgets/avatar.dart';
import '../../widgets/states.dart';
import '../../widgets/video_view.dart';

/// The full-screen story viewer.
///
/// Timing comes from the **server's** `expiresAt` and the media's own duration, never from a locally
/// derived clock: expiry is stored absolute at creation precisely so that shortening the platform's story
/// duration cannot retroactively expire a story somebody is mid-way through watching.
///
/// Tap right to advance, tap left to go back, hold to pause. A view is recorded once per story, on first
/// display, which is what drives the author's viewer list and the tray's unwatched ring.
class StoryViewerScreen extends StatefulWidget {
  const StoryViewerScreen({super.key, required this.userId});

  final String userId;

  @override
  State<StoryViewerScreen> createState() => _StoryViewerScreenState();
}

class _StoryViewerScreenState extends State<StoryViewerScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _progress =
      AnimationController(vsync: this)..addStatusListener(_onProgressStatus);

  List<Story> _stories = const [];
  int _index = 0;
  bool _loading = true;
  Object? _error;
  final _viewed = <String>{};

  @override
  void initState() {
    super.initState();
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
    });
    try {
      final stories = await NexoraScope.of(context).stories.byAuthor(widget.userId);
      if (!mounted) return;
      setState(() {
        _stories = stories;
        _loading = false;
        // Resume at the first unwatched story rather than restarting from the beginning — the tray
        // promised "3 new", so opening on story one would make that count meaningless.
        _index = stories.indexWhere((story) => !story.viewerHasViewed).clamp(0, stories.length - 1);
        if (_index < 0) _index = 0;
      });
      if (_stories.isNotEmpty) _startCurrent();
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = error;
        _loading = false;
      });
    }
  }

  void _startCurrent() {
    if (_index < 0 || _index >= _stories.length) return;
    final story = _stories[_index];
    _progress
      ..stop()
      ..duration = story.displayDuration
      ..forward(from: 0);

    if (_viewed.add(story.id)) {
      NexoraScope.of(context).stories.markViewed(story.id);
      NexoraScope.of(context).analytics.record('story_viewed', properties: {'storyId': story.id});
    }
  }

  void _onProgressStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed) {
      NexoraScope.of(context)
          .analytics
          .record('story_completed', properties: {'storyId': _stories[_index].id});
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
      await showModalBottomSheet<void>(
        context: context,
        builder: (context) => SafeArea(
          child: viewers.isEmpty
              ? Padding(
                  padding: const EdgeInsets.all(Space.x32),
                  child: Text(L10n.of(context).storiesNoViewers, textAlign: TextAlign.center),
                )
              : ListView(
                  shrinkWrap: true,
                  children: [
                    Padding(
                      padding: const EdgeInsets.all(Space.x16),
                      child: Text(
                        '${viewers.length} ${viewers.length == 1 ? 'view' : 'views'}',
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
    final ok = await confirmDestructive(
      context,
      title: 'Delete this story?',
      message: 'It disappears for everyone straight away.',
      confirmLabel: 'Delete',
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
    if (_stories.isEmpty) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(backgroundColor: Colors.black, foregroundColor: Colors.white),
        body: const EmptyStateView(
          title: 'No stories',
          message: 'These stories have expired or are not visible to you.',
          icon: Icons.auto_stories_outlined,
        ),
      );
    }

    final story = _stories[_index];
    final isOwn = NexoraScope.of(context).session.me?.userId == story.authorId;

    return Scaffold(
      backgroundColor: Colors.black,
      body: GestureDetector(
        onTapDown: (details) {
          final width = MediaQuery.of(context).size.width;
          if (details.globalPosition.dx < width * 0.3) {
            _back();
          } else {
            _advance();
          }
        },
        onLongPressStart: (_) => _progress.stop(),
        onLongPressEnd: (_) => _progress.forward(),
        child: Stack(
          fit: StackFit.expand,
          children: [
            _content(story),
            for (final sticker in story.stickers) _sticker(sticker),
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
                                          builder: (context, _) => FractionallySizedBox(
                                            alignment: Alignment.centerLeft,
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
                                style: const TextStyle(color: Colors.white70, fontSize: 11),
                              ),
                            ],
                          ),
                        ),
                        if (isOwn) ...[
                          IconButton(
                            onPressed: () => _showViewers(story),
                            icon: const Icon(Icons.visibility_outlined, color: Colors.white),
                            tooltip: L10n.of(context).storiesViewers,
                          ),
                          IconButton(
                            onPressed: () => _delete(story),
                            icon: const Icon(Icons.delete_outline, color: Colors.white),
                            tooltip: 'Delete',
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
                          tooltip: 'Close',
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            if (isOwn)
              Positioned(
                bottom: 0,
                left: 0,
                right: 0,
                child: SafeArea(
                  child: Padding(
                    padding: const EdgeInsets.all(Space.x16),
                    child: Text(
                      '${story.viewCount} ${story.viewCount == 1 ? 'view' : 'views'}',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Colors.white70, fontSize: 12),
                    ),
                  ),
                ),
              ),
          ],
        ),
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
      );
    }
    final url = media?.renditionFor(targetWidth: 1080)?.url;
    if (url == null) {
      return Container(
        color: Colors.black,
        alignment: Alignment.center,
        child: story.media?.isPending == true
            ? const Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  CircularProgressIndicator(color: Colors.white24),
                  SizedBox(height: Space.x12),
                  Text('Still processing', style: TextStyle(color: Colors.white54, fontSize: 13)),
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

  Widget _sticker(StorySticker sticker) {
    // Fractional positions, so a sticker lands in the same place on a phone and a tablet.
    return Align(
      alignment: Alignment(sticker.x * 2 - 1, sticker.y * 2 - 1),
      child: Transform.rotate(
        angle: sticker.rotation ?? 0,
        child: Transform.scale(
          scale: sticker.scale ?? 1,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x4),
            decoration: BoxDecoration(
              color: Colors.black54,
              borderRadius: BorderRadius.circular(Radii.sm),
            ),
            child: Text(
              sticker.kind == 'MENTION' ? '@${sticker.text ?? ''}' : (sticker.text ?? ''),
              style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600),
            ),
          ),
        ),
      ),
    );
  }

  static Color _backgroundFor(BuildContext context, String? token) {
    final colors = context.colors;
    return switch (token) {
      'ACCENT' => colors.accent,
      'SUCCESS' => colors.success,
      'WARNING' => colors.warning,
      'DANGER' => colors.danger,
      'INK' => colors.text,
      _ => colors.accent,
    };
  }
}
