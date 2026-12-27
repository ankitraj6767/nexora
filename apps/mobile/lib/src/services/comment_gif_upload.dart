import 'dart:typed_data';

import '../core/api_client.dart';
import '../models/comment.dart';
import '../services/comment_service.dart';
import '../services/media_service.dart';

/// One exact owner-scoped processing status; no raw URL is retained until
/// READY and sanitized ORIGINAL have both been confirmed.
class CommentGifStage {
  const CommentGifStage(this.id, this.status, {this.gif});
  final String id;
  final String status;
  final CommentGif? gif;
  bool get processing =>
      const ['PENDING', 'UPLOADED', 'PROCESSING'].contains(status);
}

/// Comment-specific media handoff: provider import has an exact native 201,
/// upload uses the existing ticket pipeline, and both end at the current
/// owner's exact READY asset read. Never retries an import or upload write.
class CommentGifUpload {
  CommentGifUpload(this._api, this._comments, this._media);
  final NexoraApiClient _api;
  final CommentService _comments;
  final MediaService _media;
  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  bool _current(int epoch, bool Function() selected) =>
      _api.hasSession && _api.credentialEpoch == epoch && selected();

  static bool _whole(Map<String, String> headers) {
    final mime = headers['content-type'];
    return mime != null &&
        !mime.contains(',') &&
        mime.split(';').first.trim().toLowerCase() == 'application/json' &&
        !headers.containsKey('content-range') &&
        (headers['age'] == null || headers['age'] == '0') &&
        !headers.containsKey('warning');
  }

  static CommentGifStage? _stage(Object? raw, {String? expectedId}) {
    if (raw is! Map<String, dynamic> ||
        raw['id'] is! String ||
        !_uuid.hasMatch(raw['id'] as String) ||
        (expectedId != null && raw['id'] != expectedId) ||
        raw['kind'] != 'GIF' ||
        raw['contentType'] != 'image/gif' ||
        !const [
          'PENDING',
          'UPLOADED',
          'PROCESSING',
          'READY',
          'REJECTED',
          'FAILED',
        ].contains(raw['status'])) {
      return null;
    }
    final id = raw['id'] as String, status = raw['status'] as String;
    final gif = CommentGif.fromJson(raw);
    if (status == 'READY' && gif == null) return null;
    return CommentGifStage(id, status, gif: gif);
  }

  Future<CommentGifStage?> readStage(
    String assetId, {
    required bool Function() selected,
  }) async {
    final epoch = _api.credentialEpoch;
    if (!_uuid.hasMatch(assetId) || !_current(epoch, selected)) return null;
    try {
      var complete = false;
      final raw = await _api.readExactSession(
        '/api/v1/media/${Uri.encodeComponent(assetId)}',
        fresh: true,
        onHeaders: (h) => complete = _whole(h),
      );
      if (!complete || !_current(epoch, selected)) return null;
      return _stage(raw, expectedId: assetId);
    } catch (_) {
      return null;
    }
  }

  /// New import starts only after fresh capability and current selection.
  Future<CommentGifStage?> import(
    String providerId, {
    required bool Function() selected,
  }) async {
    final epoch = _api.credentialEpoch;
    if (providerId.trim().isEmpty ||
        providerId.length > 64 ||
        !_current(epoch, selected)) {
      return null;
    }
    try {
      final config = await _comments.currentGifConfig();
      if (config?.gifSearchAvailable != true || !_current(epoch, selected)) {
        return null;
      }
      var complete = false;
      final raw = await _api.postExactSession(
        '/api/v1/media/gifs/import',
        expectedStatus: 201,
        body: {'providerId': providerId},
        onHeaders: (h) => complete = _whole(h),
      );
      if (!complete || !_current(epoch, selected)) return null;
      final accepted = _stage(raw);
      if (accepted == null) return null;
      // Even an immediate READY import is only a selection when the own
      // current read agrees with that exact returned asset.
      return await readStage(accepted.id, selected: selected);
    } catch (_) {
      return null;
    }
  }

  static bool isGif(Uint8List bytes) =>
      bytes.length >= 6 &&
      bytes[0] == 0x47 &&
      bytes[1] == 0x49 &&
      bytes[2] == 0x46 &&
      bytes[3] == 0x38 &&
      (bytes[4] == 0x37 || bytes[4] == 0x39) &&
      bytes[5] == 0x61;

  /// Upload bytes only from the explicitly selected GIF file and keep the
  /// current immutable ticket asset identity, never substitute another ID.
  Future<CommentGifStage?> upload(
    Uint8List bytes, {
    required bool Function() selected,
  }) async {
    final epoch = _api.credentialEpoch;
    if (!isGif(bytes) || !_current(epoch, selected)) return null;
    final config = await _comments.currentGifConfig();
    if (config == null ||
        !config.allowedImageTypes.contains('image/gif') ||
        config.maxImageBytes <= 0 ||
        bytes.length > config.maxImageBytes ||
        !_current(epoch, selected)) {
      return null;
    }
    String? assetId;
    try {
      await for (final progress in _media.upload(
        bytes: bytes,
        contentType: 'image/gif',
      )) {
        if (!_current(epoch, selected)) return null;
        final id = progress.assetId;
        if (id != null) {
          if (!_uuid.hasMatch(id) || (assetId != null && assetId != id)) {
            return null;
          }
          assetId = id;
        }
        if (progress.asset != null && progress.asset!.id != assetId) {
          return null;
        }
        if (progress.phase == UploadPhase.failed ||
            progress.phase == UploadPhase.cancelled) {
          return null;
        }
      }
    } catch (_) {
      return null;
    }
    if (assetId == null || !_current(epoch, selected)) return null;
    return readStage(assetId, selected: selected);
  }
}
