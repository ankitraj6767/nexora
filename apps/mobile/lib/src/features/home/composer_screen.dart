import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/app_config.dart';
import '../../models/media.dart';
import '../../services/media_service.dart';
import '../../services/services.dart';
import '../../theme/theme.dart';
import '../../theme/tokens.dart';
import '../../util/format.dart';
import '../../util/video_pick.dart';
import '../../widgets/post_media.dart';
import '../../widgets/states.dart';

/// One image being attached: its bytes, its upload state, and the asset id once the server has one.
class _Attachment {
  _Attachment({required this.bytes, required this.contentType, required this.name}) : video = null;

  /// A video, streamed from disk rather than read into memory.
  _Attachment.video(PickedVideo this.video)
      : bytes = Uint8List(0),
        contentType = video.contentType,
        name = video.name;

  final Uint8List bytes;
  final PickedVideo? video;
  final String contentType;
  final String name;

  bool get isVideo => video != null;

  String? assetId;
  MediaAsset? asset;
  UploadPhase phase = UploadPhase.requestingTicket;
  double fraction = 0;
  String? error;
  String altText = '';
  StreamSubscription<UploadProgress>? subscription;

  bool get isUsable => assetId != null && phase != UploadPhase.failed;
  bool get isDone => phase == UploadPhase.ready || phase == UploadPhase.processing;
}

/// The post composer.
///
/// Three properties are load-bearing and were the gap this screen fills:
///
///  - **Uploads start immediately and go straight to object storage.** Waiting for Post to be tapped
///    means the user watches a progress bar after deciding to publish; uploading as they type means the
///    image is usually ready before they finish writing. Neither path proxies bytes through the API.
///  - **A draft is autosaved.** Brief §45 — nothing a user typed is lost. Closing the composer, being
///    killed by the OS, or losing connectivity all preserve the text.
///  - **Nothing is offered that cannot work.** Video is only offered when the server says it accepts
///    video; on a deployment without a transcoder the control is absent with a stated reason rather than
///    present and failing.
class ComposerScreen extends StatefulWidget {
  const ComposerScreen({
    super.key,
    this.quotePostId,
    this.communityId,
    this.communityName,
    this.authorPageId,
    this.authorPageName,
  });

  /// Set when composing a quote repost.
  final String? quotePostId;

  /// Set when posting into a community.
  final String? communityId;
  final String? communityName;

  /// Set when publishing as a page rather than as the account.
  ///
  /// Mutually exclusive with [communityId] — the server refuses the combination, because a page cannot
  /// hold a community membership. Only ever passed from a surface that has already seen the server say
  /// `canPublish` for this page, so opening the composer is not itself a permission guess.
  final String? authorPageId;
  final String? authorPageName;

  @override
  State<ComposerScreen> createState() => _ComposerScreenState();
}

class _ComposerScreenState extends State<ComposerScreen> {
  final _body = TextEditingController();
  final _attachments = <_Attachment>[];
  final _pollOptions = <TextEditingController>[];

  Audience _audience = Audience.public;
  ReplySettings _replySettings = ReplySettings.everyone;
  bool _submitting = false;
  bool _pollEnabled = false;
  Timer? _draftTimer;

  AppConfig get _config => NexoraScope.of(context).config.config;

  @override
  void initState() {
    super.initState();
    _body.addListener(_scheduleDraftSave);
    _restoreDraft();
  }

  @override
  void dispose() {
    _draftTimer?.cancel();
    for (final attachment in _attachments) {
      attachment.subscription?.cancel();
    }
    for (final option in _pollOptions) {
      option.dispose();
    }
    _body.dispose();
    super.dispose();
  }

  // ------------------------------------------------------------------- drafts

  /// Drafts hold text only, never attachments.
  ///
  /// Persisting image bytes would mean writing megabytes into the secure store on every keystroke's
  /// debounce, and an asset id from a previous session may already have been reaped. Restoring text and
  /// asking for the photo again is honest; restoring a broken attachment is not.
  Future<void> _restoreDraft() async {
    if (widget.quotePostId != null || widget.communityId != null) return;
    final draft = await NexoraScope.of(context).store.readDraft();
    if (!mounted || draft == null) return;
    final body = draft['body'] as String?;
    if (body == null || body.trim().isEmpty) return;
    setState(() {
      _body.text = body;
      _audience = Audience.fromWire(draft['audience'] as String?);
    });
    showMessage(context, L10n.of(context).composerDraftRestored);
  }

  void _scheduleDraftSave() {
    _draftTimer?.cancel();
    _draftTimer = Timer(const Duration(milliseconds: 600), () {
      if (!mounted) return;
      final text = _body.text;
      final store = NexoraScope.of(context).store;
      if (text.trim().isEmpty) {
        store.writeDraft(null);
      } else {
        store.writeDraft({'body': text, 'audience': _audience.wire});
      }
    });
    setState(() {});
  }

  // -------------------------------------------------------------- attachments

  Future<void> _pickImages() async {
    if (_attachments.any((a) => a.isVideo)) {
      showMessage(context, 'A video post carries one video and nothing else.', isError: true);
      return;
    }
    if (_attachments.length >= _config.mediaPerPostMax) {
      showMessage(context, 'You can attach up to ${_config.mediaPerPostMax} photos.', isError: true);
      return;
    }

    final picker = ImagePicker();
    final List<XFile> picked;
    try {
      picked = await picker.pickMultiImage(limit: _config.mediaPerPostMax - _attachments.length);
    } catch (error) {
      if (mounted) showMessage(context, 'Could not open your photos.', isError: true);
      return;
    }
    if (picked.isEmpty || !mounted) return;

    for (final file in picked) {
      final bytes = await file.readAsBytes();
      if (!mounted) return;

      final contentType = _contentTypeFor(file.name, file.mimeType);
      if (!_config.allowedImageTypes.contains(contentType)) {
        showMessage(context, 'That file type isn\u2019t supported.', isError: true);
        continue;
      }
      if (bytes.length > _config.maxImageBytes) {
        showMessage(
          context,
          'That image is larger than ${(_config.maxImageBytes / (1024 * 1024)).round()} MB.',
          isError: true,
        );
        continue;
      }

      final attachment = _Attachment(bytes: bytes, contentType: contentType, name: file.name);
      setState(() => _attachments.add(attachment));
      _startUpload(attachment);
    }
  }

  /// One video, on its own. A video post gives the reader a player rather than a gallery, so the server
  /// treats a single video as the post's kind — mixing it with photos is refused here before it starts.
  Future<void> _pickVideo() async {
    if (_attachments.isNotEmpty) {
      showMessage(context, 'A video has to be the only attachment. Remove the photos first.',
          isError: true);
      return;
    }
    final PickedVideo? video;
    try {
      video = await pickVideo(_config);
    } on VideoPickRefused catch (refused) {
      if (mounted) showMessage(context, refused.message, isError: true);
      return;
    } catch (_) {
      if (mounted) showMessage(context, 'Could not open your videos.', isError: true);
      return;
    }
    if (video == null || !mounted) return;
    final attachment = _Attachment.video(video);
    setState(() => _attachments.add(attachment));
    _startUpload(attachment);
  }

  void _startUpload(_Attachment attachment) {
    final services = NexoraScope.of(context);
    attachment.subscription?.cancel();
    attachment
      ..error = null
      ..phase = UploadPhase.requestingTicket
      ..fraction = 0;

    final video = attachment.video;
    final uploads = video != null
        ? services.media.uploadFile(file: video.file, contentType: video.contentType)
        : services.media.upload(bytes: attachment.bytes, contentType: attachment.contentType);
    attachment.subscription = uploads.listen((progress) {
      if (!mounted) return;
      setState(() {
        attachment.phase = progress.phase;
        attachment.fraction = progress.fraction;
        attachment.assetId = progress.assetId ?? attachment.assetId;
        attachment.asset = progress.asset ?? attachment.asset;
        attachment.error = progress.error;
      });
    });
  }

  void _removeAttachment(_Attachment attachment) {
    attachment.subscription?.cancel();
    final assetId = attachment.assetId;
    setState(() => _attachments.remove(attachment));
    if (assetId != null) {
      // Best effort. An orphaned asset is reaped server-side, so a failure here costs storage briefly
      // rather than leaving the user with something they thought they removed.
      NexoraScope.of(context).media.delete(assetId).ignore();
    }
  }

  Future<void> _editAltText(_Attachment attachment) async {
    final controller = TextEditingController(text: attachment.altText);
    final result = await showDialog<String>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(L10n.of(context).composerAltText),
        content: TextField(
          controller: controller,
          maxLines: 3,
          maxLength: _config.altTextMaxChars,
          autofocus: true,
          decoration: InputDecoration(hintText: L10n.of(context).composerAltTextHint),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(L10n.of(context).actionCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(context).pop(controller.text.trim()),
            child: Text(L10n.of(context).actionSave),
          ),
        ],
      ),
    );
    controller.dispose();
    if (result == null || !mounted) return;

    setState(() => attachment.altText = result);
    final assetId = attachment.assetId;
    if (assetId != null && result.isNotEmpty) {
      try {
        await NexoraScope.of(context).media.setAltText(assetId, result);
      } catch (error) {
        if (mounted) showMessage(context, describeError(error), isError: true);
      }
    }
  }

  // ---------------------------------------------------------------- publishing

  bool get _canSubmit {
    if (_submitting) return false;
    final hasText = _body.text.trim().isNotEmpty;
    final hasMedia = _attachments.any((a) => a.isUsable);
    final hasPoll = _pollEnabled && _pollOptions.where((o) => o.text.trim().isNotEmpty).length >= 2;
    if (!hasText && !hasMedia && !hasPoll) return false;
    // An upload still in flight blocks publishing rather than being silently dropped: the server drops
    // an unknown asset id without failing the post, so publishing early loses the photo quietly.
    if (_attachments.any((a) => !a.isDone && a.error == null)) return false;
    return true;
  }

  Future<void> _submit() async {
    if (!_canSubmit) return;
    setState(() => _submitting = true);

    final services = NexoraScope.of(context);
    final mediaIds = _attachments
        .where((a) => a.isUsable)
        .map((a) => a.assetId!)
        .toList(growable: false);

    Map<String, Object?>? poll;
    if (_pollEnabled) {
      final options = _pollOptions
          .map((option) => option.text.trim())
          .where((label) => label.isNotEmpty)
          .toList(growable: false);
      if (options.length >= 2) poll = {'options': options};
    }

    try {
      final created = await services.posts.create(
        body: _body.text.trim(),
        audience: _audience.wire,
        mediaAssetIds: mediaIds.isEmpty ? null : mediaIds,
        communityId: widget.communityId,
        authorPageId: widget.authorPageId,
        replySettings: _replySettings.wire,
        poll: poll,
      );
      await services.store.writeDraft(null);
      services.analytics.record('post_created', properties: {
        'postId': created.id,
        'hasMedia': mediaIds.isNotEmpty,
        // The page post's audience is PUBLIC whatever the picker last held, and recording the picker's
        // value would put a number in the analytics that never reached the server.
        'audience': widget.authorPageId == null ? _audience.wire : 'PUBLIC',
        'asPage': widget.authorPageId != null,
      });
      if (!mounted) return;
      Navigator.of(context).pop(created.id);
      showMessage(
        context,
        created.pendingApproval
            ? 'Sent for approval by the community\u2019s moderators.'
            : L10n.of(context).composerPosted,
      );
    } on ApiException catch (error) {
      // A transport failure means the request never reached the server, so nothing was created and the
      // post can be queued and retried safely. Anything the server *answered* is a refusal on the merits —
      // a body over the limit, a restricted account — and retrying that would fail identically for ever, so
      // it is reported instead.
      //
      // Media cannot be queued: the bytes would have to be persisted and the asset ids may be reaped
      // before the queue drains. So a post with attachments reports the error and keeps its draft.
      //
      // A page post is also not queued, and that is a deliberate third exclusion rather than an oversight.
      // Publish rights are checked when the request lands, and a queued page post could drain days later —
      // after the operator's role was removed, or after the page was unpublished. It would then be refused
      // by the server with nobody watching, and the queue's only honest option would be to discard text the
      // user believed was sent. Failing now, while they are looking at it, keeps the draft in their hands.
      if (error.isNetwork && mediaIds.isEmpty && poll == null && widget.authorPageId == null) {
        await _queueForLater();
        return;
      }
      if (!mounted) return;
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    } catch (error) {
      if (!mounted) return;
      setState(() => _submitting = false);
      showMessage(context, describeError(error), isError: true);
    }
  }

  /// Hands the post to the outbox, which retries it with a server-deduplicated idempotency key.
  Future<void> _queueForLater() async {
    final services = NexoraScope.of(context);
    try {
      await services.outbox.enqueue(
        body: _body.text.trim(),
        audience: _audience.wire,
        replySettings: _replySettings.wire,
        communityId: widget.communityId,
        communityName: widget.communityName,
      );
      // The draft is cleared because the text now lives in the queue, which is durable. Leaving both would
      // mean the next composer open restores a post that is already on its way.
      await services.store.writeDraft(null);
      if (!mounted) return;
      Navigator.of(context).pop();
      showMessage(context, L10n.of(context).composerQueuedOffline);
    } catch (_) {
      if (!mounted) return;
      setState(() => _submitting = false);
      // The queue itself failed to persist, which is the one case where the text really could be lost. Say
      // so plainly rather than claiming it was saved.
      showMessage(
        context,
        'We couldn\u2019t save this to send later. Keep this screen open and try again.',
        isError: true,
      );
    }
  }

  Future<bool> _confirmDiscard() async {
    if (_body.text.trim().isEmpty && _attachments.isEmpty) return true;
    // Resolved before the await, so the store is not read off a context that may be gone by the time the
    // sheet closes.
    final store = NexoraScope.of(context).store;
    // The draft is already saved, so this is genuinely a choice between keeping and discarding rather
    // than a warning about loss.
    final action = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.save_outlined),
              title: const Text('Keep as draft'),
              onTap: () => Navigator.of(context).pop('keep'),
            ),
            ListTile(
              leading: const Icon(Icons.delete_outline),
              title: const Text('Discard'),
              onTap: () => Navigator.of(context).pop('discard'),
            ),
          ],
        ),
      ),
    );
    if (action == null) return false;
    if (action == 'discard') {
      await store.writeDraft(null);
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;
    final remaining = _config.postBodyMaxChars - _body.text.characters.length;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        final discard = await _confirmDiscard();
        if (discard && context.mounted) Navigator.of(context).pop();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(widget.communityName != null
              ? 'Post to ${widget.communityName}'
              : widget.quotePostId != null
                  ? 'Quote post'
                  : l10n.actionPost),
          leading: IconButton(
            icon: const Icon(Icons.close),
            onPressed: () async {
              final discard = await _confirmDiscard();
              if (discard && context.mounted) Navigator.of(context).pop();
            },
          ),
          actions: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: Space.x8, vertical: Space.x8),
              child: FilledButton(
                onPressed: _canSubmit ? _submit : null,
                style: FilledButton.styleFrom(minimumSize: const Size(72, 36)),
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
            _audienceRow(context),
            const SizedBox(height: Space.x12),
            TextField(
              controller: _body,
              autofocus: true,
              minLines: 5,
              maxLines: null,
              maxLength: _config.postBodyMaxChars,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(
                hintText: l10n.composerHint,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                filled: false,
                counterText: '',
              ),
              style: const TextStyle(fontSize: 17, height: 1.45),
            ),
            if (_attachments.isNotEmpty) ...[
              const SizedBox(height: Space.x8),
              for (final attachment in _attachments)
                Padding(
                  padding: const EdgeInsets.only(bottom: Space.x8),
                  child: _AttachmentRow(
                    attachment: attachment,
                    onRemove: () => _removeAttachment(attachment),
                    onRetry: () => _startUpload(attachment),
                    onAltText: () => _editAltText(attachment),
                  ),
                ),
            ],
            if (_pollEnabled) ...[
              const SizedBox(height: Space.x8),
              _pollEditor(context),
            ],
            const SizedBox(height: Space.x16),
            Divider(color: colors.border),
            Row(
              children: [
                IconButton(
                  onPressed: _submitting ? null : _pickImages,
                  icon: const Icon(Icons.image_outlined),
                  tooltip: l10n.composerAddPhoto,
                ),
                if (_config.videoUploadAvailable)
                  IconButton(
                    onPressed: _submitting ? null : _pickVideo,
                    icon: const Icon(Icons.videocam_outlined),
                    tooltip: 'Add video',
                  ),
                IconButton(
                  onPressed: _submitting
                      ? null
                      : () => setState(() {
                            _pollEnabled = !_pollEnabled;
                            if (_pollEnabled && _pollOptions.isEmpty) {
                              _pollOptions.addAll([TextEditingController(), TextEditingController()]);
                            }
                          }),
                  icon: Icon(_pollEnabled ? Icons.poll : Icons.poll_outlined),
                  tooltip: 'Poll',
                  color: _pollEnabled ? colors.accent : null,
                ),
                const Spacer(),
                Text(
                  '$remaining',
                  style: TextStyle(
                    color: remaining < 0
                        ? colors.danger
                        : remaining < 100
                            ? colors.warning
                            : colors.textSubtle,
                    fontSize: 13,
                  ),
                ),
              ],
            ),
            if (!_config.videoUploadAvailable)
              Padding(
                padding: const EdgeInsets.only(top: Space.x8),
                child: Text(
                  // Stated rather than hidden. A missing button with no explanation reads as a bug; this
                  // is a server capability the user cannot change and should not be left guessing about.
                  'Video posting isn\u2019t available on this server yet.',
                  style: TextStyle(color: colors.textSubtle, fontSize: 12),
                ),
              ),
            const SizedBox(height: Space.x16),
            _replySettingsRow(context),
          ],
        ),
      ),
    );
  }

  Widget _audienceRow(BuildContext context) {
    final colors = context.colors;

    // A page post is public and cannot be anything else — the server refuses a narrower audience rather
    // than reconciling it, because every value below PUBLIC is defined by the *operator's* relationship
    // graph. So the picker is replaced by the rule rather than shown disabled: a greyed-out control would
    // imply the choice exists and is temporarily unavailable.
    if (widget.authorPageId != null) {
      return Row(
        children: [
          Icon(Icons.flag_outlined, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x6),
          Expanded(
            child: Text(
              'Posting as ${widget.authorPageName ?? 'your page'} · public',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
          ),
        ],
      );
    }

    // A community post's audience is the community. Offering a picker would imply a post could be
    // narrower or wider than its container, which the server does not model — there is deliberately no
    // `Audience.COMMUNITY`, because that would open a leak between a public post and a private group.
    if (widget.communityId != null) {
      return Row(
        children: [
          Icon(Icons.groups_outlined, size: 16, color: colors.textMuted),
          const SizedBox(width: Space.x6),
          Expanded(
            child: Text(
              'Visible to members of ${widget.communityName ?? 'this community'}',
              style: TextStyle(color: colors.textMuted, fontSize: 13),
            ),
          ),
        ],
      );
    }

    return Align(
      alignment: Alignment.centerLeft,
      child: OutlinedButton.icon(
        onPressed: _submitting
            ? null
            : () async {
                final chosen = await showModalBottomSheet<Audience>(
                  context: context,
                  builder: (context) => SafeArea(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        for (final value in Audience.values)
                          ListTile(
                            title: Text(value.label),
                            subtitle: Text(value.description),
                            trailing: _audience == value ? const Icon(Icons.check) : null,
                            onTap: () => Navigator.of(context).pop(value),
                          ),
                      ],
                    ),
                  ),
                );
                if (chosen != null && mounted) {
                  setState(() => _audience = chosen);
                  _scheduleDraftSave();
                }
              },
        icon: const Icon(Icons.public, size: 16),
        label: Text(audienceLabel(_audience.wire)),
        style: OutlinedButton.styleFrom(
          minimumSize: const Size(0, 34),
          padding: const EdgeInsets.symmetric(horizontal: Space.x12),
          textStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
        ),
      ),
    );
  }

  Widget _replySettingsRow(BuildContext context) {
    final colors = context.colors;
    return Row(
      children: [
        Icon(Icons.mode_comment_outlined, size: 16, color: colors.textMuted),
        const SizedBox(width: Space.x8),
        Expanded(
          child: Text('Who can reply', style: TextStyle(color: colors.textMuted, fontSize: 13)),
        ),
        DropdownButton<ReplySettings>(
          value: _replySettings,
          underline: const SizedBox.shrink(),
          isDense: true,
          style: TextStyle(fontSize: 13, color: colors.text),
          items: [
            for (final value in ReplySettings.values)
              DropdownMenuItem(value: value, child: Text(value.label)),
          ],
          onChanged: _submitting
              ? null
              : (value) => setState(() => _replySettings = value ?? ReplySettings.everyone),
        ),
      ],
    );
  }

  Widget _pollEditor(BuildContext context) {
    final colors = context.colors;
    return Container(
      padding: const EdgeInsets.all(Space.x12),
      decoration: BoxDecoration(
        border: Border.all(color: colors.border),
        borderRadius: BorderRadius.circular(Radii.lg),
      ),
      child: Column(
        children: [
          for (var index = 0; index < _pollOptions.length; index++)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.x8),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _pollOptions[index],
                      maxLength: 80,
                      decoration: InputDecoration(
                        labelText: 'Option ${index + 1}',
                        counterText: '',
                        isDense: true,
                      ),
                      onChanged: (_) => setState(() {}),
                    ),
                  ),
                  if (_pollOptions.length > 2)
                    IconButton(
                      onPressed: () => setState(() {
                        _pollOptions.removeAt(index).dispose();
                      }),
                      icon: const Icon(Icons.remove_circle_outline),
                      iconSize: 18,
                      tooltip: 'Remove option',
                    ),
                ],
              ),
            ),
          if (_pollOptions.length < _config.pollOptionsMax)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: () => setState(() => _pollOptions.add(TextEditingController())),
                icon: const Icon(Icons.add, size: 16),
                label: const Text('Add option'),
              ),
            ),
        ],
      ),
    );
  }

  static String _contentTypeFor(String name, String? mimeType) {
    if (mimeType != null && mimeType.isNotEmpty) return mimeType;
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.gif')) return 'image/gif';
    return 'image/jpeg';
  }
}

class _AttachmentRow extends StatelessWidget {
  const _AttachmentRow({
    required this.attachment,
    required this.onRemove,
    required this.onRetry,
    required this.onAltText,
  });

  final _Attachment attachment;
  final VoidCallback onRemove;
  final VoidCallback onRetry;
  final VoidCallback onAltText;

  @override
  Widget build(BuildContext context) {
    final l10n = L10n.of(context);
    final colors = context.colors;

    final label = switch (attachment.phase) {
      UploadPhase.requestingTicket => l10n.composerUploading,
      UploadPhase.uploading => l10n.composerUploading,
      UploadPhase.finalising => l10n.composerProcessing,
      UploadPhase.processing => l10n.composerProcessing,
      UploadPhase.ready => attachment.name,
      UploadPhase.failed => l10n.composerUploadFailed,
      UploadPhase.cancelled => 'Cancelled',
    };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(Radii.md),
              child: attachment.isVideo
                  ? Container(
                      width: 44,
                      height: 44,
                      color: colors.surfaceSunken,
                      child: Icon(Icons.movie_outlined, color: colors.textMuted, semanticLabel: 'Video'),
                    )
                  : Image.memory(
                      attachment.bytes,
                      width: 44,
                      height: 44,
                      fit: BoxFit.cover,
                      // The bytes are already in memory from the picker, so this is a local decode rather
                      // than a fetch — and it means the thumbnail is visible before the upload finishes.
                      gaplessPlayback: true,
                    ),
            ),
            const SizedBox(width: Space.x8),
            Expanded(
              child: UploadProgressRow(
                label: label,
                fraction: attachment.fraction,
                error: attachment.error,
                onRetry: attachment.error != null ? onRetry : null,
                onCancel: onRemove,
              ),
            ),
          ],
        ),
        if (attachment.isDone)
          Padding(
            padding: const EdgeInsets.only(left: 52, top: Space.x4),
            child: TextButton.icon(
              onPressed: onAltText,
              icon: Icon(
                attachment.altText.isEmpty ? Icons.add_comment_outlined : Icons.check,
                size: 14,
              ),
              label: Text(
                attachment.altText.isEmpty ? 'Add alt text' : 'Alt text added',
                style: const TextStyle(fontSize: 12),
              ),
              style: TextButton.styleFrom(
                visualDensity: VisualDensity.compact,
                minimumSize: const Size(0, 32),
                foregroundColor: attachment.altText.isEmpty ? colors.warning : colors.success,
              ),
            ),
          ),
      ],
    );
  }
}
