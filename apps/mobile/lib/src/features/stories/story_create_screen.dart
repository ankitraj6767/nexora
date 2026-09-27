import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/video_pick.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';

/// Creates a story: a photo, a video, or text on a colour.
///
/// Video is offered only when the server can transcode it (`videoUpload`), and is capped at
/// [_storyVideoSeconds] because that is the longest a story frame is shown.
///
/// The audience set is four values rather than six, matching the server: `PRIVATE` is a note to self and
/// `CUSTOM` needs a per-item member list the grouped tray read cannot batch.
class StoryCreateScreen extends StatefulWidget {
  const StoryCreateScreen({super.key});

  @override
  State<StoryCreateScreen> createState() => _StoryCreateScreenState();
}

class _StoryCreateScreenState extends State<StoryCreateScreen> {
  final _text = TextEditingController();

  Uint8List? _bytes;
  PickedVideo? _video;
  String? _contentType;
  String? _assetId;
  UploadPhase _phase = UploadPhase.ready;
  double _fraction = 0;
  String? _uploadError;
  StreamSubscription<UploadProgress>? _upload;

  String _background = 'ACCENT';
  String _audience = 'FOLLOWERS';
  bool _submitting = false;

  bool get _isPhoto => _bytes != null;
  bool get _isVideo => _video != null;
  bool get _hasMedia => _isPhoto || _isVideo;

  static const _storyVideoSeconds = 60;

  @override
  void dispose() {
    _upload?.cancel();
    _text.dispose();
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final picker = ImagePicker();
    final XFile? file;
    try {
      file = await picker.pickImage(source: ImageSource.gallery);
    } catch (_) {
      if (mounted) showMessage(context, l10n.storyCreateCantOpenPhotos, isError: true);
      return;
    }
    if (file == null || !mounted) return;

    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final contentType = file.mimeType ?? 'image/jpeg';

    if (!config.allowedImageTypes.contains(contentType)) {
      showMessage(context, l10n.storyCreateUnsupportedType, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(
        context,
        l10n.storyCreateImageTooLarge((config.maxImageBytes / (1024 * 1024)).round()),
        isError: true,
      );
      return;
    }

    setState(() {
      _bytes = bytes;
      _video = null;
      _contentType = contentType;
      _assetId = null;
      _uploadError = null;
    });
    _startUpload();
  }

  Future<void> _pickVideo() async {
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final PickedVideo? video;
    try {
      video = await pickVideo(config, maxSeconds: _storyVideoSeconds);
    } on VideoPickRefused catch (refused) {
      if (mounted) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted) showMessage(context, l10n.storyCreateCantOpenVideos, isError: true);
      return;
    }
    if (video == null || !mounted) return;
    setState(() {
      _video = video;
      _bytes = null;
      _contentType = video!.contentType;
      _assetId = null;
      _uploadError = null;
    });
    _startUpload();
  }

  void _startUpload() {
    final bytes = _bytes;
    final video = _video;
    final contentType = _contentType;
    if ((bytes == null && video == null) || contentType == null) return;

    _upload?.cancel();
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _uploadError = null;
    });

    final media = NexoraScope.of(context).media;
    final uploads = video != null
        ? media.uploadFile(file: video.file, contentType: contentType)
        : media.upload(bytes: bytes!, contentType: contentType);
    _upload = uploads.listen((progress) {
      if (!mounted) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _assetId = progress.assetId ?? _assetId;
        _uploadError = progress.error;
      });
    });
  }

  bool get _canPost {
    if (_submitting) return false;
    if (_hasMedia) {
      return _assetId != null && _uploadError == null && _phase != UploadPhase.failed;
    }
    return _text.text.trim().isNotEmpty;
  }

  Future<void> _post() async {
    if (!_canPost) return;
    final l10n = L10n.of(context);
    setState(() => _submitting = true);
    final services = NexoraScope.of(context);
    try {
      await services.stories.create(
        kind: _isVideo ? 'VIDEO' : (_isPhoto ? 'PHOTO' : 'TEXT'),
        mediaAssetId: _hasMedia ? _assetId : null,
        textBody: _hasMedia ? null : _text.text.trim(),
        background: _hasMedia ? null : _background,
        audience: _audience,
      );
      services.analytics.record('story_created');
      if (!mounted) return;
      context.pop();
      showMessage(context, l10n.storyCreatePosted);
    } catch (error) {
      if (!mounted) return;
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = NexoraScope.of(context).config.config;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.storiesAdd),
        actions: [
          Padding(
            padding: const EdgeInsets.all(Space.x8),
            child: FilledButton(
              onPressed: _canPost ? _post : null,
              style: FilledButton.styleFrom(minimumSize: const Size(64, 36)),
              child: _submitting
                  ? const SizedBox(
                      width: 16,
                      height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : Text(l10n.actionPost),
            ),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(Space.x16),
        children: [
          AspectRatio(
            aspectRatio: 9 / 16,
            child: Container(
              decoration: BoxDecoration(
                color: _hasMedia ? colors.surfaceSunken : _backgroundFor(context, _background),
                borderRadius: BorderRadius.circular(Radii.lg),
                border: Border.all(color: colors.border),
              ),
              clipBehavior: Clip.antiAlias,
              child: _isVideo
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.movie_outlined, size: 40, color: colors.textMuted),
                          const SizedBox(height: Space.x8),
                          Text(
                            l10n.storyCreateVideoSummary(
                              _video!.name,
                              (_video!.durationMs / 1000).round(),
                            ),
                            style: TextStyle(color: colors.textMuted, fontSize: 13),
                          ),
                        ],
                      ),
                    )
                  : _isPhoto
                  ? Image.memory(_bytes!, fit: BoxFit.cover)
                  : Center(
                      child: Padding(
                        padding: const EdgeInsets.all(Space.x24),
                        child: TextField(
                          controller: _text,
                          maxLines: null,
                          maxLength: 280,
                          textAlign: TextAlign.center,
                          textCapitalization: TextCapitalization.sentences,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 22,
                            fontWeight: FontWeight.w600,
                            height: 1.35,
                          ),
                          decoration: InputDecoration(
                            hintText: l10n.storyCreateTextHint,
                            hintStyle: const TextStyle(color: Colors.white70),
                            border: InputBorder.none,
                            enabledBorder: InputBorder.none,
                            focusedBorder: InputBorder.none,
                            filled: false,
                            counterText: '',
                          ),
                          onChanged: (_) => setState(() {}),
                        ),
                      ),
                    ),
            ),
          ),
          const SizedBox(height: Space.x12),
          if (_hasMedia && (_phase != UploadPhase.ready || _uploadError != null))
            UploadProgressRow(
              label: _phase == UploadPhase.processing
                  ? l10n.composerProcessing
                  : l10n.composerUploading,
              fraction: _fraction,
              error: _uploadError,
              onRetry: _uploadError != null ? _startUpload : null,
            ),
          if (_hasMedia)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: () {
                  _upload?.cancel();
                  setState(() {
                    _bytes = null;
                    _video = null;
                    _contentType = null;
                    _assetId = null;
                    _uploadError = null;
                  });
                },
                icon: const Icon(Icons.close, size: 16),
                label: Text(_isVideo ? l10n.storyCreateRemoveVideo : l10n.storyCreateRemovePhoto),
              ),
            )
          else
            Row(
              children: [
                IconButton(
                  onPressed: _pickPhoto,
                  icon: const Icon(Icons.image_outlined),
                  tooltip: l10n.storyCreateAddPhoto,
                ),
                if (config.videoUploadAvailable)
                  IconButton(
                    onPressed: _pickVideo,
                    icon: const Icon(Icons.videocam_outlined),
                    tooltip: l10n.storyCreateAddVideo,
                  ),
                const SizedBox(width: Space.x8),
                Expanded(
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final token in const ['ACCENT', 'SUCCESS', 'WARNING', 'DANGER', 'INK'])
                          GestureDetector(
                            onTap: () => setState(() => _background = token),
                            child: Container(
                              width: 32,
                              height: 32,
                              margin: const EdgeInsetsDirectional.only(end: Space.x8),
                              decoration: BoxDecoration(
                                color: _backgroundFor(context, token),
                                shape: BoxShape.circle,
                                border: Border.all(
                                  color: _background == token ? colors.text : colors.border,
                                  width: _background == token ? 2 : 1,
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          if (!config.videoUploadAvailable)
            Padding(
              padding: const EdgeInsetsDirectional.only(top: Space.x8),
              child: Text(
                l10n.storyCreateVideoUnavailable,
                style: TextStyle(color: colors.textSubtle, fontSize: 12),
              ),
            ),
          const SizedBox(height: Space.x20),
          Text(
            l10n.storyCreateWhoCanSee,
            style: TextStyle(
              color: colors.textSubtle,
              fontSize: 11,
              fontWeight: FontWeight.w600,
              letterSpacing: 0.6,
            ),
          ),
          RadioGroup<String>(
            groupValue: _audience,
            onChanged: (value) {
              if (_submitting) return;
              setState(() => _audience = value ?? _audience);
            },
            child: Column(
              children: [
                for (final option in [
                  ('PUBLIC', l10n.storyCreateAudiencePublic, l10n.storyCreateAudiencePublicBody),
                  ('FOLLOWERS', l10n.profileFollowers, l10n.storyCreateAudienceFollowersBody),
                  ('FRIENDS', l10n.profileFriends, l10n.storyCreateAudienceFriendsBody),
                  (
                    'CLOSE_FRIENDS',
                    l10n.privacyScreenValueCloseFriends,
                    l10n.storyCreateAudienceCloseFriendsBody,
                  ),
                ])
                  RadioListTile<String>(
                    value: option.$1,
                    title: Text(option.$2),
                    subtitle: Text(option.$3),
                    contentPadding: EdgeInsets.zero,
                    dense: true,
                  ),
              ],
            ),
          ),
          const SizedBox(height: Space.x16),
          Text(
            l10n.storyCreateExpiryNote((config.storyDurationSeconds / 3600).round()),
            style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
          ),
        ],
      ),
    );
  }

  static Color _backgroundFor(BuildContext context, String token) {
    final colors = context.colors;
    return switch (token) {
      'ACCENT' => colors.accent,
      'SUCCESS' => colors.success,
      'WARNING' => colors.warning,
      'DANGER' => colors.danger,
      'INK' => colors.text,
      _ => colors.accent,
    };
  }
}
