import 'dart:async';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../l10n/generated/app_localizations.dart';
import '../models/app_config.dart';
import '../models/comment.dart';
import '../services/comment_gif_upload.dart';
import '../services/services.dart';
import '../services/session_controller.dart';
import '../theme/tokens.dart';
import 'comment_gif_view.dart';
import 'gif_picker_sheet.dart';
import 'states.dart';

/// Current post/reel reply-scoped GIF attachment picker. It never queues a
/// comment, and returns an attachment only from the owner's exact READY
/// sanitized media projection. Processing is an explicit read-only status.
class CommentGifComposer extends StatefulWidget {
  const CommentGifComposer({
    super.key,
    required this.scopeCurrent,
    required this.selected,
    required this.onSelected,
    required this.onPending,
    required this.sending,
    this.filePicker,
  });

  final bool Function() scopeCurrent;
  final CommentGif? selected;
  final ValueChanged<CommentGif?> onSelected;
  final ValueChanged<bool> onPending;
  final bool sending;
  final Future<XFile?> Function()? filePicker;

  @override
  State<CommentGifComposer> createState() => _CommentGifComposerState();
}

class _CommentGifComposerState extends State<CommentGifComposer> {
  late final Services _services;
  late final CommentGifUpload _upload;
  late final String? _owner;
  late final int _session;
  late int _epoch;
  StreamSubscription<void>? _credentials;
  AppConfig? _config;
  int _generation = 0;
  bool _busy = false;
  bool _selectionBlocked = false;
  String? _processingId;
  ValueNotifier<bool>? _pickerRetired;

  bool get _ownerCurrent =>
      mounted &&
      _owner != null &&
      widget.scopeCurrent() &&
      _services.api.hasSession &&
      _services.session.status == AuthStatus.signedIn &&
      _services.session.profileCacheOwner == _owner &&
      _services.api.sessionGeneration == _session;
  bool get _current =>
      _ownerCurrent &&
      _services.session.isValidated &&
      _services.api.credentialEpoch == _epoch;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _upload = CommentGifUpload(
      _services.api,
      _services.comments,
      _services.media,
    );
    _owner = _services.session.profileCacheOwner;
    _session = _services.api.sessionGeneration;
    _epoch = _services.api.credentialEpoch;
    _services.session.addListener(_scopeChanged);
    _credentials = _services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_current) _loadCapability();
    });
  }

  bool _allowedFile(AppConfig config) =>
      config.allowedImageTypes.contains('image/gif') &&
      config.maxImageBytes > 0;

  bool get _canPick =>
      _config != null &&
      (_config!.gifSearchAvailable || _allowedFile(_config!));

  Future<void> _loadCapability() async {
    if (!_current) return;
    final generation = _generation;
    final config = await _services.comments.currentGifConfig();
    if (!_current || generation != _generation) return;
    setState(() => _config = config);
  }

  void _scopeChanged() {
    if (!mounted) return;
    if (_current) {
      if (_config == null && !_busy) unawaited(_loadCapability());
      return;
    }
    _generation++;
    _pickerRetired?.value = true;
    final sameOwner = _ownerCurrent;
    setState(() {
      _config = null;
      _selectionBlocked = widget.selected != null;
      _processingId = null;
      _busy = false;
      if (sameOwner) _epoch = _services.api.credentialEpoch;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      widget.onSelected(null);
      widget.onPending(false);
      if (_current) _loadCapability();
    });
  }

  @override
  void didUpdateWidget(covariant CommentGifComposer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.selected == null) _selectionBlocked = false;
  }

  @override
  void dispose() {
    _generation++;
    _pickerRetired?.value = true;
    _credentials?.cancel();
    _services.session.removeListener(_scopeChanged);
    super.dispose();
  }

  void _cancel() {
    if (!_current || widget.sending) return;
    _generation++;
    _pickerRetired?.value = true;
    setState(() {
      _busy = false;
      _processingId = null;
    });
    widget.onSelected(null);
    widget.onPending(false);
  }

  Future<void> _choose() async {
    if (!_current ||
        widget.sending ||
        _busy ||
        _processingId != null ||
        widget.selected != null ||
        !_canPick) {
      return;
    }
    final generation = ++_generation;
    bool selected() => _current && generation == _generation;
    final l10n = L10n.of(context);
    setState(() => _busy = true);
    widget.onPending(true);
    try {
      final config = await _services.comments.currentGifConfig();
      if (!mounted || !selected()) return;
      setState(() => _config = config);
      if (config == null ||
          (!config.gifSearchAvailable && !_allowedFile(config))) {
        showMessage(context, l10n.commentGifWriteUnavailable, isError: true);
        return;
      }
      GifPick? pick;
      if (config.gifSearchAvailable) {
        final signal = ValueNotifier(false);
        _pickerRetired = signal;
        try {
          pick = await showGifPicker(
            context,
            provider: config.gifProvider,
            scopeCurrent: selected,
            retired: signal,
            allowFile: _allowedFile(config),
          );
        } finally {
          if (identical(_pickerRetired, signal)) _pickerRetired = null;
          signal.dispose();
        }
        if (!mounted || !selected() || pick == null) return;
      }
      CommentGifStage? stage;
      if (pick is GifPickResult) {
        stage = await _upload.import(pick.gif.id, selected: selected);
      } else {
        if (!_allowedFile(config) || !selected()) return;
        final file =
            await (widget.filePicker?.call() ??
                ImagePicker().pickImage(
                  source: ImageSource.gallery,
                  requestFullMetadata: false,
                ));
        if (file == null || !selected()) return;
        if (await file.length() > config.maxImageBytes || !selected()) {
          if (mounted && selected()) {
            showMessage(
              context,
              l10n.composerImageTooLarge(
                (config.maxImageBytes / (1024 * 1024)).round(),
              ),
              isError: true,
            );
          }
          return;
        }
        final bytes = await file.readAsBytes();
        if (!mounted || !selected()) return;
        if (!CommentGifUpload.isGif(bytes)) {
          showMessage(context, l10n.composerNotAGif, isError: true);
          return;
        }
        stage = await _upload.upload(bytes, selected: selected);
      }
      if (!mounted || !selected()) return;
      _adopt(stage);
    } catch (_) {
      if (mounted && selected()) {
        showMessage(context, l10n.commentGifWriteUnavailable, isError: true);
      }
    } finally {
      if (selected()) {
        setState(() => _busy = false);
        widget.onPending(_processingId != null);
      }
    }
  }

  void _adopt(CommentGifStage? stage) {
    if (stage?.gif != null) {
      setState(() => _processingId = null);
      widget.onSelected(stage!.gif);
      return;
    }
    if (stage?.processing == true) {
      setState(() => _processingId = stage!.id);
      return;
    }
    setState(() => _processingId = null);
    showMessage(
      context,
      L10n.of(context).commentGifWriteUnavailable,
      isError: true,
    );
  }

  Future<void> _check() async {
    final id = _processingId;
    if (!_current || widget.sending || _busy || id == null) return;
    final generation = ++_generation;
    bool selected() =>
        _current && generation == _generation && _processingId == id;
    setState(() => _busy = true);
    try {
      final stage = await _upload.readStage(id, selected: selected);
      if (!mounted || !selected()) return;
      if (stage == null) {
        // Unknown current read is not failure or READY. Preserve the
        // pending ID for another explicitly requested read, not an import.
        showMessage(
          context,
          L10n.of(context).commentGifWriteUnavailable,
          isError: true,
        );
        return;
      }
      _adopt(stage);
    } finally {
      if (_current && generation == _generation) {
        setState(() => _busy = false);
        widget.onPending(_processingId != null);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_current || _selectionBlocked) return const SizedBox.shrink();
    final l10n = L10n.of(context);
    final gif = widget.selected;
    if (gif != null) {
      return Row(
        children: [
          SizedBox(
            width: 88,
            child: CommentGifView(key: ObjectKey(gif), gif: gif),
          ),
          const SizedBox(width: Space.x8),
          Expanded(child: Text(l10n.commentGifAttachment)),
          IconButton(
            key: const Key('comment-gif-remove'),
            onPressed: widget.sending ? null : _cancel,
            tooltip: l10n.actionRemove,
            icon: const Icon(Icons.close),
          ),
        ],
      );
    }
    if (_busy || _processingId != null) {
      return Row(
        children: [
          if (_busy)
            const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          else
            const Icon(Icons.hourglass_top_outlined, size: 18),
          const SizedBox(width: Space.x8),
          Expanded(
            child: Text(
              _processingId != null
                  ? l10n.mediaStillProcessing
                  : l10n.commentGifPreparing,
            ),
          ),
          if (_processingId != null && !_busy)
            TextButton(
              key: const Key('comment-gif-check'),
              onPressed: widget.sending ? null : _check,
              child: Text(l10n.commentGifCheckStatus),
            ),
          IconButton(
            key: const Key('comment-gif-cancel'),
            onPressed: widget.sending ? null : _cancel,
            tooltip: l10n.actionCancel,
            icon: const Icon(Icons.close),
          ),
        ],
      );
    }
    if (!_canPick) return const SizedBox.shrink();
    return Align(
      alignment: AlignmentDirectional.centerStart,
      child: TextButton.icon(
        key: const Key('comment-gif-add'),
        onPressed: widget.sending ? null : _choose,
        icon: const Icon(Icons.gif_box_outlined, size: 20),
        label: Text(l10n.gifPickerTitle),
      ),
    );
  }
}
