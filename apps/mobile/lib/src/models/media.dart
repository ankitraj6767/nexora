/// One delivery variant of a processed asset — the API's `RenditionView`.
///
/// [url] is signed and therefore expires; [expiresAt] is when. A client that caches the bytes must not
/// cache the URL past that point, which is why the expiry is carried rather than inferred.
class Rendition {
  const Rendition({
    required this.variant,
    required this.url,
    this.width,
    this.height,
    this.byteSize,
    this.expiresAt,
    this.contentType,
    this.bitrateKbps,
  });

  /// Images: `THUMB`, `SMALL`, `MEDIUM`, `LARGE`, `ORIGINAL`. Video: `POSTER`, one `HLS_<height>` per
  /// ladder rung, and `HLS` — the adaptive master playlist, which is what a player should be given.
  final String variant;
  final String url;
  final int? width;
  final int? height;
  final int? byteSize;
  final DateTime? expiresAt;

  /// `image/jpeg`, `application/vnd.apple.mpegurl`, …
  final String? contentType;

  /// Peak bitrate of an HLS rung; null otherwise.
  final int? bitrateKbps;

  /// A playlist rather than a picture: never handed to an image widget.
  bool get isPlaylist => variant == 'HLS' || variant.startsWith('HLS_') || contentType == hlsContentType;

  static const hlsContentType = 'application/vnd.apple.mpegurl';

  factory Rendition.fromJson(Map<String, dynamic> json) => Rendition(
        variant: json['variant'] as String? ?? 'ORIGINAL',
        url: json['url'] as String? ?? '',
        width: (json['width'] as num?)?.toInt(),
        height: (json['height'] as num?)?.toInt(),
        byteSize: (json['byteSize'] as num?)?.toInt(),
        expiresAt: _date(json['expiresAt']),
        contentType: json['contentType'] as String?,
        bitrateKbps: (json['bitrateKbps'] as num?)?.toInt(),
      );
}

/// A media asset — the API's `MediaAssetView`.
///
/// [status] is the pipeline state, and the UI must respect it rather than assuming a posted asset is
/// viewable: an asset can be `PENDING` or `PROCESSING` for as long as the worker backlog takes, and
/// `FAILED` is a real outcome that has to be shown as one (brief §50 — uploads remain pending with the
/// status displayed). Renditions are empty until `READY`.
class MediaAsset {
  const MediaAsset({
    required this.id,
    required this.kind,
    required this.status,
    this.contentType,
    this.width,
    this.height,
    this.durationMs,
    this.altText,
    this.blurhash,
    this.failureCode,
    required this.renditions,
  });

  final String id;

  /// `IMAGE` | `VIDEO` | `GIF`.
  final String kind;

  /// `PENDING` | `UPLOADED` | `PROCESSING` | `READY` | `FAILED`.
  final String status;
  final String? contentType;
  final int? width;
  final int? height;
  final int? durationMs;
  final String? altText;
  final String? blurhash;
  final String? failureCode;
  final List<Rendition> renditions;

  bool get isReady => status == 'READY';
  bool get hasFailed => status == 'FAILED';
  bool get isPending => status == 'PENDING' || status == 'UPLOADED' || status == 'PROCESSING';
  bool get isVideo => kind == 'VIDEO';

  /// Width over height, or 1 when the server did not report dimensions.
  ///
  /// Used to reserve layout space *before* the image loads. Getting this from the server rather than
  /// from the decoded bitmap is what stops the feed reflowing as images arrive, which is both the
  /// jarring part of a slow feed and a Core-Web-Vitals-style layout shift on mobile.
  double get aspectRatio {
    final w = width;
    final h = height;
    if (w == null || h == null || w <= 0 || h <= 0) return 1;
    return w / h;
  }

  /// The best rendition at or below a target width, falling back to the smallest available.
  ///
  /// Deliberately prefers *under*-sized to over-sized on a cache miss: a slightly soft thumbnail that
  /// arrives is better on a feed than a sharp one that is still downloading.
  ///
  /// Only picture renditions are candidates. A video's HLS playlists carry dimensions too, and handing a
  /// `.m3u8` to an image widget is a broken tile; for a video this therefore resolves to its poster.
  Rendition? renditionFor({required double targetWidth}) {
    final pictures = renditions.where((r) => !r.isPlaylist).toList();
    if (pictures.isEmpty) return null;
    final sized = pictures.where((r) => (r.width ?? 0) > 0).toList()
      ..sort((a, b) => (a.width ?? 0).compareTo(b.width ?? 0));
    if (sized.isEmpty) return pictures.first;
    for (final rendition in sized) {
      if ((rendition.width ?? 0) >= targetWidth) return rendition;
    }
    return sized.last;
  }

  /// The smallest picture, for avatars and tray rings. A video's poster.
  Rendition? get thumbnail {
    if (renditions.isEmpty) return null;
    for (final r in renditions) {
      if (r.variant == 'THUMB' || r.variant == 'THUMBNAIL' || r.variant == 'POSTER') return r;
    }
    return renditionFor(targetWidth: 96);
  }

  /// The poster frame of a video, when the worker produced one.
  Rendition? get poster {
    for (final r in renditions) {
      if (r.variant == 'POSTER') return r;
    }
    return null;
  }

  /// What to give a video player: the HLS master playlist.
  ///
  /// The master rather than a single rung, because it lists every rung and the platform player (AVPlayer,
  /// ExoPlayer) switches between them with the connection. Picking the lowest rung — which this used to
  /// do — pinned every viewer to 360p on any network. A rung is the fallback only if a master is somehow
  /// absent; a picture is never returned.
  String? get playbackUrl {
    for (final r in renditions) {
      if (r.variant == 'HLS' && r.url.isNotEmpty) return r.url;
    }
    final rungs = renditions.where((r) => r.variant.startsWith('HLS_')).toList()
      ..sort((a, b) => (a.height ?? 0).compareTo(b.height ?? 0));
    return rungs.isEmpty ? null : rungs.first.url;
  }

  factory MediaAsset.fromJson(Map<String, dynamic> json) => MediaAsset(
        id: json['id'] as String,
        kind: json['kind'] as String? ?? 'IMAGE',
        status: json['status'] as String? ?? 'PENDING',
        contentType: json['contentType'] as String?,
        width: (json['width'] as num?)?.toInt(),
        height: (json['height'] as num?)?.toInt(),
        durationMs: (json['durationMs'] as num?)?.toInt(),
        altText: json['altText'] as String?,
        blurhash: json['blurhash'] as String?,
        failureCode: json['failureCode'] as String?,
        renditions: (json['renditions'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()
            .map(Rendition.fromJson)
            .toList(growable: false),
      );
}

/// An upload ticket — the API's response to `POST /media/tickets`.
///
/// The signature is pinned to the exact byte length and content type declared when the ticket was
/// requested, so [headers] must be sent through to storage unchanged. Adding or altering a header is
/// what turns a working upload into a 403 from storage.
class UploadTicket {
  const UploadTicket({
    required this.ticketId,
    required this.assetId,
    required this.url,
    required this.method,
    required this.headers,
    this.expiresAt,
  });

  final String ticketId;
  final String assetId;
  final String url;
  final String method;
  final Map<String, String> headers;
  final DateTime? expiresAt;

  factory UploadTicket.fromJson(Map<String, dynamic> json) => UploadTicket(
        ticketId: json['ticketId'] as String? ?? '',
        assetId: json['assetId'] as String,
        url: json['url'] as String,
        method: json['method'] as String? ?? 'PUT',
        headers: (json['headers'] as Map<String, dynamic>? ?? const {})
            .map((key, value) => MapEntry(key, '$value')),
        expiresAt: _date(json['expiresAt']),
      );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
