import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/media.dart';
import '../services/services.dart';
import '../theme/theme.dart';
import '../theme/tokens.dart';

/// A post's attachments.
///
/// Three things here are deliberate and each fixes a specific way media grids go wrong on a feed:
///
///  - **Space is reserved from the server's dimensions**, not from the decoded bitmap. Without that the
///    feed reflows as each image arrives, which is the jarring part of scrolling a slow connection.
///  - **A pending asset renders as pending**, never as a broken image. The pipeline is asynchronous, so
///    `PROCESSING` is a normal state with a normal duration and the UI has to say so (brief §50).
///  - **Images are cached.** An `Image.network` re-downloads on every rebuild, which on a scrolling feed
///    is both the battery and the CDN egress bill (brief §90).
class PostMediaGrid extends StatelessWidget {
  const PostMediaGrid({
    super.key,
    required this.media,
    this.onTap,
    this.heroTagPrefix,
  });

  static const maxDisplayedTiles = 3;

  final List<MediaAsset> media;

  /// When set, each tile is a [Hero] tagged `'$heroTagPrefix-${asset.id}'`, matching `/media-viewer`.
  final String? heroTagPrefix;

  /// Opens the full-screen viewer at an index.
  final void Function(int index)? onTap;

  @override
  Widget build(BuildContext context) {
    if (media.isEmpty) return const SizedBox.shrink();

    if (media.length == 1) {
      return _MediaTile(
        asset: media.first,
        aspectRatio: media.first.aspectRatio.clamp(0.6, 1.9),
        heroTagPrefix: heroTagPrefix,
        onTap: onTap == null ? null : () => onTap!(0),
      );
    }

    // A fixed 3:2 frame for a gallery. Mixed aspect ratios in a grid either crop inconsistently or
    // produce a ragged edge; one frame with cover-fit is the predictable choice, and the viewer shows
    // each image uncropped.
    return AspectRatio(
      aspectRatio: 3 / 2,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(Radii.lg),
        child: media.length == 2
            ? Row(
                children: [
                  Expanded(child: _tile(0)),
                  const SizedBox(width: 2),
                  Expanded(child: _tile(1)),
                ],
              )
            : Row(
                children: [
                  Expanded(flex: 2, child: _tile(0)),
                  const SizedBox(width: 2),
                  Expanded(
                    child: Column(
                      children: [
                        Expanded(child: _tile(1)),
                        const SizedBox(height: 2),
                        Expanded(
                          child: media.length > maxDisplayedTiles
                              ? _MoreTile(
                                  asset: media[2],
                                  remaining: media.length - maxDisplayedTiles,
                                  heroTagPrefix: heroTagPrefix,
                                  onTap: onTap == null ? null : () => onTap!(2),
                                )
                              : _tile(2),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
      ),
    );
  }

  Widget _tile(int index) => _MediaTile(
    asset: media[index],
    fill: true,
    heroTagPrefix: heroTagPrefix,
    onTap: onTap == null ? null : () => onTap!(index),
  );
}

/// Optional visual companion to a post card's existing image grid. It has no
/// media loading or interaction: descriptions come only from the same current
/// projected assets that the grid actually displays. Keep the grid mounted
/// unchanged when the device preference changes.
class PostImageDescriptions extends StatelessWidget {
  const PostImageDescriptions({super.key, required this.media});

  final List<MediaAsset> media;

  @override
  Widget build(BuildContext context) {
    final services = NexoraScope.of(context);
    return ListenableBuilder(
      listenable: services.settings,
      builder: (context, _) {
        if (!services.settings.showImageDescriptions) {
          return const SizedBox.shrink();
        }
        final displayed = <({int number, String text})>[];
        for (final (index, asset)
            in media.take(PostMediaGrid.maxDisplayedTiles).indexed) {
          final description = asset.altText;
          // Do not expose descriptions for an undisplayed attachment, a video,
          // pending/failed asset, placeholder without a picture, or absent text.
          if (asset.kind == 'IMAGE' &&
              asset.isReady &&
              description != null &&
              description.trim().isNotEmpty &&
              (_displayedPicture(
                    asset,
                    services.dataSaver.active,
                  )?.url.isNotEmpty ??
                  false)) {
            displayed.add((number: index + 1, text: description));
          }
        }
        if (displayed.isEmpty) return const SizedBox.shrink();

        final l10n = L10n.of(context);
        final style = Theme.of(context).textTheme.bodySmall;
        // The existing tappable READY image already exposes this description
        // to assistive technology. These visible words must not announce it a
        // second time or alter the original media button semantics.
        return ExcludeSemantics(
          child: Padding(
            padding: const EdgeInsetsDirectional.only(
              top: Space.x8,
              end: Space.x8,
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final row in displayed)
                  Padding(
                    padding: const EdgeInsets.only(bottom: Space.x8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          l10n.mediaImageDescriptionLabel(row.number),
                          style: style?.copyWith(fontWeight: FontWeight.w600),
                        ),
                        Text(row.text, style: style),
                      ],
                    ),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }
}

Rendition? _displayedPicture(MediaAsset asset, bool saveData) =>
    asset.renditionFor(targetWidth: MediaAsset.imageWidth(saveData: saveData));

class _MediaTile extends StatelessWidget {
  const _MediaTile({
    required this.asset,
    this.aspectRatio,
    this.fill = false,
    this.onTap,
    this.heroTagPrefix,
  });

  final MediaAsset asset;
  final String? heroTagPrefix;
  final double? aspectRatio;
  final bool fill;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final prefix = heroTagPrefix;
    final raw = _content(context);
    // Only a ready asset can open the viewer, so only a ready asset needs to fly.
    final content = prefix == null || !asset.isReady
        ? raw
        : Hero(tag: '$prefix-${asset.id}', child: raw);

    final wrapped = fill
        ? content
        : AspectRatio(
            aspectRatio: aspectRatio ?? 1,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(Radii.lg),
              child: content,
            ),
          );

    if (onTap == null || !asset.isReady) return wrapped;

    return Semantics(
      // The alt text is the label when present. When it is absent that is worth saying rather than
      // silently announcing "image": a caller with a screen reader learns nothing from "image", and the
      // absence is information the author could act on.
      label: asset.altText?.isNotEmpty == true
          ? asset.altText
          : asset.isVideo
          ? l10n.mediaVideoOpensPlayer
          : l10n.mediaNoDescription,
      image: !asset.isVideo,
      button: true,
      child: GestureDetector(onTap: onTap, child: wrapped),
    );
  }

  Widget _content(BuildContext context) {
    final colors = context.colors;

    if (asset.hasFailed) {
      return Container(
        color: colors.dangerSubtle,
        alignment: Alignment.center,
        padding: const EdgeInsets.all(Space.x16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.broken_image_outlined, color: colors.danger, size: 22),
            const SizedBox(height: Space.x8),
            Text(
              L10n.of(context).mediaProcessingFailed,
              textAlign: TextAlign.center,
              style: TextStyle(color: colors.danger, fontSize: 12),
            ),
          ],
        ),
      );
    }

    if (asset.isPending) {
      return Container(
        color: colors.surfaceSunken,
        alignment: Alignment.center,
        padding: const EdgeInsets.all(Space.x16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: colors.textSubtle,
              ),
            ),
            const SizedBox(height: Space.x8),
            Text(
              L10n.of(context).mediaStillProcessing,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
          ],
        ),
      );
    }

    if (asset.isVideo) {
      final poster = asset.thumbnail?.url;
      return Stack(
        fit: StackFit.expand,
        children: [
          if (poster != null)
            CachedNetworkImage(imageUrl: poster, fit: BoxFit.cover)
          else
            Container(color: colors.surfaceSunken),
          Center(
            child: Container(
              padding: const EdgeInsets.all(Space.x12),
              decoration: BoxDecoration(
                color: colors.overlay,
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.play_arrow,
                color: Colors.white,
                size: 28,
              ),
            ),
          ),
        ],
      );
    }

    // Sized for the widest phone rather than measured per tile: LayoutBuilder here would rebuild the
    // whole grid on every scroll frame, and the rendition ladder is coarse enough that a per-pixel
    // choice buys nothing.
    // Data saver asks for the 480 px rendition instead.
    final saveData = NexoraScope.of(context).dataSaver.active;
    final rendition = _displayedPicture(asset, saveData);
    final url = rendition?.url;
    if (url == null) {
      return Container(color: colors.surfaceSunken);
    }

    return CachedNetworkImage(
      imageUrl: url,
      fit: BoxFit.cover,
      // No fade: a cross-fade on every tile of a scrolling feed is animation nobody asked for, and it
      // is the first thing to look wrong with "reduce motion" on.
      fadeInDuration: Duration.zero,
      placeholder: (context, _) => Container(color: colors.surfaceSunken),
      errorWidget: (context, _, _) => Container(
        color: colors.surfaceSunken,
        alignment: Alignment.center,
        child: Icon(
          Icons.image_not_supported_outlined,
          color: colors.textSubtle,
          size: 20,
        ),
      ),
    );
  }
}

class _MoreTile extends StatelessWidget {
  const _MoreTile({
    required this.asset,
    required this.remaining,
    this.onTap,
    this.heroTagPrefix,
  });

  final MediaAsset asset;
  final String? heroTagPrefix;
  final int remaining;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Stack(
      fit: StackFit.expand,
      children: [
        _MediaTile(
          asset: asset,
          fill: true,
          onTap: onTap,
          heroTagPrefix: heroTagPrefix,
        ),
        IgnorePointer(
          child: Container(
            color: context.colors.overlay,
            alignment: Alignment.center,
            child: Text(
              '+$remaining',
              style: const TextStyle(
                color: Colors.white,
                fontSize: 20,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ),
      ],
    );
  }
}

/// A slim progress row for an upload in flight, with cancel.
class UploadProgressRow extends StatelessWidget {
  const UploadProgressRow({
    super.key,
    required this.label,
    required this.fraction,
    this.onCancel,
    this.onRetry,
    this.error,
  });

  final String label;
  final double fraction;
  final VoidCallback? onCancel;
  final VoidCallback? onRetry;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final failed = error != null;

    return Container(
      padding: const EdgeInsets.symmetric(
        horizontal: Space.x12,
        vertical: Space.x8,
      ),
      decoration: BoxDecoration(
        color: failed ? colors.dangerSubtle : colors.surfaceSunken,
        borderRadius: BorderRadius.circular(Radii.md),
      ),
      child: Row(
        children: [
          Icon(
            failed ? Icons.error_outline : Icons.image_outlined,
            size: 16,
            color: failed ? colors.danger : colors.textMuted,
          ),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  failed ? error! : label,
                  style: TextStyle(
                    fontSize: 12,
                    color: failed ? colors.danger : colors.textMuted,
                  ),
                ),
                if (!failed) ...[
                  const SizedBox(height: Space.x6),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(Radii.sm),
                    child: LinearProgressIndicator(
                      value: fraction <= 0 ? null : fraction,
                      minHeight: 3,
                      backgroundColor: colors.border,
                    ),
                  ),
                ],
              ],
            ),
          ),
          if (failed && onRetry != null)
            TextButton(
              onPressed: onRetry,
              child: Text(L10n.of(context).actionRetry),
            )
          else if (onCancel != null)
            IconButton(
              onPressed: onCancel,
              iconSize: 18,
              tooltip: L10n.of(context).mediaCancelUpload,
              icon: const Icon(Icons.close),
            ),
        ],
      ),
    );
  }
}
