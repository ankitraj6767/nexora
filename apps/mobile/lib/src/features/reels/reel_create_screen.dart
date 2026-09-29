import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/video_pick.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import '../../theme/brand.dart';

/// Posts a reel: one vertical clip of up to three minutes, with a caption.
///
/// Reached only when the server reports `videoUpload`, from the reels feed. The clip streams straight to
/// storage and the reel is published while the transcoder is still working — the server accepts a
/// processing asset, and the feed shows the reel as processing until its HLS ladder is ready.
///
/// The duration sent is measured on the device because the create request needs one; the server probes
/// the upload itself and its own measurement is what is stored and capped.
class ReelCreateScreen extends StatefulWidget {
  const ReelCreateScreen({super.key});

  @override
  State<ReelCreateScreen> createState() => _ReelCreateScreenState();
}

class _ReelCreateScreenState extends State<ReelCreateScreen> {
  /// `ShortVideoEntity.MAX_DURATION_MS` on the server.
  static const _maxSeconds = 180;
  static const _captionMax = 2000;

  final _caption = TextEditingController();

  PickedVideo? _video;
  String? _assetId;
  UploadPhase _phase = UploadPhase.ready;
  double _fraction = 0;
  String? _uploadError;
  StreamSubscription<UploadProgress>? _upload;
  String _audience = 'PUBLIC';
  bool _submitting = false;

  @override
  void dispose() {
    _upload?.cancel();
    _caption.dispose();
    super.dispose();
  }

  Future<void> _pick() async {
    final config = NexoraScope.of(context).config.config;
    final PickedVideo? video;
    try {
      video = await pickVideo(config, maxSeconds: _maxSeconds);
    } on VideoPickRefused catch (refused) {
      if (mounted) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted) showMessage(context, L10n.of(context).reelCreatePickFailed, isError: true);
      return;
    }
    if (video == null || !mounted) return;
    setState(() {
      _video = video;
      _assetId = null;
      _uploadError = null;
    });
    _startUpload();
  }

  void _startUpload() {
    final video = _video;
    if (video == null) return;
    _upload?.cancel();
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _uploadError = null;
    });
    _upload = NexoraScope.of(context)
        .media
        .uploadFile(file: video.file, contentType: video.contentType)
        .listen((progress) {
      if (!mounted) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _assetId = progress.assetId ?? _assetId;
        _uploadError = progress.error;
      });
    });
  }

  /// Publishable once the bytes are in storage and the server has taken the asset — `processing` counts.
  bool get _canPost =>
      !_submitting &&
      _video != null &&
      _assetId != null &&
      _uploadError == null &&
      (_phase == UploadPhase.processing || _phase == UploadPhase.ready);

  Future<void> _post() async {
    if (!_canPost) return;
    setState(() => _submitting = true);
    final services = NexoraScope.of(context);
    try {
      final caption = _caption.text.trim();
      await services.stories.createReel(
        mediaAssetId: _assetId!,
        caption: caption.isEmpty ? null : caption,
        durationMs: _video!.durationMs,
        audience: _audience,
      );
      // No `reel_created` in the server's registry, so nothing is recorded rather than a refused name.
      if (!mounted) return;
      context.pop(true);
      showMessage(context, L10n.of(context).reelCreatePosted);
    } catch (error) {
      if (!mounted) return;
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final video = _video;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.reelCreateTitle),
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
          if (video == null)
            OutlinedButton.icon(
              onPressed: _pick,
              icon: const Icon(Icons.video_library_outlined),
              label: Text(l10n.reelCreateChooseVideo),
              style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(96)),
            )
          else ...[
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.movie_outlined, color: colors.textMuted),
              title: Text(video.name, overflow: TextOverflow.ellipsis),
              subtitle: Text(
                '${(video.durationMs / 1000).round()} s · '
                '${(video.byteSize / (1024 * 1024)).toStringAsFixed(1)} MB',
                style: TextStyle(color: colors.textMuted, fontSize: 12),
              ),
              trailing: TextButton(
                onPressed: _submitting ? null : _pick,
                child: Text(l10n.reelCreateChange),
              ),
            ),
            if (_phase != UploadPhase.ready || _uploadError != null)
              UploadProgressRow(
                label: switch (_phase) {
                  UploadPhase.processing => l10n.reelCreateProcessing,
                  UploadPhase.finalising => l10n.reelCreateFinishing,
                  _ => l10n.composerUploading,
                },
                fraction: _fraction,
                error: _uploadError,
                onRetry: _uploadError != null ? _startUpload : null,
              ),
          ],
          const SizedBox(height: Space.x16),
          TextField(
            controller: _caption,
            maxLines: 4,
            minLines: 2,
            maxLength: _captionMax,
            textCapitalization: TextCapitalization.sentences,
            decoration: InputDecoration(labelText: l10n.reelCreateCaptionLabel),
          ),
          const SizedBox(height: Space.x12),
          Text(
            l10n.reelCreateAudienceHeading,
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
                RadioListTile<String>(
                  value: 'PUBLIC',
                  title: Text(l10n.communitySettingsVisibilityPublic),
                  subtitle: Text(l10n.reelCreatePublicBody(Brand.name)),
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                ),
                RadioListTile<String>(
                  value: 'FOLLOWERS',
                  title: Text(l10n.profileFollowers),
                  subtitle: Text(l10n.eventCreateFollowersBody),
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                ),
                RadioListTile<String>(
                  value: 'FRIENDS',
                  title: Text(l10n.profileFriends),
                  subtitle: Text(l10n.eventCreateFriendsBody),
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                ),
              ],
            ),
          ),
          const SizedBox(height: Space.x8),
          Text(
            l10n.reelCreateDurationNote(_maxSeconds ~/ 60),
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
        ],
      ),
    );
  }
}
