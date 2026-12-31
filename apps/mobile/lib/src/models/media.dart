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
  bool get isPlaylist =>
      variant == 'HLS' ||
      variant.startsWith('HLS_') ||
      contentType == hlsContentType;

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

/// One caption track of a video, as a viewer receives it — the API's `MediaView.Caption`.
///
/// [url] is a signed `text/vtt` link minted under the same gate as the video's renditions, so it expires
/// with them ([expiresAt]) and is fetched without the session's bearer token. The server lists a track
/// here only once both the video and the caption file are `READY`.
class MediaCaption {
  const MediaCaption({
    required this.language,
    required this.label,
    required this.url,
    this.expiresAt,
  });

  /// Canonical BCP-47 tag (`en`, `pt-BR`). Unique per video.
  final String language;

  /// The author's name for the track, shown in the caption menu.
  final String label;
  final String url;
  final DateTime? expiresAt;

  factory MediaCaption.fromJson(Map<String, dynamic> json) {
    final language = json['language'] as String? ?? '';
    final label = json['label'] as String?;
    return MediaCaption(
      language: language,
      label: label == null || label.trim().isEmpty ? language : label,
      url: json['url'] as String? ?? '',
      expiresAt: _date(json['expiresAt']),
    );
  }

  /// Tolerant of a server that predates captions (field absent) and of malformed entries, which are
  /// dropped: a track without a URL or a language can be neither played nor named.
  static List<MediaCaption> listFromJson(Object? value) =>
      (value is List ? value : const <Object?>[])
          .whereType<Map<String, dynamic>>()
          .map(MediaCaption.fromJson)
          .where((c) => c.language.isNotEmpty && c.url.isNotEmpty)
          .toList(growable: false);
}

/// A caption track as its owner manages it — `CaptionService.CaptionView` from
/// `GET|POST /api/v1/media/{videoId}/captions`.
///
/// [url] is null until both the video and the caption file are ready, so a track attached to a video that
/// is still transcoding is listed but not yet playable.
class CaptionTrack {
  const CaptionTrack({
    required this.language,
    required this.label,
    required this.captionAssetId,
    this.url,
    this.expiresAt,
    this.createdAt,
  });

  /// Canonical BCP-47 tag — also the path segment `DELETE …/captions/{language}` takes.
  final String language;
  final String label;
  final String captionAssetId;
  final String? url;
  final DateTime? expiresAt;
  final DateTime? createdAt;

  bool get isPlayable => url?.isNotEmpty ?? false;

  factory CaptionTrack.fromJson(Map<String, dynamic> json) => CaptionTrack(
    language: json['language'] as String? ?? '',
    label: json['label'] as String? ?? '',
    captionAssetId: json['captionAssetId'] as String? ?? '',
    url: json['url'] as String?,
    expiresAt: _date(json['expiresAt']),
    createdAt: _date(json['createdAt']),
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
    this.captions = const [],
  });

  final String id;

  /// `IMAGE` | `VIDEO` | `GIF` | `AUDIO` | `DOCUMENT` (the last two in messages only).
  final String kind;

  /// `PENDING` | `UPLOADED` | `PROCESSING` | `READY` | `FAILED` | `REJECTED`.
  final String status;
  final String? contentType;
  final int? width;
  final int? height;
  final int? durationMs;
  final String? altText;
  final String? blurhash;
  final String? failureCode;
  final List<Rendition> renditions;

  /// Caption tracks of a `READY` video, by language; empty for every other asset and when the server
  /// omits the field.
  final List<MediaCaption> captions;
  bool get isReady => status == 'READY';

  /// `FAILED` (ours, retryable) or `REJECTED` (a policy decision about the file) — both terminal, so
  /// neither is polled again.
  bool get hasFailed => status == 'FAILED' || status == 'REJECTED';
  bool get isPending =>
      status == 'PENDING' || status == 'UPLOADED' || status == 'PROCESSING';
  bool get isVideo => kind == 'VIDEO';
  bool get isAudio => kind == 'AUDIO';

  /// The unmodified upload — what an audio asset is played from, since the pipeline promotes the original
  /// rather than transcoding it.
  Rendition? get original {
    for (final r in renditions) {
      if (r.variant == 'ORIGINAL' && r.url.isNotEmpty) return r;
    }
    return null;
  }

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
      if (r.variant == 'THUMB' ||
          r.variant == 'THUMBNAIL' ||
          r.variant == 'POSTER') {
        return r;
      }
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

  /// What to give a video player under data saver: the lowest HLS rung (`HLS_360`) on its own, so the platform
  /// player cannot climb the ladder, falling back to the master only when no rung is listed.
  String? get dataSaverPlaybackUrl {
    final rungs =
        renditions
            .where((r) => r.variant.startsWith('HLS_') && r.url.isNotEmpty)
            .toList()
          ..sort((a, b) => (a.height ?? 0).compareTo(b.height ?? 0));
    return rungs.isEmpty ? playbackUrl : rungs.first.url;
  }

  /// The picture width to ask for: [full] normally, the 480 px `SMALL` rendition under data saver.
  static double imageWidth({required bool saveData, double full = 1080}) =>
      saveData ? 480 : full;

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
    renditions: json['kind'] == 'DOCUMENT'
        ? _documentRenditions(json['renditions'])
        : (json['renditions'] as List<dynamic>? ?? const [])
              .whereType<Map<String, dynamic>>()
              .map(Rendition.fromJson)
              .toList(growable: false),
    captions: MediaCaption.listFromJson(json['captions']),
  );
}

// Unlike image renditions, a document's one scanned ORIGINAL must never
// be inferred from a fallback variant or rounded wire byte count.
List<Rendition> _documentRenditions(Object? raw) {
  if (raw is! List || raw.length != 1 || raw.single is! Map<String, dynamic>) {
    return const [];
  }
  final row = raw.single as Map<String, dynamic>;
  final expiry = row['expiresAt'];
  if (row['variant'] != 'ORIGINAL' ||
      row['url'] is! String ||
      row['contentType'] is! String ||
      row['byteSize'] is! int ||
      (row['byteSize'] as int) <= 0 ||
      (row['byteSize'] as int) > 9007199254740991 ||
      expiry is! String ||
      !RegExp(
        r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$',
      ).hasMatch(expiry)) {
    return const [];
  }
  final instant = DateTime.tryParse(expiry);
  if (instant == null ||
      instant.toIso8601String().substring(0, 19) != expiry.substring(0, 19)) {
    return const [];
  }
  return [
    Rendition(
      variant: 'ORIGINAL',
      url: row['url'] as String,
      byteSize: row['byteSize'] as int,
      contentType: row['contentType'] as String,
      expiresAt: instant,
    ),
  ];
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
    headers: (json['headers'] as Map<String, dynamic>? ?? const {}).map(
      (key, value) => MapEntry(key, '$value'),
    ),
    expiresAt: _date(json['expiresAt']),
  );
}

DateTime? _date(Object? value) =>
    value is String && value.isNotEmpty ? DateTime.tryParse(value) : null;
