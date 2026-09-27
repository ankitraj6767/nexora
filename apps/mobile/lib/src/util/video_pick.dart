import 'dart:io' show File;

import 'package:image_picker/image_picker.dart';
import 'package:video_player/video_player.dart';

import '../models/app_config.dart';

/// A clip chosen from the gallery, checked against the server's limits.
class PickedVideo {
  const PickedVideo({
    required this.file,
    required this.contentType,
    required this.byteSize,
    required this.durationMs,
    required this.name,
  });

  final File file;
  final String contentType;
  final int byteSize;

  /// Measured on the device. The server probes the upload itself and its number wins; this one is for the
  /// limit check before a large upload starts, and for the reel request which needs a duration up front.
  final int durationMs;
  final String name;
}

/// Why a pick was refused, in words the user can act on.
class VideoPickRefused implements Exception {
  const VideoPickRefused(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Maps a file to the content type the ticket will be pinned to.
///
/// The picker's own MIME type is preferred; the extension is the fallback because Android's gallery
/// frequently reports none. Anything not recognised returns null and is refused rather than guessed.
String? videoContentType(String name, String? mimeType) {
  if (mimeType != null && mimeType.startsWith('video/')) return mimeType;
  final lower = name.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  return null;
}

/// Opens the gallery for one video and validates it. Returns null when the user cancels.
///
/// Throws [VideoPickRefused] for a type, size or length the server would refuse. Checking here is a
/// courtesy that saves a doomed upload of a few hundred megabytes; the server checks again regardless.
///
/// [maxSeconds] narrows the server's limit further — reels are shorter than posts.
Future<PickedVideo?> pickVideo(AppConfig config, {int? maxSeconds}) async {
  final limitSeconds = [
    if (config.maxVideoSeconds > 0) config.maxVideoSeconds,
    ?maxSeconds,
  ].fold<int?>(null, (a, b) => a == null || b < a ? b : a);

  final XFile? picked = await ImagePicker().pickVideo(
    source: ImageSource.gallery,
    maxDuration: limitSeconds == null ? null : Duration(seconds: limitSeconds),
  );
  if (picked == null) return null;

  final contentType = videoContentType(picked.name, picked.mimeType);
  if (contentType == null || !config.allowedVideoTypes.contains(contentType)) {
    throw const VideoPickRefused('That video format isn\u2019t supported. Try an MP4.');
  }

  final file = File(picked.path);
  final size = await file.length();
  if (config.maxVideoBytes > 0 && size > config.maxVideoBytes) {
    throw VideoPickRefused(
        'That video is larger than ${(config.maxVideoBytes / (1024 * 1024)).round()} MB.');
  }

  final durationMs = await probeDurationMs(file);
  if (durationMs <= 0) {
    throw const VideoPickRefused('That video could not be read. Try a different one.');
  }
  if (limitSeconds != null && durationMs > limitSeconds * 1000) {
    throw VideoPickRefused('That video is longer than $limitSeconds seconds.');
  }

  return PickedVideo(
    file: file,
    contentType: contentType,
    byteSize: size,
    durationMs: durationMs,
    name: picked.name,
  );
}

/// Reads a local clip's duration with the platform player. 0 when it cannot be opened.
Future<int> probeDurationMs(File file) async {
  final probe = VideoPlayerController.file(file);
  try {
    await probe.initialize();
    return probe.value.duration.inMilliseconds;
  } catch (_) {
    return 0;
  } finally {
    await probe.dispose();
  }
}
