import 'dart:async';
import 'dart:math';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../../l10n/generated/app_localizations.dart';
import '../../models/message.dart';
import '../../services/message_document_service.dart';
import '../../services/services.dart';
import '../../util/l10n_format.dart';

typedef MessageDocumentPicker = Future<DocumentSelection?> Function();

/// Only the explicitly chosen file's single-subscription stream is held.
/// The plugin may use its platform temporary cache; app state never saves
/// a file path, stream, asset link or selection to durable storage.
Future<DocumentSelection?> pickMessageDocument() async {
  final result = await FilePicker.pickFiles(
    type: FileType.custom,
    allowedExtensions: const ['pdf', 'txt', 'csv'],
    allowMultiple: false,
    withData: false,
    withReadStream: true,
  );
  if (result == null) return null;
  if (result.files.length != 1 || result.files.single.readStream == null) {
    throw const FormatException('Document selection unavailable');
  }
  final file = result.files.single;
  return DocumentSelection(
    name: file.name,
    byteSize: file.size,
    bytes: file.readStream!,
  );
}

enum _Phase {
  idle,
  selected,
  uploadReview,
  ready,
  sendReview,
  confirmed,
  refused,
  retired,
}

/// Single active document operation, mounted only in its originating thread.
/// Unlike the generic outbox, no operation survives route/session retirement.
class DocumentSendPanel extends StatefulWidget {
  const DocumentSendPanel({
    super.key,
    required this.services,
    required this.owner,
    required this.conversation,
    required this.current,
    required this.onSent,
    required this.onClose,
    this.pick = pickMessageDocument,
  });
  final Services services;
  final String owner, conversation;
  final bool Function() current;
  final ValueChanged<Message> onSent;
  final VoidCallback onClose;
  final MessageDocumentPicker pick;

  @override
  State<DocumentSendPanel> createState() => _DocumentSendPanelState();
}

class _DocumentSendPanelState extends State<DocumentSendPanel> {
  late final MessageDocumentService _protocol = MessageDocumentService(
    api: widget.services.api,
    owner: widget.owner,
    conversation: widget.conversation,
    current: _current,
  );
  final _retired = Completer<void>();
  late final StreamSubscription<void> _epoch;
  _Phase _phase = _Phase.idle;
  DocumentSelection? _selected;
  DocumentAttempt? _attempt;
  bool _busy = false;
  bool _unavailable = false;
  bool _ticketAttempted = false;
  bool _sendAttempted = false;
  bool _current() => mounted && !_retired.isCompleted && widget.current();

  @override
  void initState() {
    super.initState();
    widget.services.session.addListener(_scopeChanged);
    _epoch = widget.services.api.credentialEpochChanges.listen(
      (_) => _scopeChanged(),
    );
  }

  @override
  void didUpdateWidget(covariant DocumentSendPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!widget.current()) _retire();
  }

  void _scopeChanged() {
    if (!_current()) _retire();
  }

  void _retire() {
    if (!_retired.isCompleted) _retired.complete();
    _selected = null;
    _attempt = null;
    _phase = _Phase.retired;
    _busy = false;
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    widget.services.session.removeListener(_scopeChanged);
    _epoch.cancel();
    if (!_retired.isCompleted) _retired.complete();
    _selected = null;
    _attempt = null;
    super.dispose();
  }

  static String _key() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  bool _start() {
    if (_busy || !_current()) return false;
    setState(() {
      _busy = true;
      _unavailable = false;
    });
    return true;
  }

  void _finish() {
    if (!_current()) {
      _retire();
    } else {
      setState(() => _busy = false);
    }
  }

  Future<void> _choose() async {
    if (_ticketAttempted || !_start()) return;
    try {
      final limits = await _protocol.limits();
      if (!_current()) return;
      final file = await widget.pick();
      if (!_current() || file == null) return;
      if (!file.allowed(limits)) {
        _selected = null;
        _phase = _Phase.idle;
        _unavailable = true;
        return;
      }
      _selected = file;
      _phase = _Phase.selected;
    } catch (_) {
      if (_current()) _unavailable = true;
    } finally {
      _finish();
    }
  }

  Future<void> _prepare() async {
    final file = _selected;
    if (file == null || _ticketAttempted || !_start()) return;
    try {
      final limits = await _protocol.limits();
      if (!_current() || !file.allowed(limits)) {
        _unavailable = true;
        return;
      }
      // Latch before dispatch: even a missing ticket reply may have created
      // an asset. This operation may never obtain a second ticket or reupload.
      _ticketAttempted = true;
      _phase = _Phase.uploadReview;
      final ticket = await _protocol.ticket(file);
      if (!_current()) return;
      final attempt = _attempt = DocumentAttempt(
        key: _key(),
        assetId: ticket.assetId,
        mime: file.mime!,
        byteSize: file.byteSize,
      );
      await _protocol.upload(ticket, file, _retired.future);
      if (!_current()) return;
      _selected = null;
      _applyStatus(await _protocol.complete(attempt));
    } catch (_) {
      if (_current()) {
        if (_ticketAttempted) _phase = _Phase.uploadReview;
        _unavailable = true;
      }
    } finally {
      if (_ticketAttempted) _selected = null;
      _finish();
    }
  }

  void _applyStatus(String status) {
    if (!_current()) return;
    _phase = switch (status) {
      'READY' => _Phase.ready,
      'FAILED' || 'REJECTED' => _Phase.refused,
      _ => _Phase.uploadReview,
    };
  }

  Future<void> _checkUpload({required bool complete}) async {
    final attempt = _attempt;
    if (attempt == null || _sendAttempted || !_start()) return;
    try {
      final status = await _protocol.status(attempt);
      if (!_current()) return;
      _applyStatus(
        complete && status == 'PENDING'
            ? await _protocol.complete(attempt)
            : status,
      );
    } catch (_) {
      if (_current()) {
        _phase = _Phase.uploadReview;
        _unavailable = true;
      }
    } finally {
      _finish();
    }
  }

  Future<void> _send() async {
    final attempt = _attempt;
    if (attempt == null ||
        _phase != _Phase.ready ||
        _sendAttempted ||
        !_start()) {
      return;
    }
    // Latch immediately before the one POST, not during a read-only
    // preflight. No second send can be dispatched after this point.
    try {
      final message = await _protocol.send(
        attempt,
        onDispatch: () {
          _sendAttempted = true;
          _phase = _Phase.sendReview;
        },
      );
      if (!_current()) return;
      widget.onSent(message);
      _phase = _Phase.confirmed;
    } catch (_) {
      if (_current()) _unavailable = true;
    } finally {
      _finish();
    }
  }

  Future<void> _review() async {
    final attempt = _attempt;
    if (attempt == null || !_sendAttempted || !_start()) return;
    try {
      final message = await _protocol.review(attempt);
      if (!_current()) return;
      if (message == null) {
        _unavailable = true;
        return;
      }
      widget.onSent(message);
      _phase = _Phase.confirmed;
    } catch (_) {
      if (_current()) _unavailable = true;
    } finally {
      _finish();
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    if (_phase == _Phase.retired) return const SizedBox.shrink();
    final file = _selected;
    final attempt = _attempt;
    return ConstrainedBox(
      constraints: BoxConstraints(
        maxHeight: min(260, MediaQuery.sizeOf(context).height * .38),
      ),
      child: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                l.messagesDocumentSendTitle,
                style: Theme.of(context).textTheme.titleSmall,
              ),
              Text(l.messagesDocumentSeparate),
              if (file != null) ...[
                Text(file.name, maxLines: 2, overflow: TextOverflow.ellipsis),
                Text(l.messagesDocumentBytes(countOf(context, file.byteSize))),
              ] else if (attempt != null)
                Text(
                  l.messagesDocumentBytes(countOf(context, attempt.byteSize)),
                ),
              if (_busy) const LinearProgressIndicator(),
              if (_unavailable) Text(l.messagesDocumentOperationUnknown),
              if (_phase == _Phase.uploadReview)
                Text(
                  attempt == null
                      ? l.messagesDocumentTicketUnknown
                      : l.messagesDocumentUploadReview,
                ),
              if (_phase == _Phase.ready) Text(l.messagesDocumentReadyToSend),
              if (_phase == _Phase.sendReview)
                Text(l.messagesDocumentSendReview),
              if (_phase == _Phase.confirmed) Text(l.messagesDocumentConfirmed),
              if (_phase == _Phase.refused) Text(l.messagesDocumentRejected),
              Text(
                l.messagesDocumentSessionOnly,
                style: Theme.of(context).textTheme.bodySmall,
              ),
              Wrap(
                spacing: 8,
                runSpacing: 4,
                children: [
                  if (!_ticketAttempted)
                    TextButton(
                      onPressed: _busy ? null : _choose,
                      child: Text(l.messagesDocumentChoose),
                    ),
                  if (_phase == _Phase.selected)
                    FilledButton(
                      onPressed: _busy ? null : _prepare,
                      child: Text(l.messagesDocumentPrepare),
                    ),
                  if (_phase == _Phase.uploadReview && attempt != null)
                    TextButton(
                      onPressed: _busy
                          ? null
                          : () => _checkUpload(complete: false),
                      child: Text(l.messagesDocumentCheck),
                    ),
                  if (_phase == _Phase.uploadReview && attempt != null)
                    TextButton(
                      onPressed: _busy
                          ? null
                          : () => _checkUpload(complete: true),
                      child: Text(l.messagesDocumentComplete),
                    ),
                  if (_phase == _Phase.ready)
                    FilledButton(
                      onPressed: _busy ? null : _send,
                      child: Text(l.messagesDocumentSend),
                    ),
                  if (_phase == _Phase.sendReview)
                    TextButton(
                      onPressed: _busy ? null : _review,
                      child: Text(l.messagesDocumentReview),
                    ),
                  if (!_ticketAttempted ||
                      _phase == _Phase.confirmed ||
                      _phase == _Phase.ready ||
                      _phase == _Phase.refused)
                    TextButton(
                      onPressed: _busy ? null : widget.onClose,
                      child: Text(l.actionClose),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
