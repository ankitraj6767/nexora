import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '../models/media.dart';

/// A circular avatar.
///
/// Renders the profile photo when one is supplied as [image] — the `avatar` asset a `ProfileView` carries,
/// with signed rendition URLs — and initials on a stable per-identity colour otherwise. Most surfaces only
/// hold an id and a name (posts, comments, messages carry no avatar asset), so the initials are the common
/// case rather than a fallback, and they are also what shows while the photo loads or if it fails.
class Avatar extends StatelessWidget {
  const Avatar({super.key, required this.label, this.size = 40, this.seed, this.image});

  final String label;

  /// What the colour is derived from — a user id where available, so the same person is always the
  /// same colour. Falls back to [label].
  final String? seed;
  final double size;

  /// The profile photo, when the caller has it.
  final MediaAsset? image;

  @override
  Widget build(BuildContext context) {
    final initials = _initials(label);
    final tint = _tintFor(seed ?? label);

    final fallback = Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: tint.withValues(alpha: 0.18), shape: BoxShape.circle),
      child: Text(
        initials,
        style: TextStyle(
          color: tint,
          fontWeight: FontWeight.w600,
          fontSize: size * 0.38,
        ),
      ),
    );

    final rendition = image?.renditionFor(targetWidth: size * MediaQuery.devicePixelRatioOf(context));
    if (rendition == null || rendition.url.isEmpty) return fallback;
    return ClipOval(
      child: CachedNetworkImage(
        imageUrl: rendition.url,
        width: size,
        height: size,
        fit: BoxFit.cover,
        placeholder: (_, _) => fallback,
        errorWidget: (_, _, _) => fallback,
      ),
    );
  }

  String _initials(String value) {
    final cleaned = value.replaceAll('@', '').trim();
    if (cleaned.isEmpty) return '?';
    final parts = cleaned.split(RegExp(r'\s+'));
    if (parts.length >= 2 && parts[0].isNotEmpty && parts[1].isNotEmpty) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return cleaned.substring(0, cleaned.length >= 2 ? 2 : 1).toUpperCase();
  }

  Color _tintFor(String value) {
    // A small fixed palette drawn from the design tokens' accent family, chosen deterministically so
    // identity colour is stable across sessions.
    const options = [
      Color(0xFF6360E8),
      Color(0xFF16A886),
      Color(0xFFF85639),
      Color(0xFFD97706),
      Color(0xFF4B47D6),
      Color(0xFF0A8E70),
    ];
    var hash = 0;
    for (final unit in value.codeUnits) {
      hash = (hash * 31 + unit) & 0x7fffffff;
    }
    return options[hash % options.length];
  }
}
