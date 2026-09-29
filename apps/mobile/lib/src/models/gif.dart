/// One GIF in the picker — the API's `GifService.Gif`.
///
/// [previewUrl] is the provider's own small thumbnail on its media CDN (the server passes through only URLs on
/// the provider's exact media hosts). What gets posted is never this URL: choosing a GIF sends [id] to
/// `POST /media/gifs/import`, and the server fetches the file and runs it through the ordinary media pipeline.
class GifResult {
  const GifResult({
    required this.id,
    this.title,
    required this.previewUrl,
    required this.previewWidth,
    required this.previewHeight,
  });

  final String id;

  /// The provider's description, used as the starting alt text; may be null.
  final String? title;
  final String previewUrl;
  final int previewWidth;
  final int previewHeight;

  double get aspectRatio =>
      previewWidth > 0 && previewHeight > 0 ? previewWidth / previewHeight : 1;

  static GifResult? tryParse(Map<String, dynamic> json) {
    final id = json['id'];
    final url = json['previewUrl'];
    if (id is! String || id.isEmpty || url is! String || url.isEmpty) return null;
    // Only https previews are drawn; anything else is dropped rather than loaded.
    if (!url.startsWith('https://')) return null;
    return GifResult(
      id: id,
      title: json['title'] as String?,
      previewUrl: url,
      previewWidth: (json['previewWidth'] as num?)?.toInt() ?? 0,
      previewHeight: (json['previewHeight'] as num?)?.toInt() ?? 0,
    );
  }
}

/// A page of GIFs. [nextCursor] is opaque and null on the last page.
class GifPage {
  const GifPage({required this.items, this.nextCursor});

  final List<GifResult> items;
  final String? nextCursor;

  factory GifPage.fromJson(Object? json) {
    if (json is! Map<String, dynamic>) return const GifPage(items: []);
    final cursor = json['nextCursor'];
    return GifPage(
      items: (json['items'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()
          .map(GifResult.tryParse)
          .whereType<GifResult>()
          .toList(growable: false),
      nextCursor: cursor is String && cursor.isNotEmpty ? cursor : null,
    );
  }
}
