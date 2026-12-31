import 'package:flutter/material.dart';

/// Explicitly opened conversation media should not enter a persistent image
/// cache. Flutter's ordinary network provider is memory-only; evict just this
/// exact provider key when the gallery removes this image.
class EphemeralMediaImage extends StatefulWidget {
  const EphemeralMediaImage({super.key, required this.url, required this.fit});
  final String url;
  final BoxFit fit;

  @override
  State<EphemeralMediaImage> createState() => _EphemeralMediaImageState();
}

class _EphemeralMediaImageState extends State<EphemeralMediaImage> {
  @override
  void didUpdateWidget(covariant EphemeralMediaImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) NetworkImage(oldWidget.url).evict();
  }

  @override
  void dispose() {
    NetworkImage(widget.url).evict();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Image.network(
    widget.url,
    fit: widget.fit,
    errorBuilder: (context, _, _) => const Center(
      child: Icon(Icons.broken_image_outlined, color: Colors.white54),
    ),
  );
}
