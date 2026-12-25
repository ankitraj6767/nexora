import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/video_pick.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';
import '../../widgets/user_picker.dart';
import 'story_sticker_positioner.dart';
import '../../models/story.dart';
import '../../models/story_sticker_layout.dart';
import '../../theme/brand.dart';

/// Creates a story: a photo, a video, or text on a colour.
///
/// Video is offered only when the server can transcode it (`videoUpload`), and is capped at
/// [_storyVideoSeconds] because that is the longest a story frame is shown.
///
/// The audience set is four values rather than six, matching the server: `PRIVATE` is a note to self and
/// `CUSTOM` needs a per-item member list the grouped tray read cannot batch.
class StoryCreateScreen extends StatefulWidget {
  const StoryCreateScreen({super.key, this.pickPhoto});
  // Injectable picker input for synthetic host tests; production uses the OS.
  final Future<({Uint8List bytes, String contentType})?> Function()? pickPhoto;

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
  bool _reviewOnly = false;
  bool _uploadVerified = false;
  bool _retired = false;
  int _pickGeneration = 0;
  int _uploadGeneration = 0;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _scopeEpoch;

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
    _scopeEpoch = _services.api.credentialEpochChanges.listen((_) => _retireScope());
  }

  void _retireScope() {
    if (_ownsScope || _retired || !mounted) return;
    _retired = true;
    _pickGeneration++;
    _uploadGeneration++;
    _upload?.cancel();
    _text.clear();
    _question.clear();
    for (final option in _options) {
      option.clear();
    }
    setState(() {
      _bytes = null;
      _video = null;
      _contentType = null;
      _assetId = null;
      _uploadVerified = false;
      _mentions.clear();
      _positions.clear();
      _pollOn = false;
    });
  }


  // Stickers. A mention sends only the account id — the server resolves the handle it shows.
  final List<({String userId, String handle})> _mentions = [];
  bool _pollOn = false;
  final _question = TextEditingController();
  final List<TextEditingController> _options = [TextEditingController(), TextEditingController()];

  int get _stickerCount => _mentions.length + (_pollOn ? 1 : 0);

  bool get _pollValid =>
      !_pollOn || StoryStickerRules.pollIsValid(_question.text, _options.map((c) => c.text).toList());

  /// Positions the author chose, by [StickerLayout] key; a sticker without one sits at its automatic spot.
  final Map<String, StickerPoint> _positions = {};

  StickerPoint _mentionPosition(int index) =>
      _positions[StickerLayout.mentionKey(_mentions[index].userId)] ??
      StickerLayout.defaultPosition('MENTION', index);

  StickerPoint get _pollPosition => _positions[StickerLayout.pollKey] ?? StickerLayout.defaultPosition('POLL', 0);

  List<StorySticker> get _stickers => [
        for (var i = 0; i < _mentions.length; i++)
          StorySticker.mention(
            userId: _mentions[i].userId,
            positionX: _mentionPosition(i).x,
            positionY: _mentionPosition(i).y,
          ),
        if (_pollOn)
          StorySticker.pollDraft(
            question: _question.text,
            options: _options.map((c) => c.text).toList(),
            positionX: _pollPosition.x,
            positionY: _pollPosition.y,
          ),
      ];

  /// The stickers as the preview shows them, for dragging into place.
  List<PlacedStorySticker> _placed(L10n l10n) => [
        for (var i = 0; i < _mentions.length; i++)
          PlacedStorySticker(
            key: StickerLayout.mentionKey(_mentions[i].userId),
            kind: 'MENTION',
            label: '@${_mentions[i].handle}',
            spokenName: '@${_mentions[i].handle}',
            position: _mentionPosition(i),
          ),
        if (_pollOn)
          PlacedStorySticker(
            key: StickerLayout.pollKey,
            kind: 'POLL',
            label: l10n.storyStickerPollName,
            spokenName: _question.text.trim().isEmpty
                ? l10n.storyStickerPollName
                : l10n.storyStickerPollNamed(_question.text.trim()),
            position: _pollPosition,
          ),
      ];

  Future<void> _addMention() async {
    if (!_editingAllowed) return;
    final l10n = L10n.of(context);
    if (_stickerCount >= StoryStickerRules.maxStickers) {
      showMessage(context, l10n.storyStickerLimit(StoryStickerRules.maxStickers), isError: true);
      return;
    }
    final person = await showUserPicker(context, title: l10n.storyStickerMention);
    if (person == null || !mounted || !_editingAllowed) return;
    if (_mentions.any((mention) => mention.userId == person.id)) {
      showMessage(context, l10n.storyStickerAlreadyMentioned);
      return;
    }
    setState(() => _mentions.add((userId: person.id, handle: person.handle ?? person.title)));
  }

  bool get _isPhoto => _bytes != null;
  bool get _isVideo => _video != null;
  bool get _hasMedia => _isPhoto || _isVideo;

  static const _storyVideoSeconds = 60;

  @override
  void dispose() {
    _services.session.removeListener(_retireScope);
    _scopeEpoch?.cancel();
    _upload?.cancel();
    _text.dispose();
    _question.dispose();
    for (final option in _options) {
      option.dispose();
    }
    super.dispose();
  }

  Future<void> _pickPhoto() async {
    if (!_editingAllowed) return;
    final generation = ++_pickGeneration;
    bool current() => _editingAllowed && generation == _pickGeneration;
    final l10n = L10n.of(context);
    final config = _services.config.config;
    ({Uint8List bytes, String contentType})? picked;
    try {
      final override = widget.pickPhoto;
      if (override != null) {
        picked = await override();
      } else {
        final file = await ImagePicker().pickImage(source: ImageSource.gallery, requestFullMetadata: false);
        if (file == null || !current()) return;
        picked = (bytes: await file.readAsBytes(), contentType: file.mimeType ?? 'image/jpeg');
      }
    } catch (_) {
      if (mounted && current()) showMessage(context, l10n.storyCreateCantOpenPhotos, isError: true);
      return;
    }
    if (picked == null || !mounted || !current()) return;
    final bytes = picked.bytes;
    final contentType = picked.contentType;
    // The story API's PHOTO kind accepts IMAGE, not a GIF asset.
    if (!config.allowedImageTypes.contains(contentType) || contentType == 'image/gif') {
      showMessage(context, l10n.storyCreateUnsupportedType, isError: true);
      return;
    }
    if (bytes.length > config.maxImageBytes) {
      showMessage(context, l10n.storyCreateImageTooLarge((config.maxImageBytes / (1024 * 1024)).round()),
          isError: true);
      return;
    }
    setState(() {
      _bytes = bytes;
      _video = null;
      _contentType = contentType;
      _assetId = null;
      _uploadVerified = false;
      _uploadError = null;
    });
    _startUpload();
  }

  Future<void> _pickVideo() async {
    if (!_editingAllowed) return;
    final generation = ++_pickGeneration;
    bool current() => _editingAllowed && generation == _pickGeneration;
    final l10n = L10n.of(context);
    final config = NexoraScope.of(context).config.config;
    final PickedVideo? video;
    try {
      video = await pickVideo(config, maxSeconds: _storyVideoSeconds);
    } on VideoPickRefused catch (refused) {
      if (mounted && current()) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted && current()) showMessage(context, l10n.storyCreateCantOpenVideos, isError: true);
      return;
    }
    if (video == null || !mounted || !current()) return;
    setState(() {
      _video = video;
      _bytes = null;
      _contentType = video!.contentType;
      _assetId = null;
      _uploadVerified = false;
      _uploadError = null;
    });
    _startUpload();
  }

  void _startUpload() {
    if (!_editingAllowed) return;
    final bytes = _bytes;
    final video = _video;
    final contentType = _contentType;
    if ((bytes == null && video == null) || contentType == null) return;
    final generation = ++_uploadGeneration;
    bool current() => _ownsScope && generation == _uploadGeneration;
    final l10n = L10n.of(context);
    _upload?.cancel();
    setState(() {
      _assetId = null;
      _uploadVerified = false;
      _phase = UploadPhase.requestingTicket;
      _fraction = 0;
      _uploadError = null;
    });
    final media = _services.media;
    final uploads = video != null
        ? media.uploadFile(file: video.file, contentType: contentType)
        : media.upload(bytes: bytes!, contentType: contentType);
    _upload = uploads.listen((progress) {
      if (!current()) return;
      setState(() {
        _phase = progress.phase;
        _fraction = progress.fraction;
        _assetId = progress.assetId ?? _assetId;
        _uploadError = progress.error;
        final asset = progress.asset;
        _uploadVerified = (progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready) &&
            asset != null && asset.id == _assetId && asset.kind == (video != null ? 'VIDEO' : 'IMAGE') &&
            const ['UPLOADED','PROCESSING','READY'].contains(asset.status);
        if ((progress.phase == UploadPhase.processing || progress.phase == UploadPhase.ready) &&
            !_uploadVerified) {
          _uploadError = l10n.storyCreateUnsupportedType;
        }
      });
    }, onError: (Object _) {
      if (!current()) return;
      setState(() {
        _phase = UploadPhase.failed;
        _uploadVerified = false;
        _uploadError = l10n.stateErrorGeneric;
      });
    });
  }

  bool get _canPost {
    if (!_editingAllowed || !_services.session.isValidated || !_pollValid) return false;
    if (_hasMedia) {
      return _assetId != null && _uploadVerified && _uploadError == null &&
          (_phase == UploadPhase.processing || _phase == UploadPhase.ready);
    }
    return _text.text.trim().isNotEmpty;
  }

  Future<void> _post() async {
    if (!_canPost) return;
    final l10n = L10n.of(context);
    final kind = _isVideo ? 'VIDEO' : (_isPhoto ? 'PHOTO' : 'TEXT');
    final assetId = _hasMedia ? _assetId : null;
    final body = _hasMedia ? null : _text.text.trim();
    final background = _hasMedia ? null : _background;
    final audience = _audience;
    final stickers = _stickers;
    final hasPoll = _pollOn;
    setState(() => _submitting = true);
    try {
      await _services.stories.create(owner: _owner!, kind: kind, mediaAssetId: assetId,
          textBody: body, background: background, audience: audience, stickers: stickers);
      if (!mounted || !_ownsScope) return;
      _services.analytics.record('story_created', properties: {
        'hasStickers': stickers.isNotEmpty, 'hasPoll': hasPoll,
      });
      showMessage(context, l10n.storyCreatePosted);
      if (context.canPop()) {
        context.pop();
      } else {
        context.go('/stories');
      }
    } catch (error) {
      if (!mounted || !_ownsScope) return;
      final ambiguous = error is! ApiException || error.status == 0 || error.status >= 500 ||
          (error.status >= 200 && error.status < 300);
      setState(() { _submitting = false; _reviewOnly = ambiguous; });
      showMessage(context, ambiguous ? l10n.storyCreateUnconfirmed : describeError(error), isError: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final config = _services.config.config;
    if (!_ownsScope) {
      return Scaffold(appBar: AppBar(title: Text(l10n.storiesAdd)),
          body: EmptyStateView(title: l10n.storyUnavailableTitle, message: l10n.storyUnavailableBody,
              icon: Icons.auto_stories_outlined));
    }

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
          if (_reviewOnly)
            NoticeBanner(message: l10n.storyCreateUnconfirmed, actionLabel: l10n.storyCreateReview,
                onAction: () { if (_ownsScope) context.push('/stories'); }),
          AspectRatio(
            aspectRatio: 9 / 16,
            child: Container(
              decoration: BoxDecoration(
                color: _hasMedia ? colors.surfaceSunken : _backgroundFor(context, _background),
                borderRadius: BorderRadius.circular(Radii.lg),
                border: Border.all(color: colors.border),
              ),
              clipBehavior: Clip.antiAlias,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  _frameContent(context),
                  if (_stickerCount > 0)
                    StickerPositionLayer(
                      stickers: _placed(l10n),
                      enabled: _editingAllowed,
                      onMoved: (key, position) { if (_editingAllowed) setState(() => _positions[key] = position); },
                    ),
                ],
              ),
            ),
          ),
          if (_stickerCount > 0)
            Padding(
              padding: const EdgeInsetsDirectional.only(top: Space.x8),
              child: Text(
                l10n.storyStickerPositionHint,
                style: TextStyle(color: colors.textSubtle, fontSize: 12),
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
              onRetry: _uploadError != null && _editingAllowed ? _startUpload : null,
            ),
          if (_hasMedia)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                onPressed: !_editingAllowed ? null : () {
                  if (!_editingAllowed) return;
                  _uploadGeneration++;
                  _upload?.cancel();
                  setState(() {
                    _bytes = null;
                    _video = null;
                    _contentType = null;
                    _assetId = null;
                    _uploadVerified = false;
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
                  onPressed: _editingAllowed ? _pickPhoto : null,
                  icon: const Icon(Icons.image_outlined),
                  tooltip: l10n.storyCreateAddPhoto,
                ),
                if (config.videoUploadAvailable)
                  IconButton(
                    onPressed: _editingAllowed ? _pickVideo : null,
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
                            onTap: () { if (_editingAllowed) setState(() => _background = token); },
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
              if (!_editingAllowed) return;
              setState(() => _audience = value ?? _audience);
            },
            child: Column(
              children: [
                for (final option in [
                  ('PUBLIC', l10n.storyCreateAudiencePublic, l10n.storyCreateAudiencePublicBody(Brand.name)),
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
          _stickerSection(context),
          const SizedBox(height: Space.x16),
          Text(
            l10n.storyCreateExpiryNote((config.storyDurationSeconds / 3600).round()),
            style: TextStyle(color: colors.textSubtle, fontSize: 12, height: 1.4),
          ),
        ],
      ),
    );
  }

  /// What the frame shows under the stickers: the video summary, the photo, or the text field of a text story.
  Widget _frameContent(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    return _isVideo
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
                readOnly: !_editingAllowed,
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
          );
  }

  /// Mentions and one poll. Each starts at an automatic spot and can be dragged into place on the preview above
  /// ([StickerPositionLayer], clamped by [StickerLayout]); the server re-validates the set and resolves each
  /// mention's handle.
  Widget _stickerSection(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final atLimit = _stickerCount >= StoryStickerRules.maxStickers;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          l10n.storyStickersTitle,
          style: TextStyle(
            color: colors.textSubtle,
            fontSize: 11,
            fontWeight: FontWeight.w600,
            letterSpacing: 0.6,
          ),
        ),
        const SizedBox(height: Space.x8),
        if (_mentions.isNotEmpty)
          Wrap(
            spacing: Space.x8,
            runSpacing: Space.x4,
            children: [
              for (final mention in _mentions)
                InputChip(
                  label: Text('@${mention.handle}', textDirection: TextDirection.ltr),
                  onDeleted: !_editingAllowed
                      ? null
                      : () => setState(() {
                            _mentions.remove(mention);
                            _positions.remove(StickerLayout.mentionKey(mention.userId));
                          }),
                  deleteButtonTooltipMessage: l10n.storyStickerRemove('@${mention.handle}'),
                ),
            ],
          ),
        Wrap(
          spacing: Space.x8,
          children: [
            TextButton.icon(
              onPressed: !_editingAllowed || atLimit ? null : _addMention,
              icon: const Icon(Icons.alternate_email, size: 18),
              label: Text(l10n.storyStickerMention),
            ),
            if (!_pollOn)
              TextButton.icon(
                onPressed: !_editingAllowed || atLimit ? null : () => setState(() => _pollOn = true),
                icon: const Icon(Icons.poll_outlined, size: 18),
                label: Text(l10n.storyStickerAddPoll),
              ),
          ],
        ),
        if (atLimit)
          Text(
            l10n.storyStickerLimit(StoryStickerRules.maxStickers),
            style: TextStyle(color: colors.textSubtle, fontSize: 12),
          ),
        if (_pollOn) ...[
          const SizedBox(height: Space.x8),
          TextField(
            controller: _question,
            maxLength: StoryStickerRules.pollQuestionMax,
            enabled: _editingAllowed,
            decoration: InputDecoration(labelText: l10n.storyStickerPollQuestion),
            onChanged: (_) => setState(() {}),
          ),
          for (var i = 0; i < _options.length; i++)
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _options[i],
                    maxLength: StoryStickerRules.pollOptionMax,
                    enabled: _editingAllowed,
                    decoration: InputDecoration(labelText: l10n.storyStickerPollOption(i + 1)),
                    onChanged: (_) => setState(() {}),
                  ),
                ),
                if (_options.length > StoryStickerRules.pollOptionsMin)
                  IconButton(
                    onPressed: !_editingAllowed
                        ? null
                        : () {
                            if (!_editingAllowed) return;
                            final controller = _options[i];
                            setState(() => _options.removeAt(i));
                            WidgetsBinding.instance.addPostFrameCallback((_) => controller.dispose());
                          },
                    icon: const Icon(Icons.close),
                    tooltip: l10n.storyStickerRemove(l10n.storyStickerPollOption(i + 1)),
                  ),
              ],
            ),
          Wrap(
            spacing: Space.x8,
            children: [
              if (_options.length < StoryStickerRules.pollOptionsMax)
                TextButton(
                  onPressed: !_editingAllowed ? null : () => setState(() => _options.add(TextEditingController())),
                  child: Text(l10n.storyStickerAddOption),
                ),
              TextButton(
                onPressed: !_editingAllowed
                    ? null
                    : () => setState(() {
                          _pollOn = false;
                          _positions.remove(StickerLayout.pollKey);
                        }),
                child: Text(l10n.storyStickerRemovePoll),
              ),
            ],
          ),
          if (!_pollValid)
            Text(
              l10n.storyStickerPollIncomplete,
              style: TextStyle(color: colors.textMuted, fontSize: 12),
            ),
        ],
      ],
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
