import 'dart:async';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_exception.dart';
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
  const ReelCreateScreen({super.key, this.pickClip});
  final Future<PickedVideo?> Function()? pickClip;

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
  bool _reviewOnly = false;
  bool _uploadVerified = false;
  bool _retired = false;
  int _pickGeneration = 0;
  int _uploadGeneration = 0;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _epoch;

  bool get _ownsScope => mounted && !_retired && _owner != null &&
      _owner == _services.session.profileCacheOwner && _session == _services.api.sessionGeneration;
  bool get _editingAllowed => _ownsScope && !_submitting && !_reviewOnly;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_retireScope);
    _epoch = _services.api.credentialEpochChanges.listen((_) => _retireScope());
  }

  void _retireScope() {
    if (_ownsScope || _retired || !mounted) return;
    _retired = true;
    _pickGeneration++;
    _uploadGeneration++;
    _upload?.cancel();
    _caption.clear();
    setState(() {
      _video = null;
      _assetId = null;
      _uploadVerified = false;
    });
  }


  @override
  void dispose() {
    _services.session.removeListener(_retireScope);
    _epoch?.cancel();
    _upload?.cancel();
    _caption.dispose();
    super.dispose();
  }

  Future<void> _pick() async {
    if (!_editingAllowed) return;
    final generation = ++_pickGeneration;
    bool current() => _editingAllowed && generation == _pickGeneration;
    final config = NexoraScope.of(context).config.config;
    final PickedVideo? video;
    try {
      final override = widget.pickClip;
      video = override == null ? await pickVideo(config, maxSeconds: _maxSeconds) : await override();
    } on VideoPickRefused catch (refused) {
      if (mounted && current()) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted && current()) showMessage(context, L10n.of(context).reelCreatePickFailed, isError: true);
      return;
    }
    if (video == null || !mounted || !current()) return;
    setState(() {
      _video = video;
      _assetId = null;
      _uploadError = null;
    });
    _startUpload();
  }

  void _startUpload() {
    final video = _video;
    if (video == null || !_editingAllowed) return;
    final generation = ++_uploadGeneration;
    bool current() => _ownsScope && generation == _uploadGeneration;
    final l10n = L10n.of(context);
    _upload?.cancel();
    setState(() {
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _assetId = null;
      _uploadVerified = false;
      _uploadError = null;
    });
    _upload = _services.media.uploadFile(file: video.file, contentType: video.contentType)
        .listen((progress) {
      if (!current()) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _assetId = progress.assetId ?? _assetId;
        _uploadError = progress.error;
        final asset = progress.asset;
        _uploadVerified = (progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready) &&
            asset != null && asset.id == _assetId && asset.kind == 'VIDEO' &&
            const ['UPLOADED','PROCESSING','READY'].contains(asset.status);
        if ((progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready) &&
            !_uploadVerified) {
          _uploadError = l10n.stateErrorGeneric;
        }
      });
    }, onError: (Object _) {
      if (!current()) return;
      setState(() { _phase = UploadPhase.failed; _uploadVerified = false; _uploadError = l10n.stateErrorGeneric; });
    });
  }

  bool get _canPost => _editingAllowed && _services.session.isValidated && _video != null &&
      _assetId != null && _uploadVerified && _uploadError == null &&
      (_phase == UploadPhase.processing || _phase == UploadPhase.ready);

  Future<void> _post() async {
    if (!_canPost) return;
    final l10n = L10n.of(context);
    final caption = _caption.text.trim();
    final assetId = _assetId!;
    final durationMs = _video!.durationMs;
    final audience = _audience;
    setState(() => _submitting = true);
    try {
      await _services.stories.createReel(owner: _owner!, mediaAssetId: assetId,
          caption: caption.isEmpty ? null : caption, durationMs: durationMs, audience: audience);
      if (!mounted || !_ownsScope) return;
      showMessage(context, l10n.reelCreatePosted);
      if (context.canPop()) {
        context.pop(true);
      } else {
        context.go('/reels');
      }
    } catch (error) {
      if (!mounted || !_ownsScope) return;
      final ambiguous = error is! ApiException || error.status == 0 || error.status >= 500 ||
          (error.status >= 200 && error.status < 300);
      setState(() { _submitting = false; _reviewOnly = ambiguous; });
      showMessage(context, ambiguous ? l10n.reelCreateUnconfirmed : describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final colors = context.colors;
    final l10n = L10n.of(context);
    final video = _video;
    if (!_ownsScope) {
      return Scaffold(appBar: AppBar(title: Text(l10n.reelCreateTitle)),
          body: EmptyStateView(title: l10n.storyUnavailableTitle, message: l10n.storyUnavailableBody,
              icon: Icons.movie_outlined));
    }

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
          if (_reviewOnly) NoticeBanner(message: l10n.reelCreateUnconfirmed,
              actionLabel: l10n.reelCreateReview, onAction: () { if (_ownsScope) context.push('/me'); }),
          if (video == null)
            OutlinedButton.icon(
              onPressed: _editingAllowed ? _pick : null,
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
                onPressed: _editingAllowed ? _pick : null,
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
                onRetry: _uploadError != null && _editingAllowed ? _startUpload : null,
              ),
          ],
          const SizedBox(height: Space.x16),
          TextField(
            controller: _caption,
            readOnly: !_editingAllowed,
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
              if (!_editingAllowed) return;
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
