import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../services/services.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';
import '../../widgets/ephemeral_media_image.dart';
import '../../widgets/video_view.dart';

/// What `/media-viewer` is opened with when the caller already holds the assets.
class MediaViewerArgs {
  const MediaViewerArgs({
    required this.media,
    this.initialIndex = 0,
    this.heroTagPrefix,
  });

  final List<MediaAsset> media;
  final int initialIndex;

  /// When set, each asset animates from the tile tagged `'$heroTagPrefix-${asset.id}'` (see [mediaHeroTag]).
  final String? heroTagPrefix;
}

/// The hero tag a tile and the viewer agree on.
///
/// Prefixed per *card instance* by the caller, not just by asset id: the same post can be alive in two
/// places at once (a feed tab kept alive behind another, a profile branch), and two heroes sharing a tag
/// inside one route is an assertion failure rather than a missed animation.
String mediaHeroTag(String prefix, String assetId) => '$prefix-$assetId';

/// The page for `/media-viewer`: transparent and fading, so swipe-to-dismiss can reveal the screen
/// underneath instead of a black void.
Page<void> mediaViewerPage(GoRouterState state) {
  final extra = state.extra;
  final child = extra is MediaViewerArgs
      ? MediaViewerScreen(
          media: extra.media,
          initialIndex: extra.initialIndex,
          heroTagPrefix: extra.heroTagPrefix,
        )
      : _MediaViewerLoader(assetId: state.uri.queryParameters['asset']);
  return CustomTransitionPage<void>(
    key: state.pageKey,
    opaque: false,
    barrierColor: Colors.transparent,
    transitionDuration: const Duration(milliseconds: 220),
    reverseTransitionDuration: const Duration(milliseconds: 180),
    transitionsBuilder: (context, animation, secondary, child) =>
        FadeTransition(opacity: animation, child: child),
    child: child,
  );
}

/// `/media-viewer?asset={id}` — the replayable form, which fetches the one asset.
class _MediaViewerLoader extends StatefulWidget {
  const _MediaViewerLoader({required this.assetId});

  final String? assetId;

  @override
  State<_MediaViewerLoader> createState() => _MediaViewerLoaderState();
}

class _MediaViewerLoaderState extends State<_MediaViewerLoader> {
  MediaAsset? _asset;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final id = widget.assetId;
    if (id == null || id.isEmpty) {
      setState(() => _error = StateError('missing asset'));
      return;
    }
    try {
      final asset = await NexoraScope.of(context).media.byId(id);
      if (mounted) setState(() => _asset = asset);
    } catch (error) {
      if (mounted) setState(() => _error = error);
    }
  }

  @override
  Widget build(BuildContext context) {
    final asset = _asset;
    if (asset != null) return MediaViewerScreen(media: [asset]);
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
      ),
      body: _error != null
          ? ErrorStateView(error: _error!, onRetry: _load)
          : const Center(
              child: CircularProgressIndicator(color: Colors.white24),
            ),
    );
  }
}

/// Full-screen media: swipe between items, pinch to zoom, drag down (or up) to dismiss, and video playback
/// through the same HLS player the feed uses.
///
/// Alt text is shown to everybody rather than hidden: it is usually the only description of an image that
/// exists, it is useful on a slow connection, and surfacing it is what makes authors write it.
///
/// Dismissal is disabled while zoomed. A drag on a zoomed image is a pan, and treating it as "close" would
/// throw the person out of the detail they zoomed in to read.
class MediaViewerScreen extends StatefulWidget {
  const MediaViewerScreen({
    super.key,
    required this.media,
    this.initialIndex = 0,
    this.heroTagPrefix,
    this.ephemeral = false,
  });

  final List<MediaAsset> media;
  final int initialIndex;
  final String? heroTagPrefix;
  final bool ephemeral;

  @override
  State<MediaViewerScreen> createState() => _MediaViewerScreenState();
}

class _MediaViewerScreenState extends State<MediaViewerScreen> {
  late final PageController _pages = PageController(initialPage: _initial);
  late int _index = _initial;
  final Map<int, TransformationController> _zoom = {};

  /// Vertical drag offset for swipe-to-dismiss.
  double _drag = 0;
  bool _zoomed = false;

  int get _initial => widget.media.isEmpty
      ? 0
      : widget.initialIndex.clamp(0, widget.media.length - 1);

  static const _dismissDistance = 120.0;

  @override
  void dispose() {
    _pages.dispose();
    for (final controller in _zoom.values) {
      controller.dispose();
    }
    super.dispose();
  }

  TransformationController _zoomFor(int index) => _zoom.putIfAbsent(index, () {
    final controller = TransformationController();
    controller.addListener(() {
      final zoomed = controller.value.getMaxScaleOnAxis() > 1.01;
      if (zoomed != _zoomed && index == _index) {
        setState(() => _zoomed = zoomed);
      }
    });
    return controller;
  });

  void _close() {
    if (context.canPop()) {
      context.pop();
    } else {
      Navigator.of(context).maybePop();
    }
  }

  void _onDragUpdate(DragUpdateDetails details) {
    if (_zoomed) return;
    setState(() => _drag += details.delta.dy);
  }

  void _onDragEnd(DragEndDetails details) {
    if (_zoomed) return;
    final velocity = details.primaryVelocity ?? 0;
    if (_drag.abs() > _dismissDistance || velocity.abs() > 900) {
      _close();
    } else {
      setState(() => _drag = 0);
    }
  }

  void _toggleZoom(int index) {
    final controller = _zoomFor(index);
    // Double-tap zooms to 2.5x around the centre, or back out. Pinch remains the precise control; this is
    // the one-handed one.
    controller.value = _zoomed
        ? Matrix4.identity()
        : (Matrix4.identity()..scaleByDouble(2.5, 2.5, 1, 1));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    if (widget.media.isEmpty) {
      return Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
        ),
        body: Center(
          child: Text(
            l10n.mediaViewerNothing,
            style: const TextStyle(color: Colors.white70),
          ),
        ),
      );
    }

    final asset = widget.media[_index];
    final altText = asset.altText;
    final progress = (_drag.abs() / (_dismissDistance * 2.5)).clamp(0.0, 1.0);

    return Scaffold(
      backgroundColor: Colors.black.withValues(alpha: 1 - progress),
      appBar: AppBar(
        backgroundColor: Colors.transparent,
        foregroundColor: Colors.white,
        elevation: 0,
        leading: IconButton(
          icon: const Icon(Icons.close),
          tooltip: l10n.actionClose,
          onPressed: _close,
        ),
        title: widget.media.length > 1
            ? Text(l10n.mediaViewerPosition(_index + 1, widget.media.length))
            : null,
      ),
      extendBodyBehindAppBar: true,
      body: Column(
        children: [
          Expanded(
            child: GestureDetector(
              onVerticalDragUpdate: _zoomed ? null : _onDragUpdate,
              onVerticalDragEnd: _zoomed ? null : _onDragEnd,
              child: Transform.translate(
                offset: Offset(0, _drag),
                child: PageView.builder(
                  controller: _pages,
                  // Paging off while zoomed, for the same reason dismissal is: the drag is a pan.
                  physics: _zoomed
                      ? const NeverScrollableScrollPhysics()
                      : null,
                  itemCount: widget.media.length,
                  onPageChanged: (index) => setState(() {
                    _index = index;
                    _zoomed = false;
                    _zoom[index]?.value = Matrix4.identity();
                  }),
                  itemBuilder: (context, index) => _page(context, index),
                ),
              ),
            ),
          ),
          if (altText != null && altText.isNotEmpty && _drag == 0)
            SafeArea(
              top: false,
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(Space.x16),
                color: Colors.black54,
                child: Semantics(
                  label: l10n.mediaViewerAltText,
                  child: Text(
                    altText,
                    style: const TextStyle(
                      color: Colors.white70,
                      fontSize: 13,
                      height: 1.4,
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _page(BuildContext context, int index) {
    final l10n = L10n.of(context);
    final item = widget.media[index];
    Widget content;
    if (item.isVideo) {
      // Plays only while it is the visible page; paging away pauses it.
      content = AssetVideoPlayer(
        asset: item,
        autoplay: index == _index,
        analyticsItemId: widget.ephemeral ? null : item.id,
        ephemeralPoster: widget.ephemeral,
      );
    } else {
      // Opened on purpose, so still large — but the 1080 px rendition rather than 2048 under data saver.
      final saveData = NexoraScope.of(context).dataSaver.active;
      final url = item.renditionFor(targetWidth: saveData ? 1080 : 2048)?.url;
      if (url == null) {
        content = Center(
          child: Semantics(
            label: item.isPending
                ? l10n.mediaStillProcessing
                : l10n.mediaUnavailable,
            child: const Icon(
              Icons.image_not_supported_outlined,
              color: Colors.white54,
              size: 32,
            ),
          ),
        );
      } else {
        content = GestureDetector(
          onDoubleTap: () => _toggleZoom(index),
          child: InteractiveViewer(
            transformationController: _zoomFor(index),
            minScale: 1,
            maxScale: 5,
            child: Center(
              child: Semantics(
                image: true,
                label: item.altText?.isNotEmpty == true
                    ? item.altText
                    : l10n.mediaNoDescription,
                child: widget.ephemeral
                    ? EphemeralMediaImage(url: url, fit: BoxFit.contain)
                    : CachedNetworkImage(
                        imageUrl: url,
                        fit: BoxFit.contain,
                        placeholder: (context, _) => const Center(
                          child: CircularProgressIndicator(
                            color: Colors.white24,
                          ),
                        ),
                        errorWidget: (context, _, _) => const Center(
                          child: Icon(
                            Icons.broken_image_outlined,
                            color: Colors.white54,
                            size: 32,
                          ),
                        ),
                      ),
              ),
            ),
          ),
        );
      }
    }
    final prefix = widget.heroTagPrefix;
    if (prefix == null) return content;
    return Hero(
      tag: mediaHeroTag(prefix, item.id),
      // The tile flies in both directions, never the viewer's page. The viewer's page for a video is a
      // player, and building a second player inside the flight overlay would open the stream twice.
      flightShuttleBuilder:
          (context, animation, direction, fromContext, toContext) {
            final tile = direction == HeroFlightDirection.push
                ? fromContext.widget
                : toContext.widget;
            return (tile as Hero).child;
          },
      child: content,
    );
  }
}
