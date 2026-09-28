import 'dart:async';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/media.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/caption_language.dart';
import '../../widgets/states.dart';

/// A caption file chosen from the device.
class PickedCaptionFile {
  const PickedCaptionFile({required this.name, required this.bytes});
  final String name;
  final Uint8List bytes;
}

/// Asks the platform for one file. Null when the person cancelled.
typedef CaptionFilePicker = Future<PickedCaptionFile?> Function();

/// The platform document picker.
///
/// `FileType.any` rather than `custom` + `['vtt']`: Android filters custom extensions through the MIME map,
/// which does not know `text/vtt` on every device, and a filter that hides the right file is worse than a
/// check after choosing. The extension and size are checked in the sheet; the content is checked by the
/// server's parser, which is the only check that counts.
Future<PickedCaptionFile?> pickCaptionFileFromDevice() async {
  final result = await FilePicker.pickFiles(type: FileType.any, withData: true);
  final file = result?.files.firstOrNull;
  if (file == null) return null;
  final bytes = file.bytes;
  if (bytes == null) throw const FormatException('unreadable');
  return PickedCaptionFile(name: file.name, bytes: bytes);
}

/// Opens [CaptionsSheet] for the videos among [media]. Does nothing when there are none.
Future<void> showCaptionsSheet(BuildContext context, List<MediaAsset> media) async {
  final videos = media.where((asset) => asset.isVideo).toList(growable: false);
  if (videos.isEmpty) return;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (context) => CaptionsSheet(videos: videos),
  );
}

/// Managing the caption tracks of one's own video: list, add (upload a `.vtt`, then attach it) and remove.
///
/// The server is owner-only on both halves — the video and the caption file must be the caller's
/// (`CaptionService`), so this is offered from the author's own post menu and anything else answers
/// `MEDIA_NOT_FOUND`. Adding a track is two calls the person sees as one: the file goes through the ordinary
/// media ticket (`text/vtt`), is parsed by the worker, and only a `READY` file can be attached. A file still
/// being checked after the upload's polling is kept, so trying again attaches it without re-uploading.
class CaptionsSheet extends StatefulWidget {
  const CaptionsSheet({super.key, required this.videos, this.pickFile = pickCaptionFileFromDevice});

  /// The post's videos; a chooser is shown when there is more than one.
  final List<MediaAsset> videos;

  /// Injectable so tests need no platform channel.
  final CaptionFilePicker pickFile;

  @override
  State<CaptionsSheet> createState() => _CaptionsSheetState();
}

enum _FileProblem { missing, notVtt, tooLarge, empty, unreadable }

enum _Busy { none, uploading, checking, attaching }

class _CaptionsSheetState extends State<CaptionsSheet> {
  late MediaService _media;
  late String _videoId = widget.videos.first.id;

  List<CaptionTrack>? _tracks;
  Object? _loadError;
  bool _loading = true;

  PickedCaptionFile? _file;
  _FileProblem? _fileProblem;

  /// An uploaded caption asset not yet attached, and the file it came from — reused on retry.
  String? _uploadedAssetId;
  PickedCaptionFile? _uploadedFrom;

  final _language = TextEditingController();
  final _label = TextEditingController();
  String? _languageError;
  String? _labelError;

  _Busy _busy = _Busy.none;
  String? _error;
  final Set<String> _removing = {};

  @override
  void initState() {
    super.initState();
    _media = NexoraScope.of(context).media;
    _load();
  }

  @override
  void dispose() {
    _language.dispose();
    _label.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final videoId = _videoId;
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      final tracks = await _media.captions(videoId);
      if (!mounted || videoId != _videoId) return;
      setState(() {
        _tracks = tracks;
        _loading = false;
      });
    } catch (error) {
      if (!mounted || videoId != _videoId) return;
      setState(() {
        _loadError = error;
        _loading = false;
      });
    }
  }

  void _switchVideo(String id) {
    if (id == _videoId || _busy != _Busy.none) return;
    setState(() {
      _videoId = id;
      _tracks = null;
      _error = null;
    });
    _load();
  }

  Future<void> _choose() async {
    PickedCaptionFile? picked;
    try {
      picked = await widget.pickFile();
    } catch (_) {
      if (mounted) setState(() => _fileProblem = _FileProblem.unreadable);
      return;
    }
    if (picked == null || !mounted) return;
    final chosen = picked;
    final problem = !chosen.name.toLowerCase().endsWith('.vtt')
        ? _FileProblem.notVtt
        : chosen.bytes.isEmpty
            ? _FileProblem.empty
            : chosen.bytes.length > MediaService.captionMaxBytes
                ? _FileProblem.tooLarge
                : null;
    setState(() {
      _fileProblem = problem;
      _file = problem == null ? chosen : null;
      _error = null;
    });
  }

  String _fileProblemText(L10n l10n, _FileProblem problem) => switch (problem) {
        _FileProblem.missing => l10n.captionsFileRequired,
        _FileProblem.notVtt => l10n.captionsFileNotVtt,
        _FileProblem.tooLarge => l10n.captionsFileTooLarge(MediaService.captionMaxBytes ~/ 1024),
        _FileProblem.empty => l10n.captionsFileEmpty,
        _FileProblem.unreadable => l10n.captionsFileUnreadable,
      };

  Future<void> _add() async {
    final l10n = L10n.of(context);
    final language = canonicalCaptionLanguage(_language.text);
    final labelProblem = captionLabelProblem(_label.text);
    setState(() {
      _languageError = language == null ? l10n.captionsLanguageInvalid : null;
      _labelError = switch (labelProblem) {
        null => null,
        CaptionLabelProblem.required => l10n.captionsLabelRequired,
        CaptionLabelProblem.tooLong => l10n.captionsLabelTooLong(captionLabelMaxLength),
        CaptionLabelProblem.invalidCharacters => l10n.captionsLabelInvalid,
      };
      _error = null;
    });
    final file = _file;
    if (file == null) {
      setState(() => _fileProblem ??= _FileProblem.missing);
      return;
    }
    if (language == null || labelProblem != null) return;
    if (language != _language.text.trim()) _language.text = language;

    final videoId = _videoId;
    var assetId = identical(_uploadedFrom, file) ? _uploadedAssetId : null;
    if (assetId == null) {
      setState(() => _busy = _Busy.uploading);
      UploadProgress? last;
      await for (final progress
          in _media.upload(bytes: file.bytes, contentType: MediaService.captionContentType)) {
        last = progress;
        if (!mounted) return;
        if (progress.phase == UploadPhase.processing && _busy != _Busy.checking) {
          setState(() => _busy = _Busy.checking);
        }
      }
      if (!mounted) return;
      final outcome = last;
      if (outcome == null || outcome.phase == UploadPhase.failed || outcome.assetId == null) {
        setState(() {
          _busy = _Busy.none;
          _error = outcome?.asset?.hasFailed == true
              ? l10n.captionsFileRejected
              : (outcome?.error ?? l10n.captionsUploadFailed);
        });
        return;
      }
      assetId = outcome.assetId;
      _uploadedAssetId = assetId;
      _uploadedFrom = file;
      if (outcome.phase != UploadPhase.ready) {
        setState(() {
          _busy = _Busy.none;
          _error = l10n.captionsStillChecking;
        });
        return;
      }
    }

    setState(() => _busy = _Busy.attaching);
    try {
      final track = await _media.attachCaption(
        videoId,
        captionAssetId: assetId!,
        language: language,
        label: _label.text.trim(),
      );
      if (!mounted) return;
      setState(() {
        _busy = _Busy.none;
        _file = null;
        _uploadedAssetId = null;
        _uploadedFrom = null;
        _language.clear();
        _label.clear();
        // The server replaces an existing language, so the new track takes its place.
        _tracks = [
          ...?_tracks?.where((t) => t.language != track.language),
          track,
        ]..sort((a, b) => a.language.compareTo(b.language));
      });
      showMessage(context, l10n.captionsAdded);
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _busy = _Busy.none;
        _error = describeError(error);
      });
    }
  }

  Future<void> _remove(CaptionTrack track) async {
    final l10n = L10n.of(context);
    final confirmed = await confirmDestructive(
      context,
      title: l10n.captionsRemoveTitle,
      message: l10n.captionsRemoveBody(track.label),
      confirmLabel: l10n.actionRemove,
    );
    if (!confirmed || !mounted) return;
    final videoId = _videoId;
    setState(() => _removing.add(track.language));
    try {
      await _media.removeCaption(videoId, track.language);
      if (!mounted) return;
      setState(() {
        _removing.remove(track.language);
        if (videoId == _videoId) {
          _tracks = _tracks?.where((t) => t.language != track.language).toList();
        }
      });
      showMessage(context, l10n.captionsRemoved);
    } catch (error) {
      if (!mounted) return;
      setState(() => _removing.remove(track.language));
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final busy = _busy != _Busy.none;
    final file = _file;
    final fileProblem = _fileProblem;
    final error = _error;
    return Padding(
      padding: EdgeInsetsDirectional.only(
        start: Space.x16,
        end: Space.x16,
        top: Space.x16,
        bottom: MediaQuery.of(context).viewInsets.bottom + Space.x16,
      ),
      child: SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(l10n.captionsSheetTitle, style: Theme.of(context).textTheme.titleLarge),
              ),
              const SizedBox(height: Space.x8),
              Text(l10n.captionsSheetIntro, style: TextStyle(color: colors.textMuted, fontSize: 13)),
              if (widget.videos.length > 1) ...[
                const SizedBox(height: Space.x12),
                Wrap(
                  spacing: Space.x8,
                  children: [
                    for (final (index, video) in widget.videos.indexed)
                      ChoiceChip(
                        key: Key('captions-video-${video.id}'),
                        label: Text(l10n.captionsVideoNumber(index + 1)),
                        selected: video.id == _videoId,
                        onSelected: busy ? null : (_) => _switchVideo(video.id),
                      ),
                  ],
                ),
              ],
              const SizedBox(height: Space.x12),
              _trackList(context, l10n),
              const Divider(height: Space.x32),
              Semantics(
                header: true,
                child: Text(l10n.captionsAddHeading, style: Theme.of(context).textTheme.titleMedium),
              ),
              const SizedBox(height: Space.x8),
              // Stacked rather than side by side: the theme's buttons are full-width.
              OutlinedButton.icon(
                key: const Key('captions-choose-file'),
                onPressed: busy ? null : _choose,
                icon: const Icon(Icons.upload_file_outlined),
                label: Text(file == null ? l10n.captionsChooseFile : l10n.captionsChangeFile),
              ),
              const SizedBox(height: Space.x4),
              Text(
                file?.name ?? l10n.captionsFileNone,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: colors.textMuted, fontSize: 13),
              ),
              if (fileProblem != null) ...[
                const SizedBox(height: Space.x4),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _fileProblemText(l10n, fileProblem),
                    style: TextStyle(color: colors.danger, fontSize: 12),
                  ),
                ),
              ],
              const SizedBox(height: Space.x12),
              TextField(
                key: const Key('captions-language'),
                controller: _language,
                enabled: !busy,
                maxLength: captionLanguageMaxLength,
                autocorrect: false,
                enableSuggestions: false,
                decoration: InputDecoration(
                  labelText: l10n.captionsLanguageLabel,
                  helperText: l10n.captionsLanguageHelper,
                  errorText: _languageError,
                  counterText: '',
                ),
              ),
              const SizedBox(height: Space.x12),
              TextField(
                key: const Key('captions-label'),
                controller: _label,
                enabled: !busy,
                maxLength: captionLabelMaxLength,
                decoration: InputDecoration(
                  labelText: l10n.captionsLabelLabel,
                  helperText: l10n.captionsLabelHelper,
                  errorText: _labelError,
                ),
              ),
              if (error != null) ...[
                const SizedBox(height: Space.x8),
                Semantics(
                  liveRegion: true,
                  child: Text(error, style: TextStyle(color: colors.danger, fontSize: 13)),
                ),
              ],
              const SizedBox(height: Space.x12),
              FilledButton(
                key: const Key('captions-add'),
                onPressed: busy ? null : _add,
                child: busy
                    ? Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          const SizedBox.square(
                            dimension: 16,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                          const SizedBox(width: Space.x8),
                          Text(switch (_busy) {
                            _Busy.uploading => l10n.captionsUploading,
                            _Busy.checking => l10n.captionsChecking,
                            _ => l10n.captionsAttaching,
                          }),
                        ],
                      )
                    : Text(l10n.captionsAdd),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _trackList(BuildContext context, L10n l10n) {
    final colors = context.colors;
    final loadError = _loadError;
    if (_loading && _tracks == null) {
      return const Padding(
        padding: EdgeInsets.all(Space.x16),
        child: Center(child: CircularProgressIndicator()),
      );
    }
    if (loadError != null) {
      return NoticeBanner(
        message: describeError(loadError),
        icon: Icons.error_outline,
        tone: NoticeTone.danger,
        actionLabel: l10n.actionRetry,
        onAction: _load,
      );
    }
    final tracks = _tracks ?? const <CaptionTrack>[];
    if (tracks.isEmpty) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: Space.x8),
        child: Text(l10n.captionsEmpty, style: TextStyle(color: colors.textMuted)),
      );
    }
    return Column(
      children: [
        for (final track in tracks)
          ListTile(
            key: Key('caption-track-${track.language}'),
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.closed_caption_outlined),
            title: Text(track.label),
            subtitle: Text(
              track.isPlayable ? track.language : l10n.captionsTrackPending(track.language),
            ),
            trailing: _removing.contains(track.language)
                ? const SizedBox.square(
                    dimension: 24,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : IconButton(
                    key: Key('caption-remove-${track.language}'),
                    tooltip: l10n.captionsRemoveTooltip(track.label),
                    icon: const Icon(Icons.delete_outline),
                    onPressed: _busy == _Busy.none ? () => _remove(track) : null,
                  ),
          ),
      ],
    );
  }
}
