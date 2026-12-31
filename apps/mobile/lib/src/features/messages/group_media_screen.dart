import 'dart:async';

import 'package:flutter/material.dart';

import '../../config/environment.dart';
import '../../core/api_exception.dart';
import '../../l10n/generated/app_localizations.dart';
import '../../models/document_original.dart';
import '../../models/media.dart';
import '../../models/message.dart';
import '../../services/services.dart';
import '../../util/external_links.dart';
import '../../widgets/step_up.dart';
import '../media/media_viewer_screen.dart';
import 'message_document.dart';
import 'voice_note.dart';

/// Session-only attachment catalogue, with no automatic asset requests.
/// Each open re-reads the original source window and never uses its old URL.
class GroupMediaScreen extends StatefulWidget {
  const GroupMediaScreen({super.key, required this.conversationId});
  final String conversationId;
  @override
  State<GroupMediaScreen> createState() => _GroupMediaScreenState();
}

class _GroupMediaScreenState extends State<GroupMediaScreen> {
  late final Services _services;
  late final SensitiveActionScope _scope;
  StreamSubscription<void>? _epochs;
  final _rows = <(Message, String?)>[];
  final _seen = <String>{};
  String? _next;
  bool _busy = false, _failed = false, _restart = false, _started = false;
  bool _retired = false, _dialogOpen = false;

  bool get _current => mounted && !_retired && _scope.current;
  bool get _visible => _current && ModalRoute.isCurrentOf(context) != false;

  @override
  void initState() {
    super.initState();
    _services = NexoraScope.of(context);
    _scope = SensitiveActionScope(_services);
    _epochs = _services.api.credentialEpochChanges.listen((_) => _check());
    _services.session.addListener(_check);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_visible) unawaited(_load(first: true));
    });
  }

  @override
  void didUpdateWidget(covariant GroupMediaScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.conversationId != widget.conversationId) _retire();
  }

  void _check() {
    if (!_scope.current) _retire();
  }

  void _retire() {
    if (!mounted || _retired) return;
    _retired = true;
    setState(() {
      _rows.clear();
      _seen.clear();
      _next = null;
      _busy = false;
    });
  }

  @override
  void dispose() {
    _epochs?.cancel();
    _services.session.removeListener(_check);
    super.dispose();
  }

  Future<bool> _member() async {
    final details = await _services.messages.ownedDetails(
      widget.conversationId,
    );
    return _visible &&
        details.id == widget.conversationId &&
        details.isGroup &&
        !details.isRequest &&
        const {'ADMIN', 'MEMBER'}.contains(details.ownRole);
  }

  void _failure(Object error) {
    if (!_visible) return;
    final denied =
        error is ApiException && const {401, 403, 404}.contains(error.status);
    if (denied) {
      _retire();
      return;
    }
    setState(() {
      _failed = true;
      if (error is ApiException &&
          error.status == 400 &&
          error.code == 'INVALID_CURSOR') {
        _next = null;
        _restart = true;
      }
    });
  }

  Future<void> _load({required bool first}) async {
    if (!_visible || _busy || (!first && _next == null)) return;
    final cursor = first ? null : _next;
    setState(() {
      _busy = true;
      _failed = false;
    });
    try {
      if (!await _member()) {
        if (_visible) _retire();
        return;
      }
      final page = await _services.messages.mediaPage(
        widget.conversationId,
        cursor: cursor,
      );
      if (!_visible) return;
      final ids = first ? <String>{} : _rows.map((x) => x.$1.id).toSet();
      if (page.items.any((x) => !ids.add(x.id)) ||
          (!first &&
              page.nextCursor != null &&
              _seen.contains(page.nextCursor))) {
        throw const FormatException('Repeated shared media page');
      }
      setState(() {
        if (first) {
          _rows.clear();
          _seen.clear();
        }
        _rows.addAll(page.items.map((row) => (row, cursor)));
        _next = page.nextCursor;
        if (_next != null) _seen.add(_next!);
        _started = true;
        _restart = false;
      });
    } catch (e) {
      _failure(e);
    } finally {
      if (_current) setState(() => _busy = false);
    }
  }

  /// Browser handoff is a second explicit action. Revalidate its exact
  /// source window again after the confirmation dialog, never its old URL.
  Future<Message?> _reviewDocument(
    (Message, String?) selected,
    int index,
    bool Function() modalCurrent,
  ) async {
    bool current() =>
        _current && _dialogOpen && _rows.contains(selected) && modalCurrent();
    if (!current()) return null;
    try {
      final details = await _services.messages.ownedDetails(
        widget.conversationId,
      );
      if (!current()) return null;
      if (details.id != widget.conversationId ||
          !details.isGroup ||
          details.isRequest ||
          !const {'ADMIN', 'MEMBER'}.contains(details.ownRole)) {
        _retire();
        return null;
      }
      final page = await _services.messages.mediaPage(
        widget.conversationId,
        cursor: selected.$2,
      );
      if (!current()) return null;
      final matches = page.items.where((row) => row.id == selected.$1.id);
      if (matches.length != 1) return null;
      final row = matches.single;
      if (row.fromBlockedAccount ||
          row.pendingReview ||
          row.media.length <= index ||
          row.media[index].id != selected.$1.media[index].id ||
          row.media[index].kind != 'DOCUMENT' ||
          _usableUntil(row.media[index]) == null) {
        return null;
      }
      return row;
    } catch (error) {
      if (current() &&
          error is ApiException &&
          const {401, 403, 404}.contains(error.status)) {
        _retire();
      }
      return null;
    }
  }

  Future<void> _open((Message, String?) selected, int index) async {
    if (!_visible ||
        _busy ||
        !_rows.contains(selected) ||
        selected.$1.fromBlockedAccount) {
      return;
    }
    final original = selected.$1.media[index];
    setState(() => _busy = true);
    try {
      if (!await _member()) {
        if (_visible) _retire();
        return;
      }
      final page = await _services.messages.mediaPage(
        widget.conversationId,
        cursor: selected.$2,
      );
      if (!_visible || !_rows.contains(selected)) return;
      final matching = page.items.where((m) => m.id == selected.$1.id);
      if (matching.length != 1) {
        throw const FormatException('Shared item unavailable');
      }
      final row = matching.single;
      if (row.fromBlockedAccount ||
          row.pendingReview ||
          row.media.length <= index ||
          row.media[index].id != original.id ||
          row.media[index].kind != original.kind) {
        throw const FormatException('Shared item unavailable');
      }
      final asset = row.media[index];
      final expiry = _usableUntil(asset);
      if (expiry == null) {
        throw const FormatException('Shared item unavailable');
      }
      if (asset.kind == 'DOCUMENT' &&
          documentOpenUri(
                row,
                now: DateTime.now(),
                apiBaseUrl: Environment.apiBaseUrl,
              ) ==
              null) {
        throw const FormatException('Shared document unavailable');
      }
      if (!mounted || !_visible) return;
      setState(() => _dialogOpen = true);
      await showDialog<void>(
        context: context,
        builder: (context) => _ScopedMediaDialog(
          scope: _scope,
          expiry: expiry,
          current: () => _current && _rows.contains(selected),
          asset: asset,
          message: row,
          reviewDocument: (current) =>
              _reviewDocument(selected, index, current),
        ),
      );
    } catch (e) {
      _failure(e);
    } finally {
      if (_current) {
        setState(() {
          _busy = false;
          _dialogOpen = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l.groupMediaTitle)),
      body: !_current
          ? Center(child: Text(l.mediaUnavailable))
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (_busy && !_dialogOpen) const LinearProgressIndicator(),
                if (_failed) Text(l.groupMediaUnavailable),
                if (_started && _rows.isEmpty && !_failed && _next == null)
                  Text(l.groupMediaEmpty),
                if (_started && _rows.isEmpty && _next != null)
                  Text(l.groupMediaWindowEmpty),
                for (final row in _rows)
                  if (row.$1.fromBlockedAccount)
                    ListTile(
                      leading: const Icon(Icons.visibility_off_outlined),
                      title: Text(l.groupMediaBlocked),
                    )
                  else
                    for (final (index, asset) in row.$1.media.indexed)
                      ListTile(
                        key: ValueKey((row.$1.id, index)),
                        leading: Icon(switch (asset.kind) {
                          'DOCUMENT' => Icons.description_outlined,
                          'AUDIO' => Icons.audiotrack,
                          'VIDEO' => Icons.video_file_outlined,
                          _ => Icons.image_outlined,
                        }),
                        title: Text(switch (asset.kind) {
                          'DOCUMENT' => l.messagesDocument,
                          'AUDIO' => l.groupMediaAudio,
                          'VIDEO' => l.groupMediaVideo,
                          'GIF' => l.groupMediaGif,
                          _ => l.groupMediaImage,
                        }),
                        subtitle: Text(
                          asset.isReady && !row.$1.pendingReview
                              ? l.groupMediaOpen
                              : asset.isPending
                              ? l.mediaStillProcessing
                              : l.mediaUnavailable,
                        ),
                        onTap:
                            !_busy &&
                                !_restart &&
                                asset.isReady &&
                                !row.$1.pendingReview
                            ? () => _open(row, index)
                            : null,
                      ),
                if (_next != null && !_restart)
                  OutlinedButton(
                    onPressed: _busy ? null : () => _load(first: false),
                    child: Text(l.ownListLoadMore),
                  ),
                if (_failed || _started)
                  TextButton(
                    onPressed: _busy ? null : () => _load(first: true),
                    child: Text(l.groupMediaReload),
                  ),
              ],
            ),
    );
  }
}

/// All URLs must be current before any existing player is mounted.
DateTime? _usableUntil(MediaAsset asset) {
  final now = DateTime.now();
  if (!asset.isReady || asset.renditions.isEmpty) return null;
  DateTime? earliest;
  for (final r in asset.renditions) {
    final expiry = r.expiresAt;
    if (expiry == null ||
        !expiry.isAfter(now) ||
        documentSafeUri(r.url, apiBaseUrl: Environment.apiBaseUrl) == null) {
      return null;
    }
    if (earliest == null || expiry.isBefore(earliest)) earliest = expiry;
  }
  for (final c in asset.captions) {
    final expiry = c.expiresAt;
    if (expiry == null ||
        !expiry.isAfter(now) ||
        documentSafeUri(c.url, apiBaseUrl: Environment.apiBaseUrl) == null) {
      return null;
    }
    if (earliest == null || expiry.isBefore(earliest)) earliest = expiry;
  }
  if (asset.kind == 'AUDIO' && asset.original == null) return null;
  if (asset.kind == 'VIDEO' && asset.playbackUrl == null) return null;
  if (const {'IMAGE', 'GIF'}.contains(asset.kind) &&
      asset.renditionFor(targetWidth: 1080) == null) {
    return null;
  }
  return earliest;
}

class _ScopedMediaDialog extends StatefulWidget {
  const _ScopedMediaDialog({
    required this.scope,
    required this.expiry,
    required this.current,
    required this.asset,
    required this.message,
    required this.reviewDocument,
  });
  final SensitiveActionScope scope;
  final DateTime expiry;
  final bool Function() current;
  final MediaAsset asset;
  final Message message;
  final Future<Message?> Function(bool Function()) reviewDocument;
  @override
  State<_ScopedMediaDialog> createState() => _ScopedMediaDialogState();
}

class _ScopedMediaDialogState extends State<_ScopedMediaDialog> {
  Timer? _timer;
  bool _expiredOrRetired = false, _handoffBusy = false;
  StreamSubscription<void>? _epochs;
  void _retire() {
    if (!widget.scope.current || !widget.current()) {
      _timer?.cancel();
      if (mounted) setState(() => _expiredOrRetired = true);
    }
  }

  @override
  void initState() {
    super.initState();
    widget.scope.services.session.addListener(_retire);
    _epochs = widget.scope.services.api.credentialEpochChanges.listen(
      (_) => _retire(),
    );
    _timer = Timer(widget.expiry.difference(DateTime.now()), () {
      if (mounted) setState(() => _expiredOrRetired = true);
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (ModalRoute.isCurrentOf(context) == false) {
      _expiredOrRetired = true;
      _timer?.cancel();
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _epochs?.cancel();
    widget.scope.services.session.removeListener(_retire);
    super.dispose();
  }

  bool get _valid =>
      !_expiredOrRetired &&
      widget.scope.current &&
      widget.current() &&
      widget.expiry.isAfter(DateTime.now()) &&
      ModalRoute.isCurrentOf(context) != false;
  @override
  Widget build(BuildContext context) {
    final l = L10n.of(context);
    final unavailable = AlertDialog(
      content: Text(l.mediaUnavailable),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l.actionClose),
        ),
      ],
    );
    return ScopedSensitiveContent(
      scope: widget.scope,
      retired: unavailable,
      child: !_valid
          ? unavailable
          : switch (widget.asset.kind) {
              'DOCUMENT' => AlertDialog(
                content: MessageDocumentCard(
                  message: widget.message,
                  apiBaseUrl: Environment.apiBaseUrl,
                  onOpen: () async {
                    if (!_valid || _handoffBusy) return;
                    setState(() => _handoffBusy = true);
                    try {
                      final receipt = await widget.reviewDocument(
                        () => mounted && _valid,
                      );
                      if (!mounted || !_valid) return;
                      final uri = receipt == null
                          ? null
                          : documentOpenUri(
                              receipt,
                              now: DateTime.now(),
                              apiBaseUrl: Environment.apiBaseUrl,
                            );
                      if (uri == null) {
                        _timer?.cancel();
                        setState(() => _expiredOrRetired = true);
                        return;
                      }
                      final opened = await ExternalLinks.openMessageDocument(
                        uri,
                        apiBaseUrl: Environment.apiBaseUrl,
                      );
                      if (!opened && mounted && _valid) {
                        _timer?.cancel();
                        setState(() => _expiredOrRetired = true);
                      }
                    } finally {
                      if (mounted) setState(() => _handoffBusy = false);
                    }
                  },
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: Text(l.actionClose),
                  ),
                ],
              ),
              'AUDIO' => AlertDialog(
                content: VoiceNotePlayer(asset: widget.asset),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: Text(l.actionClose),
                  ),
                ],
              ),
              _ => Dialog.fullscreen(
                child: MediaViewerScreen(
                  media: [widget.asset],
                  ephemeral: true,
                ),
              ),
            },
    );
  }
}
