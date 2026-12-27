import 'dart:async';
import 'dart:io' show File;
import 'dart:typed_data';

import '../core/api_client.dart';
import '../core/api_exception.dart';
import '../models/gif.dart';
import '../models/media.dart';

/// Progress of one upload, for a composer that has to be honest about what is happening.
enum UploadPhase {
  requestingTicket,
  uploading,
  finalising,
  processing,
  ready,
  failed,
  cancelled,
}

/// An upload in flight.
class UploadProgress {
  const UploadProgress({
    required this.phase,
    this.assetId,
    this.sentBytes = 0,
    this.totalBytes = 0,
    this.asset,
    this.error,
  });

  final UploadPhase phase;
  final String? assetId;
  final int sentBytes;
  final int totalBytes;
  final MediaAsset? asset;
  final String? error;

  double get fraction =>
      totalBytes <= 0 ? 0 : (sentBytes / totalBytes).clamp(0.0, 1.0);

  bool get isTerminal =>
      phase == UploadPhase.ready ||
      phase == UploadPhase.failed ||
      phase == UploadPhase.cancelled;
}

/// The media pipeline, client side.
///
/// The three-step shape is the whole point and must not be collapsed:
///
///   1. ask the API for a **ticket** — a signed URL pinned to an exact byte length and content type;
///   2. `PUT` the bytes **straight to object storage**, never through the API (brief §12);
///   3. tell the API the upload **completed**, which is when it compares storage against what it
///      authorised and hands the asset to the processing worker.
///
/// Step 3 is not optional bookkeeping. Without it the asset stays `PENDING` for ever, no renditions are
/// produced, and the post it was attached to silently drops it.
class MediaService {
  MediaService(this._api);

  final NexoraApiClient _api;

  /// Uploads one image and drives it to a terminal state, reporting progress along the way.
  ///
  /// The returned stream is single-subscription and closes when the asset is `READY`, has `FAILED`, or
  /// polling gives up. It does **not** claim readiness on a timeout: an asset still processing is
  /// reported as [UploadPhase.processing] and the caller may attach it anyway, because the server
  /// accepts an uploaded-but-unprocessed asset and the feed renders its pending state.
  Stream<UploadProgress> upload({
    required Uint8List bytes,
    required String contentType,
    String? altText,
  }) => _run(
    session: _api.sessionGeneration,
    length: bytes.length,
    contentType: contentType,
    altText: altText,
    pollAttempts: 12,
    send: (ticket, onProgress) => _api.uploadToSignedUrl(
      url: ticket.url,
      method: ticket.method,
      headers: ticket.headers,
      bytes: bytes,
      onProgress: onProgress,
    ),
  );

  /// Uploads a file from disk — a video — streaming it rather than loading it into memory.
  ///
  /// Polls only briefly afterwards. Transcoding takes as long as the clip and the ladder need, and the
  /// server accepts a processing asset on a post, story or reel, so the stream ends in
  /// [UploadPhase.processing] and the caller publishes; the feed shows the pending state until the worker
  /// is done.
  Stream<UploadProgress> uploadFile({
    required File file,
    required String contentType,
    String? altText,
  }) => _uploadFile(
    file: file,
    contentType: contentType,
    altText: altText,
    session: _api.sessionGeneration,
  );

  bool _ownsUpload(int session) =>
      _api.hasSession && session == _api.sessionGeneration;
  static bool _knownCompletion(MediaAsset asset) =>
      asset.id.isNotEmpty &&
      const [
        'PROCESSING',
        'READY',
        'FAILED',
        'REJECTED',
        'UPLOADED',
      ].contains(asset.status);

  Stream<UploadProgress> _uploadFile({
    required File file,
    required String contentType,
    required String? altText,
    required int session,
  }) async* {
    if (!_ownsUpload(session)) {
      yield const UploadProgress(phase: UploadPhase.cancelled);
      return;
    }
    final int length;
    try {
      length = await file.length();
    } catch (_) {
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'That file could not be read.',
      );
      return;
    }
    if (!_ownsUpload(session)) {
      yield const UploadProgress(phase: UploadPhase.cancelled);
      return;
    }
    yield* _run(
      session: session,
      length: length,
      contentType: contentType,
      altText: altText,
      pollAttempts: 3,
      send: (ticket, onProgress) => _api.uploadStreamToSignedUrl(
        url: ticket.url,
        method: ticket.method,
        headers: ticket.headers,
        body: file.openRead(),
        length: length,
        onProgress: onProgress,
      ),
    );
  }

  Stream<UploadProgress> _run({
    required int session,
    required int length,
    required String contentType,
    required String? altText,
    required int pollAttempts,
    required Future<void> Function(
      UploadTicket ticket,
      void Function(int sent, int total) onProgress,
    )
    send,
  }) async* {
    bool current() => _ownsUpload(session);
    const cancelled = UploadProgress(phase: UploadPhase.cancelled);
    if (!current()) {
      yield cancelled;
      return;
    }
    yield const UploadProgress(phase: UploadPhase.requestingTicket);
    if (!current()) {
      yield cancelled;
      return;
    }

    late UploadTicket ticket;
    try {
      ticket = await requestTicket(byteSize: length, contentType: contentType);
      if (!current()) {
        yield cancelled;
        return;
      }
    } on ApiException catch (e) {
      if (!current()) {
        yield cancelled;
        return;
      }
      // A refusal here is the server's own policy answer — an unsupported type, an oversized file, or a
      // deployment that cannot accept video at all. Its message is written for the user, so it is passed
      // through rather than replaced with a generic one.
      yield UploadProgress(phase: UploadPhase.failed, error: e.message);
      return;
    } catch (_) {
      if (!current()) {
        yield cancelled;
        return;
      }
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'Upload ticket could not be confirmed.',
      );
      return;
    }

    if (ticket.assetId.isEmpty) {
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'Upload ticket could not be confirmed.',
      );
      return;
    }
    yield UploadProgress(
      phase: UploadPhase.uploading,
      assetId: ticket.assetId,
      totalBytes: length,
    );

    if (!current()) {
      yield cancelled;
      return;
    }

    // Byte progress arrives from a callback while the upload future runs, so it is relayed through a
    // controller and the future is awaited alongside it.
    final progress = StreamController<UploadProgress>();
    Object? failure;
    var lastPercent = -1;
    unawaited(
      send(ticket, (sent, total) {
            final percent = total <= 0 ? 0 : (sent * 100) ~/ total;
            if (percent == lastPercent) return;
            lastPercent = percent;
            if (!progress.isClosed && current()) {
              progress.add(
                UploadProgress(
                  phase: UploadPhase.uploading,
                  assetId: ticket.assetId,
                  sentBytes: sent,
                  totalBytes: total,
                ),
              );
            }
          })
          .then<void>(
            (_) {},
            onError: (Object error) {
              failure = error;
            },
          )
          .whenComplete(progress.close),
    );
    yield* progress.stream;
    if (!current()) {
      yield cancelled;
      return;
    }

    if (failure != null) {
      final error = failure;
      yield UploadProgress(
        phase: UploadPhase.failed,
        assetId: ticket.assetId,
        error: error is ApiException
            ? error.message
            : 'The upload did not finish. Try again.',
      );
      return;
    }

    yield UploadProgress(
      phase: UploadPhase.finalising,
      assetId: ticket.assetId,
      sentBytes: length,
      totalBytes: length,
    );

    if (!current()) {
      yield cancelled;
      return;
    }
    MediaAsset asset;
    try {
      asset = await complete(ticket.assetId);
      if (!current()) {
        yield cancelled;
        return;
      }
    } on ApiException catch (e) {
      if (!current()) {
        yield cancelled;
        return;
      }
      yield UploadProgress(
        phase: UploadPhase.failed,
        assetId: ticket.assetId,
        error: e.message,
      );
      return;
    } catch (_) {
      if (!current()) {
        yield cancelled;
        return;
      }
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'Upload completion could not be confirmed.',
      );
      return;
    }

    if (asset.id != ticket.assetId || !_knownCompletion(asset)) {
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'Upload completion could not be confirmed.',
      );
      return;
    }
    if (altText != null && altText.trim().isNotEmpty) {
      try {
        if (!current()) {
          yield cancelled;
          return;
        }
        await setAltText(ticket.assetId, altText.trim());
      } catch (_) {
        // Alt text is worth retrying later, not worth failing an upload over.
      }
    }

    if (!current()) {
      yield cancelled;
      return;
    }

    // Poll until the worker finishes. Bounded, with a widening interval: the common case is a second or
    // two, and a fixed tight poll would hammer the API for the tail case that takes a minute.
    var attempt = 0;
    while (!asset.isReady && !asset.hasFailed && attempt < pollAttempts) {
      yield UploadProgress(
        phase: UploadPhase.processing,
        assetId: asset.id,
        sentBytes: length,
        totalBytes: length,
        asset: asset,
      );
      await Future<void>.delayed(Duration(milliseconds: 500 + (attempt * 350)));
      if (!current()) {
        yield cancelled;
        return;
      }
      attempt++;
      try {
        final updated = await byId(asset.id);
        if (!current()) {
          yield cancelled;
          return;
        }
        if (updated.id != ticket.assetId || !_knownCompletion(updated)) {
          yield const UploadProgress(
            phase: UploadPhase.failed,
            error: 'Upload status could not be confirmed.',
          );
          return;
        }
        asset = updated;
      } catch (_) {
        break;
      }
    }

    if (!current()) {
      yield cancelled;
      return;
    }
    if (asset.hasFailed) {
      yield UploadProgress(
        phase: UploadPhase.failed,
        assetId: asset.id,
        asset: asset,
        error: 'That file could not be processed. Try a different one.',
      );
      return;
    }

    yield UploadProgress(
      phase: asset.isReady ? UploadPhase.ready : UploadPhase.processing,
      assetId: asset.id,
      sentBytes: length,
      totalBytes: length,
      asset: asset,
    );
  }

  /// Requests a signed upload ticket.
  ///
  /// [byteSize] and [contentType] are what the signature is pinned to, so they must describe the bytes
  /// that will actually be sent. Declaring a different length is refused by storage, not by the API,
  /// which makes it look like a network fault — hence measuring rather than estimating.
  Future<UploadTicket> requestTicket({
    required int byteSize,
    required String contentType,
  }) async {
    final json = await _api.post(
      '/api/v1/media/tickets',
      body: {'byteSize': byteSize, 'contentType': contentType},
    );
    return UploadTicket.fromJson(json as Map<String, dynamic>);
  }

  Future<MediaAsset> complete(String assetId) async {
    final json = await _api.post(
      '/api/v1/media/${Uri.encodeComponent(assetId)}/complete',
    );
    return MediaAsset.fromJson(json as Map<String, dynamic>);
  }

  // ------------------------------------------------------------------ GIFs

  /// A page of GIF picker results, through the API so the provider key never reaches the device and safe
  /// search is forced server-side: `GET /media/gifs/search?q=` for a query, `/media/gifs/trending` for none.
  /// Only called when `capabilities.gifSearch` is true; otherwise the server answers `501`.
  Future<GifPage> gifs({
    String query = '',
    String? cursor,
    int limit = 24,
  }) async {
    final q = query.trim();
    final json = await _api.get(
      q.isEmpty ? '/api/v1/media/gifs/trending' : '/api/v1/media/gifs/search',
      query: {if (q.isNotEmpty) 'q': q, 'cursor': cursor, 'limit': limit},
    );
    return GifPage.fromJson(json);
  }

  /// Imports a provider GIF as the caller's own asset — `POST /media/gifs/import {providerId}` — and drives it
  /// to a terminal state like [upload] does. Only the id crosses the wire: the server fetches the file from the
  /// provider's CDN hosts (and nowhere else) and scans and re-encodes it like any upload.
  Stream<UploadProgress> importGif(String providerId) =>
      _importGif(providerId, _api.sessionGeneration);

  Stream<UploadProgress> _importGif(String providerId, int session) async* {
    bool current() => _ownsUpload(session);
    const cancelled = UploadProgress(phase: UploadPhase.cancelled);
    if (!current()) {
      yield cancelled;
      return;
    }
    yield const UploadProgress(phase: UploadPhase.finalising);
    if (!current()) {
      yield cancelled;
      return;
    }
    MediaAsset asset;
    try {
      final json = await _api.post(
        '/api/v1/media/gifs/import',
        body: {'providerId': providerId},
      );
      if (!current()) {
        yield cancelled;
        return;
      }
      asset = MediaAsset.fromJson(json as Map<String, dynamic>);
    } on ApiException catch (e) {
      if (!current()) {
        yield cancelled;
        return;
      }
      yield UploadProgress(phase: UploadPhase.failed, error: e.message);
      return;
    } catch (_) {
      if (!current()) {
        yield cancelled;
        return;
      }
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'GIF import could not be confirmed.',
      );
      return;
    }
    if (!_knownCompletion(asset)) {
      yield const UploadProgress(
        phase: UploadPhase.failed,
        error: 'GIF import could not be confirmed.',
      );
      return;
    }
    final importedId = asset.id;
    var attempt = 0;
    while (!asset.isReady && !asset.hasFailed && attempt < 12) {
      yield UploadProgress(
        phase: UploadPhase.processing,
        assetId: asset.id,
        asset: asset,
      );
      await Future<void>.delayed(Duration(milliseconds: 500 + (attempt * 350)));
      if (!current()) {
        yield cancelled;
        return;
      }
      attempt++;
      try {
        final updated = await byId(asset.id);
        if (!current()) {
          yield cancelled;
          return;
        }
        if (updated.id != importedId || !_knownCompletion(updated)) {
          yield const UploadProgress(
            phase: UploadPhase.failed,
            error: 'GIF status could not be confirmed.',
          );
          return;
        }
        asset = updated;
      } catch (_) {
        break;
      }
    }
    if (!current()) {
      yield cancelled;
      return;
    }
    if (asset.hasFailed) {
      yield UploadProgress(
        phase: UploadPhase.failed,
        assetId: asset.id,
        asset: asset,
        error: 'That GIF could not be processed. Try another one.',
      );
      return;
    }
    yield UploadProgress(
      phase: asset.isReady ? UploadPhase.ready : UploadPhase.processing,
      assetId: asset.id,
      asset: asset,
    );
  }

  Future<MediaAsset> byId(String assetId) async {
    final json = await _api.get(
      '/api/v1/media/${Uri.encodeComponent(assetId)}',
    );
    return MediaAsset.fromJson(json as Map<String, dynamic>);
  }

  /// A single read of the signed-in owner's exact saved draft asset. Unknown is not a deletion.
  Future<MediaAsset?> readDraftAttachment(String assetId) async {
    try {
      final json = await _api.readExactSession(
        '/api/v1/media/${Uri.encodeComponent(assetId)}',
      );
      if (json is Map<String, dynamic> &&
          json['id'] == assetId &&
          const ['IMAGE', 'GIF', 'VIDEO'].contains(json['kind']) &&
          const [
            'PENDING',
            'UPLOADED',
            'PROCESSING',
            'READY',
          ].contains(json['status'])) {
        return MediaAsset.fromJson(json);
      }
    } on ApiException {
      // The same absent/inaccessible outcome cannot authorize erasing a saved reference.
    } on FormatException {
      // An incomplete or unrecognized response is not proof the asset is gone.
    } on TypeError {
      // Compensate only for malformed wire projection, not fatal application errors.
    }
    return null;
  }

  static final _profilePhotoId = RegExp(
    r'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$',
  );

  /// A current authorized static image preview, never an expired signed URL
  /// or a different asset kind. This is also the readiness witness for an
  /// own profile avatar/cover attachment.
  static Rendition? profileImageRendition(
    MediaAsset? asset, {
    required double targetWidth,
    DateTime? now,
  }) {
    if (asset == null || asset.kind != 'IMAGE' || !asset.isReady) return null;
    final instant = now ?? DateTime.now();
    final safe = asset.renditions.where((r) {
      final url = Uri.tryParse(r.url);
      return const {
            'THUMB',
            'SMALL',
            'MEDIUM',
            'LARGE',
            'ORIGINAL',
          }.contains(r.variant) &&
          const {
            'image/jpeg',
            'image/png',
            'image/webp',
          }.contains(r.contentType) &&
          r.expiresAt != null &&
          r.expiresAt!.isAfter(instant) &&
          url != null &&
          const {'http', 'https'}.contains(url.scheme) &&
          url.host.isNotEmpty &&
          url.userInfo.isEmpty &&
          !RegExp(r'[\x00-\x20\x7f]').hasMatch(r.url);
    }).toList();
    if (safe.isEmpty) return null;
    final sized = safe.where((r) => (r.width ?? 0) > 0).toList()
      ..sort((a, b) => a.width!.compareTo(b.width!));
    if (sized.isEmpty) return safe.first;
    for (final row in sized) {
      if (row.width! >= targetWidth) return row;
    }
    return sized.last;
  }

  /// GET /media/{id} is current-session own-only. A READY response must
  /// identify the selected IMAGE and include a current usable rendition;
  /// transport success or a PROCESSING/failed row is not readiness.
  Future<MediaAsset> readOwnProfileImageExact(String assetId) async {
    if (!_profilePhotoId.hasMatch(assetId)) {
      throw const FormatException('Invalid profile image selection');
    }
    var whole = false;
    final raw = await _api.readExactSession(
      '/api/v1/media/${Uri.encodeComponent(assetId)}',
      fresh: true,
      onHeaders: (headers) {
        final h = {
          for (final e in headers.entries) e.key.toLowerCase(): e.value,
        };
        final type = h['content-type'];
        whole =
            type != null &&
            !type.contains(',') &&
            type.split(';').first.trim().toLowerCase() == 'application/json' &&
            !h.containsKey('content-range') &&
            !h.containsKey('x-next-cursor');
      },
    );
    if (!whole ||
        raw is! Map<String, dynamic> ||
        raw['id'] != assetId ||
        raw['kind'] != 'IMAGE' ||
        !const {
          'PENDING',
          'UPLOADED',
          'PROCESSING',
          'READY',
          'FAILED',
          'REJECTED',
        }.contains(raw['status']) ||
        raw['renditions'] is! List) {
      throw const FormatException('Unconfirmed current own profile image');
    }
    final asset = MediaAsset.fromJson(raw);
    if (asset.isReady &&
        profileImageRendition(asset, targetWidth: 96) == null) {
      throw const FormatException('Unconfirmed ready profile image');
    }
    return asset;
  }

  /// Sets alt text. Accessibility rather than decoration — brief §40 — so the composer offers it on
  /// every image and does not bury it.
  Future<void> setAltText(String assetId, String altText) => _api.patch(
    '/api/v1/media/${Uri.encodeComponent(assetId)}/alt-text',
    body: {'altText': altText},
  );

  Future<void> delete(String assetId) =>
      _api.delete('/api/v1/media/${Uri.encodeComponent(assetId)}');

  // ------------------------------------------------------------------ captions

  /// The ticket content type for a caption file — `CaptionProperties.CONTENT_TYPE`. Uploaded through
  /// [upload] like any asset; the processing worker parses it strictly and it becomes `READY` (attachable)
  /// or `REJECTED` with a `CAPTION_<reason>` failure code.
  static const captionContentType = 'text/vtt';

  /// Server-side default ceiling for one caption file (`nexora.media.captions.max-bytes`, 512 KB). The
  /// ticket endpoint is authoritative — a deployment may lower it — so this only spares an upload that
  /// cannot succeed on the default configuration.
  static const captionMaxBytes = 512 * 1024;

  String _captionsPath(String videoId) =>
      '/api/v1/media/${Uri.encodeComponent(videoId)}/captions';

  /// `GET /media/{videoId}/captions` — the caller's own video's tracks, by language. Not paged: the server
  /// bounds it by `max-per-video`.
  Future<List<CaptionTrack>> captions(String videoId) async {
    final json = await _api.get(_captionsPath(videoId));
    return (json as List<dynamic>? ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(CaptionTrack.fromJson)
        .toList(growable: false);
  }

  /// `POST /media/{videoId}/captions` — attaches a `READY` caption asset. A language the video already has
  /// is replaced (and the old file deleted) by the server.
  Future<CaptionTrack> attachCaption(
    String videoId, {
    required String captionAssetId,
    required String language,
    required String label,
  }) async {
    final json = await _api.post(
      _captionsPath(videoId),
      body: {
        'captionAssetId': captionAssetId,
        'language': language,
        'label': label,
      },
    );
    return CaptionTrack.fromJson(json as Map<String, dynamic>);
  }

  /// `DELETE /media/{videoId}/captions/{language}` — removes the track and deletes its caption asset.
  /// Idempotent on the server.
  Future<void> removeCaption(String videoId, String language) =>
      _api.delete('${_captionsPath(videoId)}/${Uri.encodeComponent(language)}');

  /// The text of a track, from its signed URL (no bearer token; see [NexoraApiClient.fetchSignedText]).
  Future<String> captionText(String url) => _api.fetchSignedText(url);
}
