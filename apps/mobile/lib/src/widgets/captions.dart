import 'package:flutter/material.dart';
import 'package:video_player/video_player.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/media.dart';
import '../services/media_service.dart';
import '../theme/tokens.dart';
import 'states.dart';

/// Caption playback for any surface that owns a [VideoPlayerController].
///
/// `video_player` renders external text tracks itself: a [ClosedCaptionFile] set on the controller makes
/// `value.caption` follow the position, and [CaptionOverlay] draws it. The platform players' own HLS
/// `SUBTITLES` groups (which the master playlist also carries) are not exposed by the plugin, so the
/// sidecar `.vtt` from `MediaView.captions` is what is used — fetched from its signed URL, never with the
/// session's token.
///
/// Off by default: turning captions on is the viewer's choice, and the menu is one tap from the player.
class VideoCaptions {
  VideoCaptions({required this.media, required this.tracks});

  final MediaService media;
  final List<MediaCaption> tracks;

  /// The track showing, or null for Off.
  MediaCaption? selected;

  /// True while a track is being fetched.
  bool loading = false;

  bool get available => tracks.isNotEmpty;

  /// Switches to [track] (null turns captions off). Returns false when the track could not be loaded, in
  /// which case captions are left off rather than on a stale track.
  Future<bool> select(VideoPlayerController player, MediaCaption? track) async {
    if (track == null) {
      selected = null;
      try {
        await player.setClosedCaptionFile(null);
      } catch (_) {
        // A player disposed mid-choice has nothing left to caption.
      }
      return true;
    }
    loading = true;
    try {
      final text = await media.captionText(track.url);
      final file = WebVTTCaptionFile(text);
      // Parsed eagerly so a malformed file fails here, where it can be reported, not inside the player.
      file.captions;
      await player.setClosedCaptionFile(Future.value(file));
      selected = track;
      return true;
    } catch (_) {
      selected = null;
      try {
        await player.setClosedCaptionFile(null);
      } catch (_) {
        // Disposed while the track was loading.
      }
      return false;
    } finally {
      loading = false;
    }
  }

  /// Opens the menu and applies the choice. [onChanged] repaints the caller; a failure is reported in a
  /// snackbar with localised copy.
  Future<void> choose(
    BuildContext context,
    VideoPlayerController player, {
    required VoidCallback onChanged,
  }) async {
    final l10n = L10n.of(context);
    final choice = await showCaptionPicker(context, tracks: tracks, selected: selected);
    if (choice == null || !context.mounted) return;
    if (choice.track?.language == selected?.language) return;
    final pending = select(player, choice.track);
    onChanged();
    final ok = await pending;
    onChanged();
    if (!ok && context.mounted) showMessage(context, l10n.captionsLoadFailed, isError: true);
  }
}

/// What the caption menu returned: a track, or [track] null for Off. Distinct from a dismissed sheet,
/// which returns no choice at all.
class CaptionChoice {
  const CaptionChoice(this.track);
  final MediaCaption? track;
}

/// The caption menu: Off, then each track by its author's label.
Future<CaptionChoice?> showCaptionPicker(
  BuildContext context, {
  required List<MediaCaption> tracks,
  MediaCaption? selected,
}) {
  return showModalBottomSheet<CaptionChoice>(
    context: context,
    builder: (context) {
      final l10n = L10n.of(context);
      Widget option(MediaCaption? track, String title, {String? subtitle}) {
        final isSelected = track?.language == selected?.language;
        return ListTile(
          key: Key('caption-option-${track?.language ?? 'off'}'),
          title: Text(title),
          subtitle: subtitle == null ? null : Text(subtitle),
          selected: isSelected,
          trailing: isSelected ? const Icon(Icons.check) : null,
          onTap: () => Navigator.of(context).pop(CaptionChoice(track)),
        );
      }

      return SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.all(Space.x16),
                child: Semantics(
                  header: true,
                  child: Text(l10n.captionsMenuTitle, style: Theme.of(context).textTheme.titleMedium),
                ),
              ),
              option(null, l10n.captionsOff),
              for (final track in tracks)
                option(track, track.label, subtitle: track.label == track.language ? null : track.language),
            ],
          ),
        ),
      );
    },
  );
}

/// The CC control, for a dark video surface. Shows its on/off state in the icon and to screen readers.
class CaptionsButton extends StatelessWidget {
  const CaptionsButton({super.key, required this.on, required this.loading, required this.onPressed});

  final bool on;
  final bool loading;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    return Semantics(
      toggled: on,
      child: IconButton(
        key: const Key('captions-button'),
        tooltip: l10n.captionsMenuTitle,
        onPressed: loading ? null : onPressed,
        color: Colors.white,
        disabledColor: Colors.white38,
        style: IconButton.styleFrom(backgroundColor: Colors.black45),
        icon: loading
            ? const SizedBox.square(
                dimension: 20,
                child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white70),
              )
            : Icon(on ? Icons.closed_caption : Icons.closed_caption_off_outlined),
      ),
    );
  }
}

/// The current cue, drawn over the video. Listens to the controller directly so it follows playback even
/// where the surrounding widget does not rebuild per frame (a looping reel).
class CaptionOverlay extends StatelessWidget {
  const CaptionOverlay({super.key, required this.player, this.bottomPadding = Space.x32});

  final VideoPlayerController player;
  final double bottomPadding;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<VideoPlayerValue>(
      valueListenable: player,
      builder: (context, value, _) {
        final text = value.caption.text;
        if (text.isEmpty) return const SizedBox.shrink();
        return Align(
          alignment: Alignment.bottomCenter,
          child: Padding(
            padding: EdgeInsets.fromLTRB(Space.x16, 0, Space.x16, bottomPadding),
            child: Semantics(
              liveRegion: true,
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: const Color(0xB8000000),
                  borderRadius: BorderRadius.circular(Radii.sm),
                ),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x4),
                  child: Text(
                    text,
                    textAlign: TextAlign.center,
                    style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.3),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
