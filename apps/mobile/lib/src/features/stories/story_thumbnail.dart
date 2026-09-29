import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../../models/media.dart';
import '../../theme/theme.dart';

/// A small still of a story: its image (or video poster) rendition, or the text story's background.
///
/// Used by the highlights row, the archive grid and the highlight editor. Purely decorative — every caller
/// wraps it in a control that carries the accessible label — so it excludes itself from semantics.
class StoryThumbnail extends StatelessWidget {
  const StoryThumbnail({super.key, this.media, this.background, this.kind, this.size = 64, this.round = false});

  final MediaAsset? media;
  final String? background;

  /// `PHOTO` | `VIDEO` | `TEXT`, for the fallback glyph.
  final String? kind;
  final double size;
  final bool round;

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final url = media?.renditionFor(targetWidth: size * 2)?.url;
    final Widget child;
    if (url != null) {
      child = CachedNetworkImage(
        imageUrl: url,
        fit: BoxFit.cover,
        errorWidget: (context, _, _) => _glyph(colors.textMuted),
      );
    } else if (kind == 'TEXT' || (media == null && background != null)) {
      child = ColoredBox(color: storyBackground(context, background), child: _glyph(Colors.white70));
    } else {
      child = ColoredBox(color: colors.surfaceSunken, child: _glyph(colors.textMuted));
    }
    return ExcludeSemantics(
      child: SizedBox(
        width: size,
        height: round ? size : size * 16 / 9,
        child: ClipRRect(borderRadius: BorderRadius.circular(round ? size : 8), child: child),
      ),
    );
  }

  Widget _glyph(Color color) => Center(
    child: Icon(
      kind == 'VIDEO'
          ? Icons.videocam_outlined
          : kind == 'TEXT'
          ? Icons.text_fields
          : Icons.image_outlined,
      size: size / 3,
      color: color,
    ),
  );
}

/// A text story's background. Mobile posts palette tokens (`ACCENT`, …) so a story follows the theme; the
/// web client posts `#RRGGBB`. Both are rendered; anything else falls back to the accent.
Color storyBackground(BuildContext context, String? token) {
  final colors = context.colors;
  if (token != null && RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(token)) {
    return Color(int.parse('FF${token.substring(1)}', radix: 16));
  }
  return switch (token) {
    'ACCENT' => colors.accent,
    'SUCCESS' => colors.success,
    'WARNING' => colors.warning,
    'DANGER' => colors.danger,
    'INK' => colors.text,
    _ => colors.accent,
  };
}
