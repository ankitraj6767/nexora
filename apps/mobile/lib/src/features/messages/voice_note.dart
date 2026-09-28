import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:just_audio/just_audio.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';

/// Voice notes: recording one to send, and playing one back.
///
/// The recorder writes AAC-LC in an MP4 container (`.m4a`), mono at 64 kbps — which the media pipeline
/// accepts as `audio/mp4` (`AttachmentLimits.allowedAudioTypes`) and verifies by its `ftyp` box. The file is
/// streamed to storage like a video, and the message is sent with its asset id alone: a voice note always
/// travels without other attachments. Playback uses the asset's `ORIGINAL` rendition, since audio is
/// promoted unchanged rather than transcoded.

/// "0:07", "12:34".
String formatVoiceDuration(Duration value) {
  final minutes = value.inMinutes;
  final seconds = value.inSeconds.remainder(60).toString().padLeft(2, '0');
  return '$minutes:$seconds';
}

/// Records one voice note to a temporary file.
class VoiceNoteRecorder {
  final AudioRecorder _recorder = AudioRecorder();
  String? _path;

  /// Asks for the microphone if needed. False when refused — the caller explains, rather than retrying a
  /// prompt the OS will not show again.
  Future<bool> hasPermission() => _recorder.hasPermission();

  Future<void> start() async {
    final dir = await getTemporaryDirectory();
    final path = '${dir.path}/voice-${DateTime.now().microsecondsSinceEpoch}.m4a';
    await _recorder.start(
      const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 64000, sampleRate: 44100, numChannels: 1),
      path: path,
    );
    _path = path;
  }

  /// Stops and returns the recording, or null if nothing was written.
  Future<File?> stop() async {
    final path = await _recorder.stop() ?? _path;
    _path = null;
    if (path == null) return null;
    final file = File(path);
    return await file.exists() ? file : null;
  }

  /// Stops and discards the recording.
  Future<void> cancel() async {
    _path = null;
    await _recorder.cancel();
  }

  Future<void> dispose() => _recorder.dispose();
}

/// A voice note in a message bubble: play/pause, progress and duration.
///
/// The player is created on first play, not on build, so a thread full of voice notes opens no audio
/// sessions until somebody listens to one. A note still processing has no playable rendition yet and says
/// so rather than offering a button that cannot work.
class VoiceNotePlayer extends StatefulWidget {
  const VoiceNotePlayer({super.key, required this.asset});

  final MediaAsset asset;

  @override
  State<VoiceNotePlayer> createState() => _VoiceNotePlayerState();
}

class _VoiceNotePlayerState extends State<VoiceNotePlayer> {
  AudioPlayer? _player;
  final List<StreamSubscription<Object?>> _subscriptions = [];
  Duration _position = Duration.zero;
  Duration? _duration;
  bool _playing = false;
  bool _loading = false;
  bool _failed = false;

  String? get _url => widget.asset.original?.url;

  @override
  void dispose() {
    for (final subscription in _subscriptions) {
      subscription.cancel();
    }
    _player?.dispose();
    super.dispose();
  }

  Future<void> _toggle() async {
    final url = _url;
    if (url == null) return;
    var player = _player;
    if (player == null) {
      player = _player = AudioPlayer();
      _subscriptions
        ..add(player.positionStream.listen((position) {
          if (mounted) setState(() => _position = position);
        }))
        ..add(player.durationStream.listen((duration) {
          if (mounted && duration != null) setState(() => _duration = duration);
        }))
        ..add(player.playerStateStream.listen((state) {
          if (!mounted) return;
          if (state.processingState == ProcessingState.completed) {
            player?.pause();
            player?.seek(Duration.zero);
          }
          setState(() => _playing = state.playing && state.processingState != ProcessingState.completed);
        }));
      setState(() {
        _loading = true;
        _failed = false;
      });
      try {
        await player.setUrl(url);
      } catch (_) {
        // Usually an expired signed URL on a thread left open a long time; reopening the thread re-signs it.
        await player.dispose();
        _player = null;
        for (final subscription in _subscriptions) {
          await subscription.cancel();
        }
        _subscriptions.clear();
        if (mounted) {
          setState(() {
            _loading = false;
            _failed = true;
          });
        }
        return;
      }
      if (mounted) setState(() => _loading = false);
    }
    if (player.playing) {
      await player.pause();
    } else {
      unawaited(player.play());
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final known = _duration ??
        (widget.asset.durationMs == null ? null : Duration(milliseconds: widget.asset.durationMs!));
    final playable = _url != null && !widget.asset.hasFailed;
    final fraction = known == null || known.inMilliseconds == 0
        ? 0.0
        : (_position.inMilliseconds / known.inMilliseconds).clamp(0.0, 1.0);
    final durationLabel = known == null ? '' : formatVoiceDuration(known);

    return SizedBox(
      width: 220,
      child: Row(
        children: [
          Semantics(
            button: true,
            label: _playing
                ? l10n.voicePause
                : known == null
                    ? l10n.voicePlay
                    : l10n.voicePlayLength(durationLabel),
            excludeSemantics: true,
            child: IconButton(
              onPressed: playable && !_loading ? _toggle : null,
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
              icon: _loading
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : Icon(_playing ? Icons.pause_circle_filled : Icons.play_circle_fill, size: 32),
              color: colors.accent,
            ),
          ),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                ExcludeSemantics(
                  child: LinearProgressIndicator(
                    value: fraction,
                    minHeight: 3,
                    backgroundColor: colors.border,
                  ),
                ),
                const SizedBox(height: Space.x4),
                Text(
                  _failed
                      ? l10n.voiceCouldNotPlay
                      : widget.asset.hasFailed
                          ? l10n.voiceFailed
                          : !playable
                              ? l10n.voiceProcessing
                              : _playing || _position > Duration.zero
                                  ? '${formatVoiceDuration(_position)} / $durationLabel'
                                  : durationLabel.isEmpty
                                      ? l10n.voiceNote
                                      : durationLabel,
                  style: TextStyle(
                    fontSize: 11,
                    color: _failed || widget.asset.hasFailed ? colors.danger : colors.textSubtle,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
