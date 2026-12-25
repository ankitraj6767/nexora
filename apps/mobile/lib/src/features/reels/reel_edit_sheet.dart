import 'dart:async';

import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/short_video.dart';
import '../../services/services.dart';
import '../../theme/tokens.dart';
import '../../widgets/states.dart';

/// What the owner did from the reel sheet.
sealed class ReelEditOutcome {
  const ReelEditOutcome();
}

class ReelEdited extends ReelEditOutcome {
  const ReelEdited(this.video);
  final ShortVideo video;
}

class ReelDeleted extends ReelEditOutcome {
  const ReelDeleted();
}

/// The owner's sheet for one reel: edit the caption and the video's description, or delete it.
///
/// A reel's caption is its companion post's body, so the edit is `PATCH /posts/{postId}` — the same 24-hour
/// window, the same "edited" marker, hashtags re-extracted server-side, and a caption that can be changed but not
/// removed (the server refuses an empty body). Alt text is on the media asset. After saving, the reel is re-read
/// so what is shown is what the server stored. Delete is confirmed and not optimistic.
Future<ReelEditOutcome?> showReelEditSheet(
  BuildContext context,
  ShortVideo video,
) {
  return showModalBottomSheet<ReelEditOutcome>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (context) => _ReelEditSheet(video: video),
  );
}

class _ReelEditSheet extends StatefulWidget {
  const _ReelEditSheet({required this.video});

  final ShortVideo video;

  @override
  State<_ReelEditSheet> createState() => _ReelEditSheetState();
}

class _ReelEditSheetState extends State<_ReelEditSheet> {
  static const _captionMax = 2000;

  late final _caption = TextEditingController(text: widget.video.caption ?? '');
  late final _alt = TextEditingController(
    text: widget.video.media?.altText ?? '',
  );
  bool _busy = false;
  String? _error;
  late final Services _services;
  late final String? _owner;
  late final int _session;
  StreamSubscription<void>? _credentials;
  bool _retired = false;
  bool get _current =>
      mounted &&
      !_retired &&
      _owner != null &&
      _owner == _services.session.profileCacheOwner &&
      _session == _services.api.sessionGeneration;

  void _scopeChanged() {
    if (_retired || _current) return;
    _retired = true;
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
  }

  @override
  void dispose() {
    _retired = true;
    _services.session.removeListener(_scopeChanged);
    _credentials?.cancel();
    _caption.dispose();
    _alt.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!mounted || !_current || _owner != widget.video.authorId || _busy) {
      return;
    }
    final l10n = L10n.of(context);
    final caption = _caption.text.trim();
    final alt = _alt.text.trim();
    final captionChanged = caption != (widget.video.caption ?? '').trim();
    final media = widget.video.media;
    final altChanged = media != null && alt != (media.altText ?? '').trim();
    if (!captionChanged && !altChanged) {
      Navigator.of(context).pop();
      return;
    }
    if (captionChanged && caption.isEmpty) {
      setState(() => _error = l10n.reelEditCaptionRequired);
      return;
    }
    final services = NexoraScope.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      if (captionChanged) {
        await services.posts.edit(widget.video.postId, body: caption);
      }
      if (!mounted || !_current) return;
      if (altChanged) await services.media.setAltText(media.id, alt);
      if (!mounted || !_current) return;
      final fresh = await services.stories.reelById(widget.video.id);
      if (!mounted || !_current) return;
      if (fresh.id != widget.video.id ||
          fresh.postId != widget.video.postId ||
          fresh.authorId != _owner ||
          (captionChanged && fresh.caption?.trim() != caption) ||
          (altChanged &&
              (fresh.media?.id != media.id ||
                  (fresh.media?.altText ?? "").trim() != alt))) {
        throw StateError("Unconfirmed reel");
      }
      Navigator.of(context).pop(ReelEdited(fresh));
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() {
        _busy = false;
        _error = describeError(error);
      });
    }
  }

  Future<void> _delete() async {
    if (!mounted || !_current || _owner != widget.video.authorId || _busy) {
      return;
    }
    final l10n = L10n.of(context);
    final ok = await confirmDestructive(
      context,
      title: l10n.reelEditDeleteTitle,
      message: l10n.reelEditDeleteBody,
      confirmLabel: l10n.reelEditDelete,
      cancelLabel: l10n.actionCancel,
    );
    if (!ok || !mounted || !_current || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _services.stories.deleteReel(widget.video.id);
      if (!mounted || !_current) return;
      Navigator.of(context).pop(const ReelDeleted());
    } catch (error) {
      if (!mounted || !_current) return;
      setState(() {
        _busy = false;
        _error = describeError(error);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!mounted || !_current || _owner != widget.video.authorId) {
      return const SizedBox.shrink();
    }
    final l10n = L10n.of(context);
    return Padding(
      padding: EdgeInsets.only(
        left: Space.x16,
        right: Space.x16,
        bottom: MediaQuery.viewInsetsOf(context).bottom + Space.x16,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              l10n.reelEditTitle,
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: Space.x8),
            Text(l10n.reelEditLead),
            const SizedBox(height: Space.x16),
            if (_error != null) ...[
              Semantics(
                liveRegion: true,
                child: NoticeBanner(
                  message: _error!,
                  icon: Icons.error_outline,
                  tone: NoticeTone.danger,
                ),
              ),
              const SizedBox(height: Space.x12),
            ],
            TextField(
              key: const Key('reel-edit-caption'),
              controller: _caption,
              maxLength: _captionMax,
              minLines: 2,
              maxLines: 6,
              enabled: !_busy,
              decoration: InputDecoration(labelText: l10n.reelEditCaption),
            ),
            if (widget.video.media != null)
              TextField(
                key: const Key('reel-edit-alt'),
                controller: _alt,
                maxLength: 1000,
                enabled: !_busy,
                decoration: InputDecoration(labelText: l10n.reelEditAltText),
              ),
            const SizedBox(height: Space.x12),
            FilledButton(
              onPressed: _busy ? null : _save,
              child: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : Text(l10n.reelEditSave),
            ),
            const SizedBox(height: Space.x8),
            TextButton.icon(
              key: const Key('reel-edit-delete'),
              onPressed: _busy ? null : _delete,
              icon: const Icon(Icons.delete_outline),
              label: Text(l10n.reelEditDelete),
            ),
          ],
        ),
      ),
    );
  }
}
