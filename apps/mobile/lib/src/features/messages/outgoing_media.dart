import 'dart:async';
import 'dart:io' show File;

import 'package:flutter/foundation.dart';

import '../../models/message.dart';
import '../../services/media_service.dart';
import '../../util/video_pick.dart';
import '../../widgets/states.dart';

/// Where one outgoing photo, video or voice-note message is: uploading, sending, failed at either step, or done.
enum OutgoingStage { uploading, sending, uploadFailed, sendFailed, sent, cancelled }

/// One attachment message on its way out: the upload, then the `POST /messages` carrying its asset id.
///
/// Owned by the conversation screen, keyed by the message's `clientId`, and rendered inside the optimistic
/// bubble — so progress, cancel and retry live where the person is looking rather than in a separate tray.
///
/// Failed uploads may retry before message dispatch; failed sends are
/// ambiguous and never replayed or deleted on an unverified server.
///
/// The message is sent as soon as the asset is uploaded and handed to processing, not when processing
/// finishes: the server accepts a processing asset, the recipient sees its pending state, and waiting for a
/// transcode would hold a video message for minutes.
class OutgoingMedia extends ChangeNotifier {
  // Private fields, public parameter names — the same trade-off as NexoraApiClient and Outbox.
  // ignore_for_file: prefer_initializing_formals
  OutgoingMedia({
    required this.clientId,
    required this.contentType,
    required MediaService media,
    required Future<Message> Function(String assetId) send,
    this.bytes,
    this.video,
    this.audio,
    this.audioDuration,
    this.providerGifId,
  })  : assert(bytes != null || video != null || audio != null || providerGifId != null),
        _media = media,
        _send = send;

  final String clientId;
  final String contentType;

  /// The picked image, held in memory so the bubble shows it before the upload finishes.
  final Uint8List? bytes;

  /// The picked video, streamed from disk rather than read into memory.
  final PickedVideo? video;

  /// A recorded voice note, streamed from disk like a video.
  final File? audio;

  /// How long the recording is, measured while recording — shown in the bubble until the server's own
  /// probe replaces it.
  final Duration? audioDuration;

  /// A GIF chosen in the provider picker. No bytes pass through the device: the API imports it by id
  /// (`MediaService.importGif`) and the rest of the state machine is the same as for an upload.
  final String? providerGifId;

  final MediaService _media;
  final Future<Message> Function(String assetId) _send;

  bool get isVideo => video != null;
  bool get isAudio => audio != null;
  bool get isGif => providerGifId != null || contentType == 'image/gif';

  OutgoingStage _stage = OutgoingStage.uploading;
  UploadPhase _phase = UploadPhase.requestingTicket;
  double _fraction = 0;
  String? _assetId;
  String? _error;
  Message? _sent;
  StreamSubscription<UploadProgress>? _upload;

  OutgoingStage get stage => _stage;
  UploadPhase get phase => _phase;
  double get fraction => _fraction;
  String? get assetId => _assetId;
  String? get error => _error;
  Message? get sent => _sent;
  bool get failed => _stage == OutgoingStage.uploadFailed || _stage == OutgoingStage.sendFailed;

  /// Starts (or restarts) the upload.
  void start() {
    _upload?.cancel();
    _stage = OutgoingStage.uploading;
    _phase = UploadPhase.requestingTicket;
    _fraction = 0;
    _error = null;
    notifyListeners();

    final file = video?.file ?? audio;
    final gifId = providerGifId;
    final stream = gifId != null
        ? _media.importGif(gifId)
        : file != null
        ? _media.uploadFile(file: file, contentType: contentType)
        : _media.upload(bytes: bytes!, contentType: contentType);
    _upload = stream.listen(
      _onProgress,
      onError: (Object error) => _failUpload(describeError(error)),
    );
  }

  void _onProgress(UploadProgress progress) {
    if (_stage != OutgoingStage.uploading) return;
    _phase = progress.phase;
    _fraction = progress.fraction;
    _assetId = progress.assetId ?? _assetId;
    if (progress.phase == UploadPhase.failed || progress.error != null) {
      _failUpload(progress.error);
      return;
    }
    notifyListeners();
    final uploaded = progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready;
    if (uploaded && _assetId != null) {
      // The rest of the stream is processing polls this message no longer needs.
      _upload?.cancel();
      _upload = null;
      _deliver();
    }
  }

  void _failUpload(String? message) {
    _upload?.cancel();
    _upload = null;
    _stage = OutgoingStage.uploadFailed;
    _error = message ?? '';
    notifyListeners();
  }

  Future<void> _deliver() async {
    final assetId = _assetId;
    if (assetId == null) return;
    _stage = OutgoingStage.sending;
    _error = null;
    notifyListeners();
    try {
      final message = await _send(assetId);
      if (_stage != OutgoingStage.sending) return; // cancelled meanwhile
      _sent = message;
      _stage = OutgoingStage.sent;
    } catch (error) {
      if (_stage != OutgoingStage.sending) return;
      _stage = OutgoingStage.sendFailed;
      _error = describeError(error);
    }
    notifyListeners();
  }

  /// The conversation has already matched an exact own authoritative
  /// receipt to this immutable asset attempt. Stop waiting for the HTTP
  /// result (which may have been lost); its later result cannot overwrite it.
  void confirmFromHistory(Message message) {
    if ((_stage != OutgoingStage.sending && _stage != OutgoingStage.sendFailed) ||
        message.clientId != clientId || message.media.length != 1 ||
        message.media.single.id != _assetId) {
      return;
    }
    _sent = message;
    _stage = OutgoingStage.sent;
    _error = null;
    notifyListeners();
  }

  /// Retry only an upload that never dispatched a message. A failed send
  /// may have landed and must be reviewed, not replayed on unknown servers.
  void retry() {
    if (_stage == OutgoingStage.uploadFailed) {
      _assetId = null;
      start();
    }
  }

  /// Stops the upload. Returns the asset id to delete, if one was created — deleting is the caller's job,
  /// because only the caller knows whether the message was already sent with it.
  String? cancel() {
    _upload?.cancel();
    _upload = null;
    final assetId = _stage == OutgoingStage.sent || _stage == OutgoingStage.sending ||
        _stage == OutgoingStage.sendFailed ? null : _assetId;
    _stage = OutgoingStage.cancelled;
    notifyListeners();
    return assetId;
  }

  @override
  void dispose() {
    _upload?.cancel();
    super.dispose();
  }
}
